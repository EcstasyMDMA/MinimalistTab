#!/usr/bin/env python3
"""Проверка временного дополнения в Firefox через локальный Marionette."""

import argparse
import base64
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import math
import os
from pathlib import Path
import socket
import statistics
import subprocess
from tempfile import TemporaryDirectory
import time
from threading import Thread
from zipfile import ZipFile


class Firefox:
    def __init__(self, connection):
        self.socket = connection
        self.sequence = 0
        self.receive()
        self.command("WebDriver:NewSession", capabilities={"alwaysMatch": {}})

    def receive(self):
        length = bytearray()
        while (byte := self.socket.recv(1)) != b":":
            if not byte:
                raise ConnectionError("Marionette закрыл соединение.")
            length += byte
        remaining = int(length)
        body = bytearray()
        while remaining:
            chunk = self.socket.recv(remaining)
            if not chunk:
                raise ConnectionError("Ответ Marionette оборвался.")
            body += chunk
            remaining -= len(chunk)
        return json.loads(body)

    def command(self, method, **params):
        self.sequence += 1
        payload = json.dumps([0, self.sequence, method, params]).encode()
        self.socket.sendall(str(len(payload)).encode() + b":" + payload)
        _, sequence, error, result = self.receive()
        assert sequence == self.sequence
        if error:
            raise RuntimeError(f"{method}: {error['message']}\n{error.get('stacktrace', '')}")
        return result

    def context(self, name):
        self.command("Marionette:SetContext", value=name)

    def js(self, script, *args):
        return self.command("WebDriver:ExecuteScript", script=script, args=args)["value"]

    def click(self, selector):
        assert self.js("const node = document.querySelector(arguments[0]);"
                       "if (!node || node.disabled || !node.getClientRects().length) return false;"
                       "node.click(); return true;", selector), selector

    def click_trusted(self, selector):
        element = self.command("WebDriver:FindElement", using="css selector", value=selector)["value"]
        self.command("WebDriver:ElementClick", id=next(iter(element.values())))

    def fill(self, selector, values):
        self.js("""
            const form = document.querySelector(`${arguments[0]} form`);
            for (const [name, value] of Object.entries(arguments[1])) {
              const input = form.elements[name];
              if (input.type === "checkbox") input.checked = value;
              else input.value = value;
              input.dispatchEvent(new Event("input", {bubbles: true}));
            }
        """, selector, values)

    def file(self, selector, path):
        element = self.command("WebDriver:FindElement", using="css selector", value=selector)["value"]
        self.command("WebDriver:ElementSendKeys", id=next(iter(element.values())), text=str(path))

    def wait(self, expression, message=None):
        return wait_for(lambda: self.js(f"return ({expression});"), message or expression)

    def ui_literal(self, russian, english):
        return json.dumps(russian if self.js("return document.documentElement.lang === 'ru';") else english)

    def handles(self):
        return self.command("WebDriver:GetWindowHandles")

    def switch(self, handle):
        self.command("WebDriver:SwitchToWindow", handle=handle)

    def new_tab(self):
        previous = set(self.handles())
        self.context("chrome")
        start = self.js("""
            const scope = {window, document, navigator};
            Services.scriptloader.loadSubScript("chrome://remote/content/external/EventUtils.js", scope);
            const started = performance.timeOrigin + performance.now();
            scope.synthesizeKey("t", {ctrlKey: true}, window);
            return started;
        """)
        self.context("content")
        handle = wait_for(lambda: next(iter(set(self.handles()) - previous), None), "Ctrl+T")
        self.switch(handle)
        self.wait("location.protocol === 'moz-extension:' && "
                  "document.querySelector('#dashboard[aria-busy=false]')")
        return handle, start

    def sample(self, start):
        data = self.wait("""(() => {
            const paint = performance.getEntriesByName("first-contentful-paint")[0];
            const ready = performance.getEntriesByName("shortcuts-ready")[0];
            if (!paint || !ready) return null;
            return {
              "FCP": paint.startTime,
              "Ctrl+T → FCP": performance.timeOrigin + paint.startTime - %r,
              "Настройки применены": ready.startTime,
              "network": performance.getEntriesByType("resource")
                .filter(entry => /^(https?|wss?):/.test(entry.name)).map(entry => entry.name)
            };
        })()""" % start, "Firefox не опубликовал first-contentful-paint")
        assert not data.pop("network"), data
        return data


def wait_for(predicate, message, seconds=8):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        result = predicate()
        if result:
            return result
        time.sleep(.015)
    raise AssertionError(message)


@contextmanager
def launch(binary, root, headless, extra_env=None):
    profile = root / "profile"
    profile.mkdir()
    with socket.socket() as reservation:
        reservation.bind(("127.0.0.1", 0))
        port = reservation.getsockname()[1]
    (profile / "user.js").write_text(f"""
        user_pref("marionette.port", {port});
        user_pref("browser.aboutwelcome.enabled", false);
        user_pref("browser.shell.checkDefaultBrowser", false);
        user_pref("browser.newtabpage.activity-stream.asrouter.userprefs.cfr.addons", false);
        user_pref("browser.startup.homepage_override.mstone", "ignore");
        user_pref("network.captive-portal-service.enabled", false);
        user_pref("network.connectivity-service.enabled", false);
    """)
    args = [binary, "--no-remote", "--profile", str(profile), "--marionette", "about:blank"]
    if headless:
        args.insert(1, "--headless")
    env = {**os.environ, "MOZ_REMOTE_ALLOW_SYSTEM_ACCESS": "1", **(extra_env or {})}
    with (root / "firefox.log").open("w+") as log, subprocess.Popen(
        args, stdout=log, stderr=log, env=env,
    ) as process:
        def connect():
            try:
                return socket.create_connection(("127.0.0.1", port), timeout=15)
            except ConnectionRefusedError:
                return None

        try:
            with wait_for(connect, "Firefox не запустил Marionette", seconds=30) as connection:
                yield Firefox(connection)
        except Exception:
            log.seek(0)
            print(log.read()[-5000:], flush=True)
            raise
        finally:
            process.terminate()
            try:
                process.wait(timeout=10)
            except subprocess.TimeoutExpired:
                process.kill()


def open_menu(browser, panel="shortcuts"):
    if not browser.js("return !!document.querySelector('#settings[open]');"):
        previous = set(browser.handles())
        browser.manager_return = browser.command("WebDriver:GetWindowHandle")["value"]
        browser.context("chrome")
        browser.js("""
            CustomizableUI.addWidgetToArea("_quiet-newtab_ecstasy-browser-action", CustomizableUI.AREA_NAVBAR);
        """)
        browser.js("""
            const action = document.getElementById("_quiet-newtab_ecstasy-BAP");
            const scope = {window, document, navigator};
            Services.scriptloader.loadSubScript("chrome://remote/content/external/EventUtils.js", scope);
            scope.synthesizeMouseAtCenter(action, {}, window);
        """)
        browser.context("content")
        handle = wait_for(lambda: next(iter(set(browser.handles()) - previous), None), "Кнопка расширения не открыла настройки")
        browser.switch(handle)
        browser.wait("document.querySelector('#settings[open]')")
    browser.click(f"#settings [data-panel='{panel}']")
    return browser.command("WebDriver:GetWindowHandle")["value"]


def close_menu(browser):
    handle = browser.command("WebDriver:GetWindowHandle")["value"]
    browser.wait("!document.querySelector('#settings fieldset:disabled')")
    browser.click("#settings .sheet-head [data-close]")
    wait_for(lambda: handle not in browser.handles(), "Вкладка настроек не закрылась")
    browser.switch(browser.manager_return)


def localization_check(browser):
    assert browser.js("""
        const russian = /^ru(?:-|$)/i.test(browser.i18n.getUILanguage());
        return document.documentElement.lang === (russian ? 'ru' : 'en') &&
          document.querySelector('#title').textContent === (russian ? 'Быстрый доступ' : 'Quick access') &&
          document.querySelector('.section-head h2').textContent === (russian ? 'Избранное' : 'Favorites') &&
          browser.runtime.getManifest().name === 'Minimalist Tab' &&
          Boolean(browser.runtime.getManifest().icons['48']);
    """), "Язык новой вкладки или метаданные расширения не применились"
    open_menu(browser, "page")
    assert browser.js("""
        const russian = document.documentElement.lang === 'ru';
        return document.querySelector('#settings-title').textContent === (russian ? 'Настройки' : 'Settings') &&
          document.querySelector('[name=searchSuggestions] option[value=off]').textContent === (russian ? 'Выключены' : 'Off') &&
          document.querySelector('[name=tabTitle]').value === (russian ? 'Новая вкладка' : 'New tab');
    """), "Настройки не перевелись"
    settings_tab = browser.command("WebDriver:GetWindowHandle")["value"]
    handles = set(browser.handles())
    language = browser.js("return document.documentElement.lang;")
    policy_url = browser.js("return browser.runtime.getURL('privacy.html');")
    browser.wait(f"document.querySelector('.privacy-link').textContent === "
                 f"{browser.ui_literal('Политика приватности', 'Privacy policy')}")
    browser.click_trusted(".privacy-link")
    policy_tab = wait_for(lambda: next(iter(set(browser.handles()) - handles), None), "Вкладка политики приватности")
    browser.switch(policy_tab)
    browser.wait(f"location.href === {json.dumps(policy_url)} && document.readyState === 'complete'")
    assert browser.js("""
        const language = arguments[0];
        const articles = [...document.querySelectorAll('main article')].filter(article => article.getClientRects().length);
        return document.documentElement.lang === language && window.opener === null &&
          articles.length === 1 && articles[0].lang === language &&
          articles[0].querySelector('h1').textContent === (language === 'ru' ? 'Политика приватности' : 'Privacy policy') &&
          performance.getEntriesByType('resource').every(entry => entry.name.startsWith(location.origin + '/'));
    """, language), "Политика приватности открылась с неправильным языком или внешними ресурсами"
    browser.command("WebDriver:CloseWindow")
    browser.switch(settings_tab)
    close_menu(browser)


def png_fixture(root):
    png = root / "test.png"
    png.write_bytes(base64.b64decode(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNwUGj4DwADZAHgx0t4FwAAAABJRU5ErkJggg=="
    ))
    return png


def functional_check(browser, root):
    group = "#group-dialog"
    link = "#link-dialog"
    appearance = "#appearance-panel"
    first_group = "#settings-groups .settings-group:first-child"
    second_group = "#settings-groups .settings-group:nth-child(2)"
    probe = "local-test.invalid"
    assert browser.js("return !document.querySelector('#settings') && !document.querySelector('#open-settings') && "
                      "!document.querySelector('link[href=\"settings.css\"]');"), "Настройки загрузились при Ctrl+T"
    open_menu(browser)
    assert browser.js("""
        const sheet = document.querySelector("#settings");
        return location.pathname.endsWith("/manage.html") &&
          ["dialog-in", "none"].includes(getComputedStyle(sheet).animationName);
    """), "Панель не открылась в режиме расширения"
    browser.click("#add-group")
    browser.fill(group, {"label": "Работа"})
    browser.click(f"{group} [value=save]")
    browser.wait("!document.querySelector('#group-dialog').open && document.querySelectorAll('.settings-group').length === 2")
    browser.click(f"{second_group} [data-action=edit-group]")
    browser.fill(group, {"label": "Проекты", "hideTitle": True})
    browser.click(f"{group} [value=save]")
    browser.wait("!document.querySelector('#group-dialog').open && "
                 "document.querySelector('.settings-group:nth-child(2) h3').textContent === 'Проекты'")

    browser.click(f"{first_group} [data-action=add-link]")
    browser.fill(link, {"label": "Локальный тест", "url": "javascript:alert(1)"})
    browser.click(f"{link} [value=save]")
    browser.wait("document.querySelector('#link-dialog .error').textContent.includes('HTTP')")
    browser.fill(link, {"url": f"{probe}:8443/a", "iconKind": "glyph", "glyph": "✦"})
    browser.click(f"{link} [value=save]")
    browser.wait("!document.querySelector('#link-dialog').open && "
                 "document.querySelector('.settings-group:first-child .link-row:last-child .icon')?.textContent === '✦'")

    browser.js("""
        const source = document.querySelector(".settings-group:first-child .link-row:last-child [data-drag]");
        const target = document.querySelector(".settings-group:nth-child(2)");
        const transfer = new DataTransfer();
        source.dispatchEvent(new DragEvent("dragstart", {bubbles: true, dataTransfer: transfer}));
        target.dispatchEvent(new DragEvent("dragover", {bubbles: true, cancelable: true, dataTransfer: transfer}));
        if (!target.classList.contains("drop-end")) throw Error("Цель переноса не выделена");
        target.dispatchEvent(new DragEvent("drop", {bubbles: true, cancelable: true, dataTransfer: transfer}));
    """)
    browser.wait("document.querySelector('.settings-group:nth-child(2) .link-row')")

    browser.click(f"{second_group} [data-action=up-group]")
    browser.wait("document.querySelector('.settings-group:first-child h3').textContent === 'Проекты'")
    browser.click(f"{first_group} [data-action=edit-link]")
    browser.click("#link-dialog [data-editor=art]")
    browser.click("#icon-gallery [data-kind=calendar]")
    browser.wait("document.querySelector('#icon-gallery [data-kind=calendar]').getAttribute('aria-pressed') === 'true'")
    browser.fill(link, {"label": "Свой значок", "iconKind": "image"})
    browser.file(f"{link} input[name=iconFile]", png_fixture(root))
    browser.wait("document.querySelector('#icon-preview img')?.naturalWidth === 1")
    browser.click("#link-dialog input[name=customIconColor]")
    browser.click("#link-dialog input[name=tintIcon]")
    browser.fill(link, {"iconColor": "#c83767", "coverKind": "image", "coverShade": 42, "coverPosition": 35})
    browser.file(f"{link} input[name=coverFile]", png_fixture(root))
    browser.wait("document.querySelector('#shortcut-preview').dataset.cover === 'image'")
    browser.click("#link-dialog [data-editor=motion]")
    browser.fill(link, {"effect": "glow", "intensity": 66, "duration": 350})
    browser.click("#play-preview")
    browser.wait("document.querySelector('#shortcut-preview').classList.contains('effect-preview')")
    browser.click(f"{link} [value=save]")
    browser.wait("!document.querySelector('#link-dialog').open && "
                 "document.querySelector('.settings-group:first-child .link-row .item-name').textContent.includes('Свой значок')")

    open_menu(browser, "appearance")
    palette = root / "palette.json"
    palette.write_text(json.dumps({"mode": "light", "colors": {"light": {
        "background": "#eeeeee", "surface_container": "#ffffff",
        "on_surface": "#222222", "primary": "#343474",
    }}}))
    browser.file("#palette-file", palette)
    browser.wait("document.querySelector('#appearance-form input[name=background]').value === '#eeeeee'")
    browser.click(f"{appearance} [value=save]")
    browser.wait("getComputedStyle(document.documentElement).backgroundColor === 'rgb(238, 238, 238)'")
    browser.wait("document.querySelector('#tab-bar-colour').value === '#eeeeee' && "
                 "document.querySelector('#tab-bar-url').value === browser.runtime.getURL('newtab.html')")
    open_menu(browser, "layout")
    browser.fill("#layout-panel", {"tileSize": 180, "iconSize": 38, "gap": 21, "inset": 32})
    browser.click("#layout-form [value=save]")
    browser.wait("document.documentElement.style.getPropertyValue('--tile-size') === '180px'")
    close_menu(browser)

    first = browser.command("WebDriver:GetWindowHandle")["value"]
    second, start = browser.new_tab()
    sample = browser.sample(start)
    assert browser.js("""
        const root = getComputedStyle(document.documentElement);
        const tile = document.querySelector(".tile");
        const hiddenGroup = document.querySelector('.group[aria-label="Проекты"]');
        return root.backgroundColor === "rgb(238, 238, 238)" && root.colorScheme === "light" &&
          root.getPropertyValue("--gap").trim() === "21px" &&
          root.getPropertyValue("--inset").trim() === "32px" &&
          root.getPropertyValue("--icon-size").trim() === "38px" &&
          Math.round(tile.getBoundingClientRect().width) === 180 &&
          tile.querySelector(".label").textContent === "Свой значок" &&
          tile.querySelector(".icon-mask").style.getPropertyValue("--icon-mask").includes("data:image/") &&
          getComputedStyle(tile.querySelector(".icon")).color === "rgb(200, 55, 103)" &&
          tile.querySelector(".shortcut-face").dataset.hover === "glow" &&
          tile.querySelector(".shortcut-face").dataset.cover === "image" &&
          tile.querySelector(".shortcut-face").style.getPropertyValue("--tile-move-ms") === "350ms" &&
          tile.querySelector("a").href === "https://local-test.invalid:8443/a" &&
          hiddenGroup?.querySelector(".section-head").hidden &&
          !document.querySelector('.group[data-id="main"] .section-head').hidden;
    """), "Настройки не восстановились в новой вкладке"

    open_menu(browser)
    browser.click(f"{first_group} [data-action=edit-group]")
    browser.click(f"{group} [value=delete]")
    browser.wait("!document.querySelector('#group-dialog').open && "
                 "document.querySelectorAll('.settings-group').length === 1 && document.querySelectorAll('.link-row').length === 4")
    browser.click(f"{first_group} .link-row:last-child [data-action=up-link]")
    browser.wait("document.querySelector('.link-row:nth-child(3) .item-name').textContent.includes('Свой значок')")
    browser.click(f"{first_group} .link-row:nth-child(3) [data-action=edit-link]")
    browser.click(f"{link} [value=delete]")
    browser.wait("!document.querySelector('#link-dialog').open && document.querySelectorAll('.link-row').length === 3")
    close_menu(browser)
    browser.switch(first)
    browser.wait("document.querySelectorAll('.group').length === 1 && document.querySelectorAll('.tile').length === 3")
    browser.switch(second)
    assert browser.js("""
        const grid = document.querySelector(".grid");
        grid.style.inlineSize = "240px";
        const rects = Array.from(grid.children, tile => tile.getBoundingClientRect());
        const passes = grid.scrollWidth > grid.clientWidth && rects.every(rect => rect.top === rects[0].top);
        grid.style.removeProperty("inline-size");
        return passes;
    """), "Ярлыки перенеслись на следующую строку"
    return sample


def layout_check(browser):
    layout, link = "#layout-panel", "#link-dialog"
    group = ".settings-group:first-child"
    css = "getComputedStyle(document.documentElement)"
    slider = "#layout-form [value=save]"
    book = ".grid[data-row='3'] a[data-hover=book]"
    open_menu(browser)
    browser.click("#change-rows")
    browser.fill(layout, {"rows": 3, "tileHeight": 156, "iconAlign": "center",
                          "labelAlign": "center", "contentAlign": "center"})
    browser.wait("document.querySelector('#layout-example .shortcut-face').style.getPropertyValue('--tile-height') === '156px'")
    browser.click(slider)
    browser.wait(f"{css}.getPropertyValue('--tile-height').trim() === '156px'")
    open_menu(browser)
    browser.click(f"{group} [data-setting-row='3'] [data-action=add-link]")
    browser.wait("document.querySelector('#link-dialog select[name=row]').value === '3'")
    browser.fill(link, {"label": "Книжная плитка", "url": "book.invalid"})
    browser.click(f"{link} [data-editor=position]")
    browser.click(f"{link} input[name=customTileHeight]")
    browser.fill(link, {"tileHeight": 128, "iconAlign": "center", "labelAlign": "end"})
    browser.click(f"{link} [data-editor=motion]")
    browser.fill(link, {"effect": "book", "bookEdge": "left", "bookAngle": 40, "duration": 310})
    browser.wait("document.querySelector('#shortcut-preview').style.getPropertyValue('--book-hinge') === 'right center'")
    assert browser.js("""
        const tile = document.querySelector('#shortcut-preview').parentElement;
        return getComputedStyle(tile, '::before').backgroundColor === 'rgba(0, 0, 0, 0)';
    """), "Подложка окрашена без запроса"
    browser.click(f"{link} input[name=customBookBacking]")
    browser.fill(link, {"bookBacking": "#cc5577"})
    browser.click("#play-preview")
    browser.wait("""(() => {
        const preview = document.querySelector('#shortcut-preview');
        const backing = getComputedStyle(preview.parentElement, '::before');
        return getComputedStyle(preview).transform !== 'none' &&
          backing.backgroundColor === 'rgb(204, 85, 119)' && Number(backing.opacity) > .5;
    })()""")
    browser.click(f"{link} [value=save]")
    browser.wait("!document.querySelector('#link-dialog').open && "
                 "document.querySelector('[data-setting-row=\"3\"] .item-name')?.textContent.includes('Книжная плитка')")

    browser.click(f"{group} [data-setting-row='1'] .link-row:first-child [data-action=edit-link]")
    browser.fill(link, {"row": 2})
    browser.click(f"{link} [data-editor=motion]")
    browser.fill(link, {"effect": "lift", "liftHeight": 19, "duration": 490})
    browser.click(f"{link} [value=save]")
    browser.wait("!document.querySelector('#link-dialog').open && "
                 "document.querySelector('[data-setting-row=\"2\"] .item-name')?.textContent.includes('Firefox')")
    browser.js("""
        const source = document.querySelector('[data-setting-row="1"] .link-row:first-child [data-drag]');
        const target = document.querySelector('[data-setting-row="2"] .row-head');
        const transfer = new DataTransfer();
        source.dispatchEvent(new DragEvent("dragstart", {bubbles: true, dataTransfer: transfer}));
        target.dispatchEvent(new DragEvent("dragover", {bubbles: true, cancelable: true, dataTransfer: transfer}));
        target.dispatchEvent(new DragEvent("drop", {bubbles: true, cancelable: true, dataTransfer: transfer}));
    """)
    browser.wait("document.querySelector('[data-setting-row=\"2\"] .link-row:last-child .item-name')?.textContent.includes('MDN')")
    close_menu(browser)
    _, start = browser.new_tab()
    browser.sample(start)
    assert browser.js("""
        const second = document.querySelector('.grid[data-row="2"]');
        const lift = second.querySelector('[data-hover=lift]');
        const book = document.querySelector('.grid[data-row="3"] [data-hover=book]');
        return Math.round(lift.getBoundingClientRect().height) === 156 &&
          Math.round(book.getBoundingClientRect().height) === 128 &&
          lift.style.getPropertyValue('--effect-lift') === '-19px' &&
          lift.style.getPropertyValue('--tile-move-ms') === '490ms' &&
          getComputedStyle(lift.querySelector('.label')).justifySelf === 'center' &&
          getComputedStyle(book.querySelector('.icon')).justifySelf === 'center' &&
          getComputedStyle(book.querySelector('.label')).justifySelf === 'end';
    """), "Положение, высота плиток или настройки эффектов не восстановились"

    open_menu(browser, "layout")
    browser.fill(layout, {"rows": 2})
    browser.click(slider)
    open_menu(browser)
    rows_text = browser.ui_literal("Ряды: 2", "Rows: 2")
    saved_text = browser.ui_literal("сохранён ряд 3", "saved in row 3")
    browser.wait(f"document.querySelector('#change-rows').textContent === {rows_text} && "
                 "Array.from(document.querySelectorAll('[data-setting-row=\"2\"] .item-name')).some"
                 f"(item => item.textContent.includes('Книжная плитка') && item.textContent.includes({saved_text}))")
    close_menu(browser)
    browser.wait("document.querySelector('.grid[data-row=\"2\"] a[data-hover=book]')")
    open_menu(browser, "layout")
    browser.fill(layout, {"rows": 3})
    browser.click(slider)
    close_menu(browser)
    browser.wait(f"document.querySelector({json.dumps(book)})")


def shortcut_appearance_check(browser):
    layout = "#layout-panel"
    save = "#layout-form [value=save]"
    book = ".shortcut-face[data-hover=book]"
    preview = "getComputedStyle(document.querySelector('#layout-example .shortcut-face'))"
    tile = f"getComputedStyle(document.querySelector('{book}'))"
    preview_label = "getComputedStyle(document.querySelector('#layout-example .label'))"
    label = f"getComputedStyle(document.querySelector('{book} .label'))"

    open_menu(browser, "layout")
    browser.fill(layout, {"shortcutOutline": False, "shortcutOutlineWidth": 5, "shortcutHighlight": False,
                          "shortcutLabelOutline": True, "shortcutLabelOutlineWidth": 2.5,
                          "shortcutLabelOutlineColor": "#92ddfa"})
    browser.wait(f"{preview}.borderTopWidth === '0px' && document.querySelector('#shortcut-outline-settings').hidden")
    browser.wait(f"{preview_label}.getPropertyValue('-webkit-text-stroke-width') === '2.5px' && "
                 f"{preview_label}.getPropertyValue('-webkit-text-stroke-color') === 'rgb(146, 221, 250)'")
    browser.click(save)
    browser.wait("!document.querySelector('#layout-form fieldset').disabled")
    close_menu(browser)
    browser.new_tab()
    browser.wait(f"{tile}.borderTopWidth === '0px'")
    browser.wait(f"{label}.getPropertyValue('-webkit-text-stroke-width') === '2.5px' && "
                 f"{label}.getPropertyValue('-webkit-text-stroke-color') === 'rgb(146, 221, 250)' && "
                 f"getComputedStyle(document.querySelector('{book} .icon')).getPropertyValue('-webkit-text-stroke-width') === '0px'")
    browser.js(f"document.querySelector('{book}').classList.add('effect-preview');")
    browser.wait(f"{tile}.transform.startsWith('matrix3d') && !{tile}.getPropertyValue('--face-fill').trim()",
                 "При выключенной подсветке должна работать «Книга» без смены фона")

    open_menu(browser, "layout")
    assert browser.js("return document.querySelector('[name=shortcutOutlineWidth]').value === '5';")
    assert browser.js("return document.querySelector('[name=shortcutLabelOutlineWidth]').value === '2.5';")
    browser.fill(layout, {"shortcutOutline": True, "shortcutHighlight": True, "shortcutLabelOutline": False})
    browser.wait(f"{preview}.borderTopWidth === '5px'")
    browser.click(save)
    browser.wait("!document.querySelector('#layout-form fieldset').disabled")
    close_menu(browser)
    browser.wait(f"{tile}.borderTopWidth === '5px' && {label}.getPropertyValue('-webkit-text-stroke-width') === '0px'")
    browser.js(f"document.querySelector('{book}').classList.add('effect-preview');")
    browser.wait(f"{tile}.getPropertyValue('--face-fill').trim()",
                 "Подсветка не восстановилась после включения")

    open_menu(browser, "layout")
    browser.fill(layout, {"shortcutOutlineWidth": 0})
    default_outline = browser.ui_literal("По теме", "Follow theme")
    browser.wait(f"document.querySelector('[data-value=shortcutOutlineWidth]').value === {default_outline}")
    browser.click(save)
    browser.wait("!document.querySelector('#layout-form fieldset').disabled")
    close_menu(browser)
    browser.wait(f"{tile}.borderTopWidth === '1px'")
    browser.js(f"window.outlineTestTile = document.querySelector('{book}');")
    open_menu(browser, "layout")
    browser.fill(layout, {"shortcutLabelOutline": True})
    browser.click(save)
    close_menu(browser)
    browser.wait(f"{label}.webkitTextStrokeWidth === '2.5px'")
    assert browser.js(f"return window.outlineTestTile === document.querySelector('{book}');"), \
        "Общий контур подписи перерисовал ярлык"


def fixture_palette(file, background):
    file.parent.mkdir(parents=True, exist_ok=True)
    stage = file.with_suffix(".tmp")
    stage.write_text(json.dumps({"mode": "dark", "colors": {"dark": {
        "background": background, "surface_container": "#212123",
        "on_surface": "#e5e5ef", "primary": "#a0b0c0",
    }}}))
    stage.replace(file)


def accept_firefox_permission(browser):
    browser.context("chrome")
    browser.wait("""(() => {
        const notice = PopupNotifications.getNotification("addon-webext-permissions", gBrowser.selectedBrowser);
        const popup = document.querySelector("#addon-webext-permissions-notification");
        if (!notice || !popup?.button || PopupNotifications.panel.state !== "open") return false;
        popup.button.click();
        return true;
    })()""", "Не появилось окно разрешения Firefox")
    browser.context("content")


def sync_check(browser, palette):
    open_menu(browser, "appearance")
    browser.click_trusted("#hyprland-sync")
    accept_firefox_permission(browser)
    css = "getComputedStyle(document.documentElement)"
    applied = browser.ui_literal("Применены цвета Dux", "Applied Dux colors")
    browser.wait(f"{css}.backgroundColor === 'rgb(22, 23, 24)' && "
                 f"document.querySelector('#hyprland-status').textContent.includes({applied})")
    def hypr_option(name):
        reply = subprocess.check_output(["hyprctl", "-j", "getoption", name], text=True)
        return json.loads(reply)["int"]

    radius = hypr_option("decoration:rounding")
    border = hypr_option("general:border_size")
    browser.wait(f"{css}.getPropertyValue('--tile-radius').trim() === '{min(128, max(0, radius))}px' && "
                 f"{css}.getPropertyValue('--tile-border-width').trim() === '{min(20, max(0, border))}px' && "
                 "document.documentElement.style.getPropertyValue('--tile-move-ms').endsWith('ms') && "
                 "document.documentElement.style.getPropertyValue('--tile-fade-ms').endsWith('ms')")
    close_menu(browser)
    first = browser.command("WebDriver:GetWindowHandle")["value"]
    second, start = browser.new_tab()
    sample = browser.sample(start)
    browser.wait(f"{css}.backgroundColor === 'rgb(22, 23, 24)'")

    fixture_palette(palette, "#28292a")
    browser.wait(f"{css}.backgroundColor === 'rgb(40, 41, 42)'")
    browser.switch(first)
    browser.wait(f"{css}.backgroundColor === 'rgb(40, 41, 42)'")
    open_menu(browser, "appearance")
    browser.click("#hyprland-sync")
    browser.wait(f"{css}.backgroundColor === 'rgb(238, 238, 238)' && "
                 "document.querySelector('#hyprland-sync').getAttribute('aria-pressed') === 'false'")
    close_menu(browser)
    browser.switch(second)
    browser.wait(f"{css}.backgroundColor === 'rgb(238, 238, 238)'")
    return sample


@contextmanager
def media_server(files):
    hits = []

    class MediaHandler(BaseHTTPRequestHandler):
        def do_GET(self):
            hits.append(self.path)
            if self.path not in files:
                self.send_error(404)
                return
            kind, payload = files[self.path]
            self.send_response(200)
            self.send_header("Content-Type", kind)
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

        def log_message(self, *args):
            pass

    with ThreadingHTTPServer(("127.0.0.1", 0), MediaHandler) as server:
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield f"http://127.0.0.1:{server.server_port}", hits
        finally:
            server.shutdown()
            thread.join()


def wallpaper_check(browser, root):
    png = png_fixture(root)
    video = root / "test.webm"
    subprocess.run([
        "ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=c=0x495181:s=64x48:d=1",
        "-c:v", "libvpx", str(video),
    ], check=True)
    files = {"/remote.png": ("image/png", png.read_bytes()), "/remote.webm": ("video/webm", video.read_bytes())}
    form = "#wallpaper-form"
    has_image = "document.querySelector('#backdrop img:not([hidden])')?.naturalWidth === 1"
    has_video = """(() => {
        const video = document.querySelector("#backdrop video:not([hidden])");
        return video?.videoWidth === 64 && video.loop && video.muted && !video.paused;
    })()"""
    main = browser.command("WebDriver:GetWindowHandle")["value"]
    manager = open_menu(browser, "wallpaper")
    browser.file(f"{form} input[name=file]", png)
    browser.click(f"{form} [value=save]")
    browser.wait("document.querySelector('#wallpaper-title').textContent === 'test.png'")
    browser.switch(main)
    browser.wait(has_image)
    browser.switch(manager)
    browser.file(f"{form} input[name=file]", video)
    browser.click(f"{form} [value=save]")
    video = browser.ui_literal("Видео", "Video")
    browser.wait(f"document.querySelector('#wallpaper-kind').textContent.includes({video})")
    browser.switch(main)
    browser.wait(has_video)

    with media_server(files) as (origin, hits):
        for source, ready, first in [("/remote.png", has_image, True), ("/remote.webm", has_video, False)]:
            browser.switch(manager)
            browser.js("""
                const select = document.querySelector('#wallpaper-form select');
                select.value = 'url';
                select.dispatchEvent(new Event('change', {bubbles: true}));
                document.querySelector("#wallpaper-form input[name=url]").value = arguments[0];
            """, origin + source)
            browser.click_trusted(f"{form} [value=save]")
            if first:
                accept_firefox_permission(browser)
            browser.wait(f"document.querySelector('#wallpaper-title').textContent === {json.dumps(source[1:])}")
            browser.switch(main)
            browser.wait(ready)
        assert hits == ["/remote.png", "/remote.webm"], hits

    browser.switch(manager)
    close_menu(browser)
    old = browser.command("WebDriver:GetWindowHandle")["value"]
    new, start = browser.new_tab()
    browser.sample(start)
    browser.wait(has_video)
    assert browser.js("return document.querySelector('#backdrop video').src.startsWith('blob:');")
    browser.switch(old)
    open_menu(browser, "wallpaper")
    browser.click("#clear-wallpaper")
    browser.wait("document.querySelector('#clear-wallpaper').hidden")
    close_menu(browser)
    browser.switch(new)
    browser.wait("!document.querySelector('#backdrop video') && "
                 "!document.documentElement.classList.contains('has-wallpaper')")


def wallpaper_animation_check(browser):
    def choose(kind, label):
        open_menu(browser, "wallpaper")
        browser.js("""
            const source = document.querySelector('#wallpaper-form select[name=source]');
            source.value = arguments[0];
            source.dispatchEvent(new Event('change', {bubbles: true}));
        """, kind)
        browser.click("#wallpaper-form [value=save]")
        browser.wait(f"document.querySelector('#wallpaper-title').textContent === {json.dumps(label)}")
        close_menu(browser)
        browser.wait(f"document.querySelector('#backdrop canvas[data-effect={kind}]')?.width > 300")

    def same_frame():
        return browser.command("WebDriver:ExecuteAsyncScript", script="""
            const done = arguments[arguments.length - 1];
            const canvas = document.querySelector('#backdrop canvas');
            const before = canvas.toDataURL();
            setTimeout(() => done(canvas.toDataURL() === before), 280);
        """, args=[])["value"]

    original = browser.js("return getComputedStyle(document.documentElement).getPropertyValue('--accent').trim();")
    choose("matrix", "cmatrix")
    assert same_frame() is False, "Цифровой дождь не движется"
    open_menu(browser, "appearance")
    browser.fill("#appearance-panel", {"accent": "#d46e85"})
    browser.click("#appearance-form [value=save]")
    browser.wait("!document.querySelector('#appearance-form fieldset').disabled")
    close_menu(browser)
    browser.wait("document.querySelector('#backdrop canvas').getContext('2d').fillStyle === '#d46e85'")

    choose("aquarium", "Asciiquarium")
    assert same_frame() is False, "ASCII-аквариум не движется"
    _, start = browser.new_tab()
    browser.sample(start)
    browser.wait("document.querySelector('#backdrop canvas[data-effect=aquarium]')?.width > 300")
    assert browser.command("WebDriver:ExecuteAsyncScript", script="""
        const done = arguments[arguments.length - 1];
        (async () => {
          const hidden = new Promise(resolve => document.addEventListener('visibilitychange', resolve, {once: true}));
          const cover = await browser.tabs.create({url: 'about:blank', active: true});
          await hidden;
          const canvas = document.querySelector('#backdrop canvas');
          const before = canvas.toDataURL();
          await new Promise(resolve => setTimeout(resolve, 280));
          const stable = document.hidden && canvas.toDataURL() === before;
          await browser.tabs.remove(cover.id);
          done(stable);
        })().catch(error => done(String(error)));
    """, args=[])["value"] is True, "Анимация продолжает двигаться в скрытой вкладке"
    browser.context("chrome")
    browser.js("Services.prefs.setIntPref('ui.prefersReducedMotion', 1);")
    browser.context("content")
    browser.wait("matchMedia('(prefers-reduced-motion: reduce)').matches")
    assert same_frame() is True, "При уменьшении движения фон не остановился"
    browser.context("chrome")
    browser.js("Services.prefs.clearUserPref('ui.prefersReducedMotion');")
    browser.context("content")
    browser.wait("!matchMedia('(prefers-reduced-motion: reduce)').matches")
    assert same_frame() is False, "Анимация не возобновилась"

    open_menu(browser, "wallpaper")
    browser.click("#clear-wallpaper")
    browser.wait("document.querySelector('#clear-wallpaper').hidden")
    browser.click("#settings [data-panel=appearance]")
    browser.fill("#appearance-panel", {"accent": original})
    browser.click("#appearance-form [value=save]")
    browser.wait("!document.querySelector('#appearance-form fieldset').disabled")
    close_menu(browser)
    browser.wait("!document.querySelector('#backdrop canvas')")


def page_check(browser):
    assert browser.js("return document.querySelector('main .search').hidden;")
    open_menu(browser, "layout")
    browser.fill("#layout-panel", {"iconPlate": False, "iconEffect": "raised"})
    browser.click("#layout-form [value=save]")
    browser.wait("!document.querySelector('#layout-form fieldset').disabled")
    assert browser.js("""
        const icon = document.querySelector('#layout-example .icon');
        return getComputedStyle(icon, '::before').display === 'none' &&
          getComputedStyle(icon.firstElementChild).filter.includes('drop-shadow');
    """), "Объём и скрытая подложка не применились к примеру"
    open_menu(browser)
    browser.click(".settings-group .link-row [data-action=edit-link]")
    browser.click("#link-dialog [data-editor=art]")
    browser.fill("#link-dialog", {"iconKind": "star", "iconPlate": "on", "iconEffect": "cutout"})
    browser.wait("document.querySelector('#shortcut-preview').style.getPropertyValue('--aperture-size')")
    assert browser.js("""
        const icon = document.querySelector('#icon-preview');
        const box = icon.getBoundingClientRect();
        const art = icon.firstElementChild.getBoundingClientRect();
        const path = icon.querySelector('path').getBBox();
        return Math.abs(box.x + box.width / 2 - art.x - art.width / 2) < .1 &&
          Math.abs(box.y + box.height / 2 - art.y - art.height / 2) < .1 &&
          Math.abs(path.x + path.width / 2 - 12) < .15 &&
          Math.abs(path.y + path.height / 2 - 12) < .15 &&
          getComputedStyle(icon, '::before').maskComposite.includes('exclude') &&
          getComputedStyle(icon.parentElement, '::before').maskComposite.includes('exclude');
    """), "Звезда смещена или не вырезается по контуру"
    browser.fill("#link-dialog", {"iconPlate": "off", "customMaterial": True, "shortcutBlur": 10})
    browser.click("#link-dialog [data-editor=motion]")
    for effect in ("none", "theme", "lift", "zoom", "tilt", "glow", "shimmer", "book"):
        browser.fill("#link-dialog", {"effect": effect})
        browser.wait("""
            (() => {
              const face = document.querySelector('#shortcut-preview');
              const icon = face.querySelector('.icon');
              return face.style.getPropertyValue('--aperture-size') &&
                getComputedStyle(face).backgroundColor === 'rgba(0, 0, 0, 0)' &&
                getComputedStyle(face, '::before').maskComposite === 'exclude' &&
                getComputedStyle(face.querySelector('.shortcut-glass')).maskComposite === 'exclude' &&
                getComputedStyle(icon, '::before').display === 'none' &&
                getComputedStyle(icon.querySelector('.icon-art')).opacity === '0';
            })()
        """, f"Вырез перекрыт при эффекте {effect}")
    browser.fill("#link-dialog", {"effect": "theme", "iconPlate": "on", "customMaterial": False})
    browser.click("#link-dialog [value=save]")
    browser.wait("!document.querySelector('#link-dialog').open")
    open_menu(browser, "page")
    browser.fill("#page-panel", {
        "title": "Мои сайты", "subtitle": "Редактируемый текст", "titleIcon": "folder",
        "showBrand": False, "showSubtitle": False, "rowsFirst": True,
        "rowsAlign": "center", "textAlign": "center", "placement": "center",
        "showSearch": True, "searchIcon": "none", "searchPosition": "after-rows",
    })
    browser.wait("document.querySelector('#model-workspace').firstElementChild.id === 'model-rows'")
    browser.click_trusted("#page-form [value=save]")
    browser.wait("!document.querySelector('#page-form fieldset').disabled")
    assert browser.js("return document.querySelector('#page-form .error').textContent === '';")
    close_menu(browser)

    with media_server({"/lookup?q=quiet-tab": ("text/plain", b"local search")}) as (origin, hits):
        browser.context("chrome")
        result = browser.command("WebDriver:ExecuteAsyncScript", script="""
            const done = arguments[arguments.length - 1];
            (async () => {
              const search = Services.search ??
                ChromeUtils.importESModule("moz-src:///toolkit/components/search/SearchService.sys.mjs").SearchService;
              const engine = await search.addUserEngine({
                name: "Quiet New Tab Test", url: arguments[0] + "/lookup",
                params: new URLSearchParams([["q", "{searchTerms}"]]),
              });
              await search.setDefault(engine, search.CHANGE_REASON?.USER ?? Ci.nsISearchService.CHANGE_REASON_USER);
              done(true);
            })().catch(error => done(String(error)));
        """, args=[origin])["value"]
        assert result is True, result
        browser.context("content")
        _, start = browser.new_tab()
        browser.sample(start)
        assert browser.js("""
            const page = document.querySelector('#page');
            const workspace = page.querySelector('.workspace');
            const icon = page.querySelector('.tile .icon[data-look=cutout]');
            return page.dataset.placement === 'center' && page.dataset.rowsAlign === 'center' &&
              !page.hasAttribute('data-brand') && workspace.firstElementChild.id === 'dashboard' &&
              workspace.children[1].classList.contains('search') && !workspace.children[1].hidden &&
              document.querySelector('#search-icon').hidden && !document.querySelector('#search-label').hidden &&
              document.querySelector('#title').textContent === 'Мои сайты' && page.querySelector('.lead').hidden &&
              document.querySelector('#heading-icon svg') && icon?.dataset.plate === 'on' &&
              Boolean(page.querySelector('.tile .icon[data-look=raised][data-plate=off]'));
        """), "Настройки страницы не перенеслись в новую вкладку"
        assert not any(hit.startswith("/lookup") for hit in hits), hits
        browser.js("document.querySelector('.search input').value = 'quiet-tab';")
        browser.click(".search button")
        browser.wait(f"location.href === {json.dumps(origin + '/lookup?q=quiet-tab')}")
        assert [hit for hit in hits if hit.startswith("/lookup")] == ["/lookup?q=quiet-tab"], hits
        browser.new_tab()
        browser.click_trusted(".search input")
        browser.wait("""
            document.querySelector('#search-suggestions:not([hidden]) [role=option]')?.textContent.includes('quiet-tab')
        """)
        browser.js("""
            const input = document.querySelector('.search input');
            input.value = 'Несовпадающий запрос';
            input.dispatchEvent(new Event('input', {bubbles: true}));
        """)
        assert browser.js("return document.querySelector('#search-suggestions').hidden;")
        browser.js("""
            const input = document.querySelector('.search input');
            input.value = 'QUIET';
            input.dispatchEvent(new Event('input', {bubbles: true}));
        """)
        browser.wait("document.querySelector('.search input').getAttribute('aria-expanded') === 'true'")
        browser.js("""
            const input = document.querySelector('.search input');
            input.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', cancelable: true}));
        """)
        assert browser.js("return document.querySelector('#search-suggestions').hidden;")
        browser.js("""
            const input = document.querySelector('.search input');
            input.value = '';
            input.dispatchEvent(new KeyboardEvent('keydown', {key: 'ArrowDown', cancelable: true}));
        """)
        browser.wait("document.querySelector('#search-suggestions [aria-selected=true]')?.textContent.includes('quiet-tab')")
        browser.js("""
            document.querySelector('.search input').dispatchEvent(new KeyboardEvent('keydown', {key: 'Enter', cancelable: true}));
        """)
        browser.wait(f"location.href === {json.dumps(origin + '/lookup?q=quiet-tab')}")
        assert [hit for hit in hits if hit.startswith("/lookup")] == ["/lookup?q=quiet-tab"] * 2, hits


def search_frame_and_brand_check(browser):
    browser.new_tab()
    for corner, outline, width, inset_x, inset_y in (
        ("top-left", "theme", "1px", 0, 0),
        ("top-right", "custom", "3px", 12, 24),
        ("bottom-left", "off", "0px", 45, 8),
        ("bottom-right", "custom", "3px", 80, 80),
    ):
        open_menu(browser, "page")
        browser.fill("#page-panel", {
            "showBrand": True, "brandCorner": corner, "showSearch": True, "searchIcon": "firefox",
            "searchOutline": outline, "searchOutlineWidth": 3, "searchOutlineColor": "#92ddfa",
            "brandInsetX": inset_x, "brandInsetY": inset_y,
        })
        assert browser.js("""
            return document.querySelector('#page-model').dataset.brandCorner === arguments[0] &&
              getComputedStyle(document.querySelector('#model-search')).borderTopWidth === arguments[1];
        """, corner, width), "Положение метки или толщина рамки не обновились в предпросмотре"
        browser.click("#page-form [value=save]")
        close_menu(browser)
        browser.new_tab()
        assert browser.js("""
            const corner = arguments[0];
            const label = document.querySelector('.nav');
            const input = document.querySelector('.search input');
            const button = input.form.querySelector('button');
            const checkCorner = () => {
              const box = label.getBoundingClientRect();
              const x = corner.endsWith('-left') ? box.left : document.documentElement.clientWidth - box.right;
              const y = corner.startsWith('top-') ? box.top : document.documentElement.clientHeight - box.bottom;
              return [x, y];
            };
            input.focus();
            const frame = getComputedStyle(input.form);
            const inputFocused = document.activeElement === input && getComputedStyle(input).outlineStyle === 'none';
            button.focus();
            const [x, y] = checkCorner();
            return Math.abs(x - arguments[2]) < 1 && Math.abs(y - arguments[3]) < 1 &&
              getComputedStyle(label).position === 'fixed' && inputFocused &&
              document.activeElement === button && getComputedStyle(button).outlineStyle === 'none' &&
              frame.borderTopWidth === arguments[1] &&
              (arguments[1] !== '3px' || frame.borderTopColor === 'rgb(146, 221, 250)');
        """, corner, width, inset_x, inset_y), f"Рамка поиска или метка в углу {corner} не восстановились"
        rows_top = browser.js("""
            const top = document.querySelector('#dashboard').getBoundingClientRect().top;
            document.querySelector('.search input').focus({preventScroll: true});
            return top;
        """)
        browser.wait("!document.querySelector('#search-suggestions').hidden")
        assert browser.js("""
            const form = document.querySelector('.search');
            const list = document.querySelector('#search-suggestions');
            const field = form.getBoundingClientRect();
            const menu = list.getBoundingClientRect();
            const style = getComputedStyle(list);
            const frame = getComputedStyle(form);
            return Math.abs(menu.left - field.left) < 1 && Math.abs(menu.right - field.right) < 1 &&
              Math.abs(menu.top + parseFloat(frame.borderBottomWidth) - field.bottom) < 1 &&
              document.querySelector('#dashboard').getBoundingClientRect().top === arguments[0] &&
              style.borderLeftWidth === frame.borderLeftWidth && style.borderLeftColor === frame.borderLeftColor &&
              style.borderTopWidth === '0px' && style.backgroundColor === frame.backgroundColor &&
              style.animationName === (matchMedia('(prefers-reduced-motion: reduce)').matches ?
                'none' : 'search-suggestions-reveal');
        """, rows_top), "Список подсказок отделён от поля, сдвигает ярлыки или рисует собственную обводку"
    browser.js("""
        const form = document.querySelector('.search');
        const bottom = form.getBoundingClientRect().bottom;
        form.style.top = `${document.documentElement.clientHeight - bottom - 10}px`;
    """)
    assert browser.js("""
        const field = document.querySelector('.search').getBoundingClientRect();
        const menu = document.querySelector('#search-suggestions').getBoundingClientRect();
        return menu.top > field.top && menu.bottom > document.documentElement.clientHeight;
    """), "Список подсказок у нижнего края открылся над полем"
    open_menu(browser, "page")
    browser.click("#clear-search-history")
    cleared = browser.ui_literal("Недавние запросы удалены.", "Recent searches cleared.")
    browser.wait(f"document.querySelector('#search-history-status').textContent === {cleared}")
    assert browser.command("WebDriver:ExecuteAsyncScript", script="""
        const done = arguments[0];
        browser.storage.local.get('recentSearches').then(result => done(!result.recentSearches));
    """, args=[])["value"], "Недавние запросы остались в хранилище"
    close_menu(browser)


def drag_block(browser, selector, dx, dy):
    center = browser.js("""
        const block = document.querySelector(arguments[0]);
        block.scrollIntoView({block: "nearest", inline: "nearest"});
        const rect = block.getBoundingClientRect();
        return [Math.round(rect.left + rect.width / 2), Math.round(rect.top + rect.height / 2)];
    """, selector)
    x, y = center
    browser.command("WebDriver:PerformActions", actions=[{
        "type": "pointer", "id": "layout-mouse", "parameters": {"pointerType": "mouse"},
        "actions": [
            {"type": "pointerMove", "duration": 0, "origin": "viewport", "x": x, "y": y},
            {"type": "pointerDown", "button": 0},
            {"type": "pointerMove", "duration": 150, "origin": "viewport", "x": x + dx, "y": y + dy},
            {"type": "pointerUp", "button": 0},
        ],
    }])


def depth_and_position_check(browser, root):
    browser.new_tab()
    link = "#link-dialog"
    page = "#page-panel"
    png = png_fixture(root)
    files = {
        "/": ("text/html", b"<head><link rel='shortcut icon' href='/site.svg'></head>"),
        "/site.svg": ("image/svg+xml",
                      b'<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20">'
                      b'<rect x="1" y="3" width="18" height="14" rx="3" fill="#e00"/>'
                      b'<path fill="white" d="M8 6l6 4-6 4Z"/></svg>'),
        "/shortcut.png": ("image/png", png.read_bytes()),
        "/cover.png": ("image/png", png.read_bytes()),
        "/search.png": ("image/png", png.read_bytes()),
        "/tab.png": ("image/png", png.read_bytes()),
    }
    with media_server(files) as (origin, hits):
        open_menu(browser)
        browser.click(".settings-group:first-child [data-action=add-link]")
        browser.fill(link, {"label": "Глубина", "url": origin + "/article"})
        browser.click(f"{link} [data-editor=art]")
        granted = browser.command("WebDriver:ExecuteAsyncScript", script="""
            const done = arguments[arguments.length - 1];
            browser.permissions.contains({origins: ["http://127.0.0.1/*"]}).then(done);
        """, args=[])["value"]
        browser.click_trusted("#use-site-icon")
        if not granted:
            accept_firefox_permission(browser)
        browser.wait("document.querySelector('#icon-preview .icon-mask')")
        browser.wait("!document.querySelector('#link-dialog fieldset').disabled")
        assert browser.js("""
            const icon = document.querySelector('#icon-preview');
            return getComputedStyle(icon).color === getComputedStyle(document.querySelector('#model-tab-icon')).color;
        """), "Значок сайта не использует цвет темы"
        browser.fill(link, {"customIconColor": True, "iconColor": "#a76543"})
        assert browser.js("return getComputedStyle(document.querySelector('#icon-preview')).color === 'rgb(167, 101, 67)';")
        stencil = browser.command("WebDriver:ExecuteAsyncScript", script="""
            const done = arguments[arguments.length - 1];
            const source = document.querySelector('#icon-preview .icon-mask').style.getPropertyValue('--icon-mask');
            const image = new Image();
            image.onload = () => {
              const canvas = document.createElement('canvas');
              canvas.width = canvas.height = image.naturalWidth;
              const ctx = canvas.getContext('2d');
              ctx.drawImage(image, 0, 0);
              done([ctx.getImageData(9, 9, 1, 1).data[3], ctx.getImageData(4, 9, 1, 1).data[3]]);
            };
            image.onerror = () => done(null);
            image.src = source.slice(5, -2);
        """, args=[])["value"]
        assert stencil == [0, 255], stencil
        browser.click("#link-dialog [value=save]")
        browser.wait("!document.querySelector('#link-dialog').open")
        browser.click(".settings-group:first-child [data-action=add-link]")
        browser.fill(link, {"label": "Вырез", "url": origin + "/cutout"})
        browser.click(f"{link} [data-editor=art]")
        browser.fill(link, {"iconKind": "image", "iconUrl": origin + "/shortcut.png", "coverKind": "image",
                            "coverUrl": origin + "/cover.png", "iconPlate": "on", "iconEffect": "raised"})
        browser.click_trusted("#download-shortcut-icon")
        browser.wait("document.querySelector('#icon-preview img')?.naturalWidth === 1")
        browser.wait("!document.querySelector('#link-dialog fieldset').disabled")
        browser.click_trusted("#download-shortcut-cover")
        browser.wait("document.querySelector('#shortcut-preview').dataset.cover === 'image'")
        browser.wait("!document.querySelector('#link-dialog fieldset').disabled")
        browser.click(f"{link} [data-editor=motion]")
        browser.fill(link, {"effect": "book", "bookAngle": 37, "bookEdge": "right"})
        assert browser.js("""
            const face = document.querySelector('#shortcut-preview');
            const icon = face.querySelector('.icon');
            const artwork = icon.firstElementChild;
            return getComputedStyle(face).transformStyle === 'preserve-3d' &&
              getComputedStyle(icon).transformStyle === 'preserve-3d' &&
              new DOMMatrix(getComputedStyle(artwork).transform).m43 === 6 &&
              getComputedStyle(icon, '::after').maskImage.includes('data:image/');
        """), "Объём иконки потерялся на наклоняемой плитке"
        browser.fill(link, {"iconKind": "star", "iconEffect": "cutout", "customBookBacking": True, "bookBacking": "#cc5577",
                            "duration": 220})
        browser.wait("document.querySelector('#shortcut-preview').style.getPropertyValue('--aperture-size') && "
                     "getComputedStyle(document.querySelector('#shortcut-preview')).backgroundColor === 'rgba(0, 0, 0, 0)' && "
                     "getComputedStyle(document.querySelector('#shortcut-preview').parentElement, '::before').opacity === '1'")
        resting_rim = browser.js("return getComputedStyle(document.querySelector('#icon-preview .cutout-bevel'), '::before').maskPosition;")
        browser.click("#play-preview")
        browser.wait("getComputedStyle(document.querySelector('#shortcut-preview')).transform.startsWith('matrix3d')")
        assert browser.js("""
            const icon = document.querySelector('#icon-preview');
            const face = icon.parentElement;
            const bevel = icon.querySelector('.cutout-bevel');
            const backing = getComputedStyle(face.parentElement, '::before');
            return getComputedStyle(icon, '::after').backgroundImage.includes('linear-gradient') &&
              new DOMMatrix(getComputedStyle(icon, '::before').transform).m43 === 2 &&
              getComputedStyle(face).backgroundColor === 'rgba(0, 0, 0, 0)' &&
              getComputedStyle(face, '::before').maskComposite.includes('exclude') &&
              backing.backgroundColor === 'rgb(204, 85, 119)' && Number(backing.opacity) === 1 &&
              backing.clipPath.startsWith('inset(3px') &&
              getComputedStyle(bevel, '::before').maskComposite === 'subtract' &&
              getComputedStyle(bevel, '::before').maskPosition !== arguments[0];
        """, resting_rim), "При наклоне нет сквозного выреза, подложки или усиленной кромки"
        browser.click("#link-dialog [value=save]")
        browser.wait("!document.querySelector('#link-dialog').open")

        open_menu(browser, "page")
        browser.fill(page, {"layoutMode": "free", "searchWidth": 680, "searchIcon": "firefox"})
        browser.wait("document.querySelector('#model-search-icon img')?.naturalWidth === 48")
        browser.fill(page, {"searchIcon": "styled"})
        browser.wait("document.querySelector('#model-search-icon .icon-mask')?.style.getPropertyValue('--icon-mask').includes('firefox-styled.svg')")
        browser.fill(page, {"searchIcon": "extension"})
        browser.wait("document.querySelector('#model-search-icon img')?.src.endsWith('/settings-icon.svg')")
        browser.fill(page, {"searchIcon": "custom"})
        browser.file("#page-form input[name=searchArtFile]", png)
        browser.wait("document.querySelector('#model-search-icon img')?.naturalWidth === 1")
        browser.fill(page, {"searchArtUrl": origin + "/search.png"})
        browser.click_trusted("#download-search-art")
        browser.wait("!document.querySelector('#page-form fieldset').disabled")
        browser.fill(page, {"tabTitle": "Мои закладки", "tabIcon": "firefox"})
        browser.wait("document.querySelector('#model-tab-icon img')?.naturalWidth === 48")
        browser.fill(page, {"tabIcon": "styled"})
        browser.wait("document.querySelector('#model-tab-icon .icon-mask')")
        browser.fill(page, {"tabIcon": "extension"})
        browser.wait("document.querySelector('#model-tab-icon img')?.src.endsWith('/settings-icon.svg')")
        browser.fill(page, {"tabIcon": "custom", "tabArtUrl": origin + "/tab.png"})
        browser.file("#page-form input[name=tabArtFile]", png)
        browser.wait("document.querySelector('#model-tab-icon img')?.naturalWidth === 1")
        browser.click_trusted("#download-tab-art")
        browser.wait("!document.querySelector('#page-form fieldset').disabled")
        initial_x = browser.js("return parseFloat(document.querySelector('#model-heading').style.getPropertyValue('--component-x'));")
        drag_block(browser, "#model-heading", 35, 28)
        browser.wait(f"parseFloat(document.querySelector('#model-heading').style.getPropertyValue('--component-x')) > {initial_x}")
        browser.click_trusted("#page-form [value=save]")
        browser.wait("!document.querySelector('#page-form fieldset').disabled")
        assert not browser.js("return document.querySelector('#page-form .error').textContent;")
        close_menu(browser)
        browser.wait("document.querySelector('.workspace[data-positioned]')")
        assert browser.js("""
            const area = document.querySelector('.workspace');
            const search = area.querySelector('.search');
            const frame = area.getBoundingClientRect();
            const padding = parseFloat(getComputedStyle(area).paddingTop);
            const matches = Array.from(area.querySelectorAll('[data-component]:not([hidden])')).every(block => {
              const rect = block.getBoundingClientRect();
              const x = parseFloat(block.style.getPropertyValue('--component-x')) / 100;
              const y = parseFloat(block.style.getPropertyValue('--component-y')) / 100;
              return Math.abs(rect.x - frame.x - (frame.width - rect.width) * x) < 2 &&
                Math.abs(rect.y - frame.y - padding - (frame.height - padding - rect.height) * y) < 2;
            });
            return matches &&
               search.style.getPropertyValue('--search-width') === '680px' &&
               search.querySelector('button img').src.startsWith('data:image/') &&
               search.querySelector('button').getBoundingClientRect().right <= search.elements.query.getBoundingClientRect().left &&
               getComputedStyle(search).borderTopLeftRadius === '999px' &&
               getComputedStyle(search.elements.query).borderTopWidth === '0px' &&
               document.querySelector('a[href$="/article"] .icon-mask') &&
               getComputedStyle(document.querySelector('a[href$="/article"] .icon')).color === 'rgb(167, 101, 67)';
        """), "Свободные координаты или размеры не перенеслись на новую вкладку"

        open_menu(browser, "page")
        browser.fill(page, {"layoutMode": "grid"})
        browser.wait("document.querySelector('#model-rows').style.getPropertyValue('--component-max-x') && "
                     "document.querySelector('#settings').getAnimations().every(a => a.playState !== 'running')")
        drag_block(browser, "#model-heading", -40, 0)
        assert browser.js("""
            const stage = document.querySelector('#model-workspace');
            const rect = stage.getBoundingClientRect();
            return Array.from(stage.children).every(block => {
              const box = block.getBoundingClientRect();
              const x = (box.left - rect.left - stage.clientLeft) * 8 / stage.clientWidth;
              const y = (box.top - rect.top - stage.clientTop) * 32 / stage.clientHeight;
              return Math.abs(x - Math.round(x)) < .04 && Math.abs(y - Math.round(y)) < .04;
            });
        """), "Блоки на схеме смещены относительно линий сетки"
        start_x = browser.js("return parseFloat(document.querySelector('#model-rows').style.getPropertyValue('--component-x'));")
        browser.js("""
            document.querySelector('#model-rows').dispatchEvent(
                new KeyboardEvent('keydown', {key: 'ArrowLeft', bubbles: true}));
        """)
        browser.wait(f"parseFloat(document.querySelector('#model-rows').style.getPropertyValue('--component-x')) === {start_x - 12.5}")
        browser.click_trusted("#page-form [value=save]")
        browser.wait("!document.querySelector('#page-form fieldset').disabled")
        assert not browser.js("return document.querySelector('#page-form .error').textContent;")
        close_menu(browser)
        _, started = browser.new_tab()
        browser.sample(started)
        browser.wait(f"parseFloat(document.querySelector('#dashboard').style.getPropertyValue('--component-x')) === {start_x - 12.5}")
        browser.wait("""(() => {
            const area = document.querySelector('.workspace');
            const frame = area.getBoundingClientRect();
            const padding = parseFloat(getComputedStyle(area).paddingTop);
            const onLine = (position, step) => Math.abs(position - Math.round(position / step) * step) < 2;
            return Array.from(area.querySelectorAll('[data-component]:not([hidden])')).every(block => {
              const rect = block.getBoundingClientRect();
              return onLine(rect.x - frame.x, frame.width / 8) &&
                onLine(rect.y - frame.y - padding, (frame.height - padding) / 32) &&
                rect.right <= frame.right + 1 && rect.bottom <= frame.bottom + 1;
            });
        })()""", "Блоки смещены относительно линий сетки")
        assert browser.js("return document.querySelector('#tab-icon').href.startsWith('data:image/');")
        browser.context("chrome")
        browser.wait("gBrowser.selectedTab.label === 'Мои закладки' && gBrowser.selectedTab.image?.startsWith('data:image/')")
        browser.context("content")
        open_menu(browser, "page")
        browser.fill(page, {"showTabTitle": False})
        assert browser.js("return document.querySelector('#model-tab-title').hidden;")
        browser.click_trusted("#page-form [value=save]")
        browser.wait("!document.querySelector('#page-form fieldset').disabled")
        close_menu(browser)
        browser.context("chrome")
        browser.wait("gBrowser.selectedTab.label.startsWith('\\u2800') && gBrowser.selectedTab.image?.startsWith('data:image/')")
        browser.context("content")
        browser.new_tab()
        browser.context("chrome")
        browser.wait("gBrowser.selectedTab.label.startsWith('\\u2800') && gBrowser.selectedTab.image?.startsWith('data:image/')")
        browser.context("content")
        open_menu(browser, "page")
        browser.fill(page, {"showTabTitle": True})
        browser.click_trusted("#page-form [value=save]")
        browser.wait("!document.querySelector('#page-form fieldset').disabled")
        close_menu(browser)
        browser.context("chrome")
        browser.wait("gBrowser.selectedTab.label === 'Мои закладки'")
        browser.context("content")
        assert hits == ["/", "/site.svg", "/shortcut.png", "/cover.png", "/search.png", "/tab.png"], hits


def compact_grid_check(browser):
    assert browser.command("WebDriver:ExecuteAsyncScript", script="""
        const done = arguments[arguments.length - 1];
        browser.storage.local.get('dashboard').then(({dashboard}) => {
          dashboard.revision += 1;
          dashboard.appearance.rows = 1;
          Object.assign(dashboard.page, {
            layoutMode: 'grid', showSearch: true, showTitle: false, showSubtitle: false, searchWidth: 520,
            positions: {search: {x: 25, y: 37.5}, rows: {x: 25, y: 50}},
          });
          delete dashboard.page.gridVersion;
          return browser.storage.local.set({dashboard});
        }).then(() => done(true), error => done(String(error)));
    """, args=[])["value"] is True
    browser.new_tab()
    browser.wait("""(() => {
        const area = document.querySelector('.workspace[data-compact-stack]');
        if (!area || !area.style.getPropertyValue('--grid-search-clearance')) return false;
        const search = area.querySelector('.search').getBoundingClientRect();
        const rows = area.querySelector('#dashboard');
        const height = area.clientHeight - parseFloat(getComputedStyle(area).paddingBlockStart);
        const gap = rows.getBoundingClientRect().top - search.bottom;
        return rows.style.getPropertyValue('--component-y') === '40.625%' &&
          gap >= 7 && gap <= 10 + height / 32;
    })()""", "Старая раскладка оставила большой зазор либо наложила ярлыки на поиск")
    open_menu(browser, "page")
    browser.wait("document.querySelector('#model-rows').style.getPropertyValue('--component-y') === '40.625%'")
    for _ in range(3):
        browser.js("""
            document.querySelector('#model-rows').dispatchEvent(
                new KeyboardEvent('keydown', {key: 'ArrowDown', bubbles: true}));
        """)
    browser.wait("document.querySelector('#model-rows').style.getPropertyValue('--component-y') === '50%'")
    browser.click_trusted("#page-form [value=save]")
    browser.wait("!document.querySelector('#page-form fieldset').disabled")
    close_menu(browser)
    browser.new_tab()
    browser.wait("document.querySelector('#dashboard').style.getPropertyValue('--component-y') === '50%'")


def material_check(browser):
    open_menu(browser, "wallpaper")
    browser.fill("#wallpaper-panel", {"backgroundOpacity": 45, "backgroundBlur": 18})
    browser.click("#background-style-form [value=save]")
    browser.wait("!document.querySelector('#background-style-form fieldset').disabled")
    close_menu(browser)
    _, start = browser.new_tab()
    browser.sample(start)
    browser.wait("""(() => {
        const style = getComputedStyle(document.querySelector('#backdrop'));
        return style.opacity === '0.45' && style.filter === 'blur(18px)' &&
          getComputedStyle(document.documentElement).backgroundColor === 'rgba(0, 0, 0, 0)';
    })()""", "Фон остался непрозрачным или не размылся")

    open_menu(browser, "layout")
    browser.fill("#layout-panel", {"shortcutOpacity": 72, "shortcutBlur": 10})
    browser.click("#layout-form [value=save]")
    browser.wait("!document.querySelector('#layout-form fieldset').disabled")
    close_menu(browser)
    browser.wait("""(() => {
        const face = document.querySelector('#dashboard .shortcut-face');
        return getComputedStyle(face, '::before').opacity === '0.72' &&
          getComputedStyle(face.querySelector('.shortcut-glass')).backdropFilter === 'blur(10px)' &&
          getComputedStyle(face).opacity === '1';
    })()""", "Общее оформление ярлыков не применилось")

    open_menu(browser)
    browser.click(".settings-group:first-child .link-row:first-child [data-action=edit-link]")
    browser.click("#link-dialog [data-editor=art]")
    browser.fill("#link-dialog", {"label": "Волны", "iconKind": "star", "iconEffect": "flat",
                                  "coverKind": "waves", "coverColor": "#09182a", "waveColor": "#39d4ff",
                                  "waveAmplitude": 73, "waveDensity": 84,
                                  "customMaterial": True, "shortcutOpacity": 53, "shortcutBlur": 16})
    art = "document.querySelector('#shortcut-preview').style.getPropertyValue('--cover-image')"
    initial = browser.wait(art)
    browser.fill("#link-dialog", {"waveDotSize": 165})
    larger_dots = browser.wait(art)
    assert larger_dots != initial
    browser.fill("#link-dialog", {"waveStyle": "lines"})
    lines = browser.wait(art)
    assert lines != larger_dots and "h.1" not in base64.b64decode(lines.split(",")[1][:-2]).decode()
    assert browser.js("return document.querySelector('#wave-dot-size-field').hidden && "
                      "!document.querySelector('#wave-line-width-field').hidden;")
    browser.fill("#link-dialog", {"waveLineWidth": 175})
    thick_lines = browser.wait(art)
    assert thick_lines != lines
    browser.fill("#link-dialog", {"waveStyle": "dots"})
    assert browser.wait(art) == larger_dots
    browser.fill("#link-dialog", {"waveStyle": "lines"})
    assert browser.wait(art) == thick_lines
    browser.fill("#link-dialog", {"waveBend": 88})
    bent = browser.wait(art)
    assert bent != thick_lines
    browser.click("#regenerate-waves")
    regenerated = browser.wait(art)
    assert bent != regenerated and regenerated.startswith('url("data:image/svg+xml;base64,')
    browser.click("#link-dialog [value=save]")
    browser.wait("!document.querySelector('#link-dialog').open")
    close_menu(browser)
    _, start = browser.new_tab()
    browser.sample(start)
    assert browser.js("""
        const face = document.querySelector('#dashboard a[title="Волны"]');
        return face.dataset.cover === 'waves' && face.style.getPropertyValue('--cover-image') === arguments[0] &&
          face.style.getPropertyValue('--shortcut-fill') === '#09182a' &&
          getComputedStyle(face, '::before').opacity === '0.53' &&
          getComputedStyle(face.querySelector('.shortcut-glass')).backdropFilter === 'blur(16px)' &&
          getComputedStyle(face.querySelector('.icon-art')).filter === 'none' &&
          getComputedStyle(face.querySelector('.label')).opacity === '1';
    """, regenerated), "Не сохранились волны или фильтр затронул иконку и подпись"


def moving_waves_check(browser):
    preview = "#shortcut-preview .shortcut-wave-view[data-ready] canvas"
    saved = '#dashboard a[title="Живые волны"] .shortcut-wave-view[data-ready] canvas'

    def same_frame(selector):
        return browser.command("WebDriver:ExecuteAsyncScript", script="""
            const done = arguments[arguments.length - 1];
            const canvas = document.querySelector(arguments[0]);
            const before = canvas.toDataURL();
            setTimeout(() => done(canvas.toDataURL() === before), 260);
        """, args=[selector])["value"]

    open_menu(browser)
    browser.click(".settings-group:first-child .link-row:first-child [data-action=edit-link]")
    browser.click("#link-dialog [data-editor=art]")
    browser.fill("#link-dialog", {"label": "Живые волны", "coverKind": "waves", "waveMotion": True})
    for style in ("dots", "lines", "filled"):
        browser.fill("#link-dialog", {"waveStyle": style})
        browser.wait(f"document.querySelector({json.dumps(preview)})")
        assert same_frame(preview) is False, f"Остановился предпросмотр волн: {style}"
    art = browser.js("return document.querySelector('#shortcut-preview').style.getPropertyValue('--cover-image');")
    assert b'fill="#39d4ff"' in base64.b64decode(art.split(",")[1][:-2])

    browser.fill("#link-dialog", {"iconEffect": "cutout", "iconPlate": "on"})
    browser.click("#link-dialog [data-editor=motion]")
    browser.fill("#link-dialog", {"effect": "book", "customBookBacking": True, "bookBacking": "#cc5577"})
    browser.wait("getComputedStyle(document.querySelector('#shortcut-preview .shortcut-wave-view')).maskComposite === 'exclude'")
    browser.click("#link-dialog [value=save]")
    browser.wait("!document.querySelector('#link-dialog').open")
    close_menu(browser)
    _, start = browser.new_tab()
    browser.sample(start)
    browser.wait(f"document.querySelector({json.dumps(saved)})")
    assert same_frame(saved) is False, "Живые волны не восстановились на новой вкладке"

    assert browser.command("WebDriver:ExecuteAsyncScript", script="""
        const done = arguments[arguments.length - 1];
        const canvas = document.querySelector(arguments[0]);
        (async () => {
          const hidden = new Promise(resolve => document.addEventListener('visibilitychange', resolve, {once: true}));
          const other = await browser.tabs.create({url: 'about:blank', active: true});
          await hidden;
          const before = canvas.toDataURL();
          await new Promise(resolve => setTimeout(resolve, 260));
          const stable = document.hidden && canvas.toDataURL() === before;
          await browser.tabs.remove(other.id);
          done(stable);
        })().catch(error => done(String(error)));
    """, args=[saved])["value"] is True, "Живые волны продолжают двигаться в скрытой вкладке"

    browser.context("chrome")
    browser.js("Services.prefs.setIntPref('ui.prefersReducedMotion', 1);")
    browser.context("content")
    browser.wait(f"getComputedStyle(document.querySelector({json.dumps(saved)}).parentElement).display === 'none'")
    assert browser.js(f"""
        const face = document.querySelector({json.dumps(saved)}).closest('.shortcut-face');
        return getComputedStyle(face, '::before').maskComposite === 'exclude';
    """), "При уменьшении движения вырез стал непрозрачным"
    assert same_frame(saved) is True, "Живые волны проигнорировали уменьшение движения"
    browser.context("chrome")
    browser.js("Services.prefs.clearUserPref('ui.prefersReducedMotion');")
    browser.context("content")
    browser.wait(f"getComputedStyle(document.querySelector({json.dumps(saved)}).parentElement).display === 'block'")
    assert same_frame(saved) is False, "Анимация волн не возобновилась"


def wave_preset_check(browser):
    link = "#link-dialog"
    first_group = ".settings-group:first-child"
    preview_art = "document.querySelector('#shortcut-preview').style.getPropertyValue('--cover-image')"
    preset_field = "document.querySelector('#link-dialog select[name=wavePresetId]')"

    open_menu(browser, "layout")
    browser.fill("#layout-panel", {"shortcutLabelOutline": True, "shortcutLabelOutlineWidth": 3})
    browser.click("#layout-form [value=save]")
    browser.wait("!document.querySelector('#layout-form fieldset').disabled")
    open_menu(browser)
    browser.click(f"{first_group} .link-row:first-child [data-action=edit-link]")
    browser.click(f"{link} [data-editor=art]")
    browser.fill(link, {"label": "Первая волна", "coverKind": "waves", "waveStyle": "filled", "waveMotion": True,
                        "waveColor": "#4aa3ee", "waveAmplitude": 71, "waveBend": 80,
                        "wavePresetName": "Северное сияние", "shortcutLabelOutline": "on",
                        "shortcutLabelOutlineWidth": 1.5, "shortcutLabelOutlineColor": "#ea8a74"})
    art = browser.wait(preview_art)
    browser.click("#save-wave-preset")
    preset_id = browser.wait(f"{preset_field}.value")
    saved_message = browser.ui_literal("Пресет сохранён.", "Preset saved.")
    browser.wait(f"document.querySelector('#wave-preset-status').textContent === {saved_message}")
    browser.fill(link, {"wavePresetName": "северное сияние"})
    browser.click("#save-wave-preset")
    duplicate_message = browser.ui_literal("уже существует", "already exists")
    browser.wait(f"document.querySelector('#link-dialog .error').textContent.includes({duplicate_message})")
    browser.click(f"{link} [value=save]")
    browser.wait("!document.querySelector('#link-dialog').open")
    close_menu(browser)

    open_menu(browser)
    browser.click(f"{first_group} [data-action=add-link]")
    browser.fill(link, {"label": "Вторая волна", "url": "https://example.org", "coverKind": "waves",
                         "shortcutLabelOutline": "off"})
    browser.click(f"{link} [data-editor=art]")
    browser.js("""
        const field = document.querySelector('#link-dialog select[name=wavePresetId]');
        field.value = arguments[0];
        field.dispatchEvent(new Event('change', {bubbles: true}));
    """, preset_id)
    browser.click("#apply-wave-preset")
    assert browser.wait(preview_art) == art
    assert browser.js("return document.querySelector('#link-dialog input[name=waveMotion]').checked;")
    browser.click(f"{link} [value=save]")
    browser.wait("!document.querySelector('#link-dialog').open")
    close_menu(browser)
    browser.new_tab()
    assert browser.js("""
        const first = document.querySelector('a[title="Первая волна"]');
        const second = document.querySelector('a[title="Вторая волна"]');
        const firstLabel = getComputedStyle(first.querySelector('.label'));
        const secondLabel = getComputedStyle(second.querySelector('.label'));
        return first.style.getPropertyValue('--cover-image') === arguments[0] &&
          second.style.getPropertyValue('--cover-image') === arguments[0] &&
          firstLabel.getPropertyValue('-webkit-text-stroke-width') === '1.5px' &&
          firstLabel.getPropertyValue('-webkit-text-stroke-color') === 'rgb(234, 138, 116)' &&
          secondLabel.getPropertyValue('-webkit-text-stroke-width') === '0px';
    """, art), "Пресет или индивидуальная обводка не сохранились"
    browser.js("window.outlineTestTile = document.querySelector('a[title=\"Первая волна\"]');")
    open_menu(browser)
    browser.click(f"{first_group} .link-row:first-child [data-action=edit-link]")
    browser.click(f"{link} [data-editor=art]")
    browser.js("window.outlineTestIcon = document.querySelector('#shortcut-preview .icon-art');")
    browser.fill(link, {"shortcutLabelOutlineWidth": 2})
    assert browser.js("""
        const face = document.querySelector('#shortcut-preview');
        return face.querySelector('.icon-art') === window.outlineTestIcon &&
          getComputedStyle(face.querySelector('.label')).webkitTextStrokeWidth === '2px';
    """), "Контур запоздал или обновил иконку в предпросмотре"
    browser.click(f"{link} [value=save]")
    browser.wait("!document.querySelector('#link-dialog').open")
    close_menu(browser)
    browser.wait("getComputedStyle(document.querySelector('a[title=\"Первая волна\"] .label')).webkitTextStrokeWidth === '2px'")
    assert browser.js("return document.querySelector('a[title=\"Первая волна\"]') === window.outlineTestTile;"), \
        "Индивидуальный контур подписи перерисовал ярлык"


def tab_bar_check(browser):
    def expect_frame(colour):
        browser.context("chrome")
        browser.wait("getComputedStyle(document.documentElement).getPropertyValue('--lwt-accent-color').trim() === "
                     + json.dumps(colour), "Цвет панели не соответствует активной вкладке")
        browser.context("content")

    def configure(enabled, **palette):
        open_menu(browser, "appearance")
        browser.fill("#appearance-panel", {"tintTabBar": enabled, **palette})
        browser.click("#appearance-form [value=save]")
        browser.wait("!document.querySelector('#appearance-form fieldset').disabled")
        close_menu(browser)

    quiet = browser.command("WebDriver:GetWindowHandle")["value"]
    expect_frame("")
    configure(True, background="#345789", surface="#496a89")
    expect_frame("rgb(52, 87, 137)")
    regular = browser.command("WebDriver:NewWindow", type="tab")["handle"]
    browser.switch(regular)
    expect_frame("")
    browser.switch(quiet)
    expect_frame("rgb(52, 87, 137)")

    window = browser.command("WebDriver:NewWindow", type="window")["handle"]
    browser.switch(window)
    expect_frame("")
    other_quiet, _ = browser.new_tab()
    expect_frame("rgb(52, 87, 137)")
    browser.switch(quiet)
    browser.command("WebDriver:Navigate", url="about:blank")
    expect_frame("")
    browser.switch(other_quiet)
    expect_frame("rgb(52, 87, 137)")
    configure(False)
    expect_frame("")

    browser.context("chrome")
    assert browser.command("WebDriver:ExecuteAsyncScript", script="""
        const done = arguments[0];
        const {AddonManager} = ChromeUtils.importESModule('resource://gre/modules/AddonManager.sys.mjs');
        AddonManager.getAddonByID('firefox-compact-dark@mozilla.org')
          .then(addon => addon.enable()).then(() => done(true), error => done(String(error)));
    """, args=[])["value"] is True
    browser.context("content")
    configure(True)
    browser.wait("""(() => {
        const current = document.documentElement;
        return getComputedStyle(current).getPropertyValue('--bg').trim() === '#345789';
    })()""")
    expect_frame("")
    browser.context("chrome")
    assert browser.js("return document.documentElement.hasAttribute('theme-in-app');")
    browser.context("content")


def frame_probe_package(source, target):
    # Instrument a temporary copy only. The released package has no per-frame probes.
    probe = """
        const frames = [];
        let settledFrames = 0;
        function sampleFrame() {
          const page = document.querySelector("#page");
          const visible = Boolean(page) && getComputedStyle(page).visibility === "visible";
          const ready = performance.getEntriesByName("shortcuts-ready")[0]?.startTime;
          frames.push({
            background: getComputedStyle(document.documentElement).backgroundColor,
            labels: visible ? Array.from(page.querySelectorAll(".label"), node => node.textContent) : null,
            ready: ready !== undefined,
          });
          if (ready !== undefined && ++settledFrames === 3) {
            document.documentElement.dataset.frameProbe = JSON.stringify(frames);
          } else {
            requestAnimationFrame(sampleFrame);
          }
        }
        requestAnimationFrame(sampleFrame);
    """
    read_state = b"browser.storage.local.get(FirstFrame.KEYS).then(result => {"
    with ZipFile(source) as original, ZipFile(target, "w") as instrumented:
        for filename in original.namelist():
            content = original.read(filename)
            if filename == "newtab.html":
                script = b'<script src="first-frame.js"'
                assert content.count(script) == 1
                content = content.replace(script, b'<script src="frame-probe.js"></script>\n  ' + script)
            if filename == "newtab.js":
                assert content.count(read_state) == 1
                content = content.replace(read_state, b"""
                    browser.storage.local.get(FirstFrame.KEYS).then(async result => {
                      await new Promise(resolve => setTimeout(resolve, 150));
                """)
            instrumented.writestr(filename, content)
        instrumented.writestr("frame-probe.js", probe)


def frame_check(binary, root, package, headless):
    folder = root / "frames"
    folder.mkdir()
    instrumented = folder / "quiet-newtab-probe.zip"
    frame_probe_package(package, instrumented)
    cache_key = "quiet-newtab:first-frame:3"
    with launch(binary, folder, headless) as browser:
        browser.command("Addon:Install", path=str(instrumented), temporary=True)
        browser.new_tab()
        open_menu(browser, "appearance")
        browser.fill("#appearance-panel", {"background": "#e4e1d8"})
        browser.click("#appearance-form [value=save]")
        browser.wait("getComputedStyle(document.documentElement).backgroundColor === 'rgb(228, 225, 216)'")
        open_menu(browser)
        browser.click(".settings-group [data-action=add-link]")
        browser.fill("#link-dialog", {"label": "Первый кадр", "url": "first-frame.invalid"})
        browser.click("#link-dialog [value=save]")
        browser.wait(f"""(() => {{
            const cache = JSON.parse(localStorage.getItem("{cache_key}"));
            return cache?.appearance.background === "#e4e1d8" &&
              cache.groups[0].links.some(link => link.label === "Первый кадр");
        }})()""", "Не появился актуальный кэш первого кадра")
        close_menu(browser)

        results = []
        for cached in (True, False):
            if not cached:
                browser.js("localStorage.removeItem(arguments[0]);", cache_key)
            _, start = browser.new_tab()
            sample = browser.sample(start)
            frames = json.loads(browser.wait("document.documentElement.dataset.frameProbe"))
            visible = [frame for frame in frames if frame["labels"] is not None]
            assert visible and all(
                frame["background"] == "rgb(228, 225, 216)" and
                frame["labels"] == ["Firefox", "MDN", "GitHub", "Первый кадр"]
                for frame in visible
            ), frames
            if cached:
                assert all(frame["background"] == "rgb(228, 225, 216)" for frame in frames), frames
                assert not visible[0]["ready"], frames
                assert sample["FCP"] < sample["Настройки применены"] - 60, sample
            else:
                assert visible[0]["ready"], frames
            assert browser.js("return !!performance.getEntriesByName('first-frame-cached').length;") == cached
            results.append((len(frames), sample))
        return results


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("package", type=Path, help="ZIP-архив от web-ext build")
    parser.add_argument("--firefox", default="firefox")
    parser.add_argument("--samples", type=int, default=30)
    parser.add_argument("--gui", action="store_true", help="Запуск на текущем дисплее")
    parser.add_argument("--hyprland", action="store_true", help="Проверить зарегистрированный локальный помощник")
    parser.add_argument("--frames", action="store_true", help="Проверить кадры до и после чтения настроек")
    parser.add_argument("--wallpaper", action="store_true", help="Проверить обои из файла и по ссылке (нужен ffmpeg)")
    args = parser.parse_args()
    if args.samples < 1:
        parser.error("--samples должен быть положительным")
    package = args.package.resolve(strict=True)
    scratch = Path("/tmp/opencode")
    with TemporaryDirectory(prefix="quiet-newtab-", dir=scratch if scratch.is_dir() else None) as temp:
        root = Path(temp)
        palette = root / "cache/dms/dms-colors.json"
        if args.hyprland:
            fixture_palette(palette, "#161718")
        env = {"XDG_CACHE_HOME": str(palette.parent.parent)} if args.hyprland else None
        with launch(args.firefox, root, not args.gui, env) as browser:
            browser.command("Addon:Install", path=str(package), temporary=True)
            initial = browser.handles()[0]
            cold_tab, start = browser.new_tab()
            cold = browser.sample(start)
            warm = []
            for _ in range(args.samples):
                _, start = browser.new_tab()
                warm.append(browser.sample(start))
                browser.command("WebDriver:CloseWindow")
                browser.switch(initial)
            browser.switch(cold_tab)
            localization_check(browser)
            custom = functional_check(browser, root)
            layout_check(browser)
            shortcut_appearance_check(browser)
            synced = sync_check(browser, palette) if args.hyprland else None
            if args.wallpaper:
                wallpaper_check(browser, root)
            wallpaper_animation_check(browser)
            page_check(browser)
            search_frame_and_brand_check(browser)
            depth_and_position_check(browser, root)
            compact_grid_check(browser)
            material_check(browser)
            moving_waves_check(browser)
            wave_preset_check(browser)
            tab_bar_check(browser)
        frames = frame_check(args.firefox, root, package, not args.gui) if args.frames else None

    print(f"Firefox: {subprocess.check_output([args.firefox, '--version'], text=True).strip()}")
    print(f"Режим: {'графический' if args.gui else 'headless'}; все времена в мс")
    print(f"Метрика | Первая | Медиана ({len(warm)}) | P95 | С настройками")
    for key in cold:
        values = sorted(sample[key] for sample in warm)
        p95 = values[math.ceil(.95 * len(values)) - 1]
        print(f"{key} | {cold[key]:.1f} | {statistics.median(values):.1f} | {p95:.1f} | {custom[key]:.1f}")
    print("Функциональная проверка пройдена. В Resource Timing внешних запросов нет.")
    print("Проверены язык новой вкладки и настроек, иконка и открытие локальной политики приватности.")
    print("Раскладка: проверены три ряда, перенос между рядами и восстановление скрытого ряда, "
          "выравнивание, обе высоты, обводка плиток и текста, подсветка и эффект «Книга» с подложкой.")
    print("Страница: проверены отключение подложки, центрирование, вырез, объём, "
          "порядок элементов и поиск через браузер без запросов до нажатия.")
    print("Проверены углы и отступы метки, общая обводка поиска, раскрытие списка вниз и навигация по недавним запросам.")
    print("Проверены сквозной вырез и объём при наклоне, перетаскивание и привязка к сетке, "
          "единое поле поиска, стилизация значков сайта и заголовок и значок в панели вкладок Firefox.")
    print("Проверены скрытие названия отдельной группы и компактный зазор в старой раскладке по сетке.")
    print("Проверены прозрачность и размытие, повторная генерация волн и цвет для правила панели Firefox.")
    print("Проверены три рисунка живых волн, вырез и пауза при скрытии вкладки и уменьшении движения.")
    print("Проверены сохранение и применение пресета волн и индивидуальная обводка текста ярлыка.")
    print("Проверена встроенная окраска панели: смена вкладок, отдельные окна, выключение и сохранение другой темы.")
    if synced:
        print(f"Hyprland: проверены разрешение Firefox, импорт и обновление цветов в двух вкладках, "
              f"рамка, скругление и анимация. Ctrl+T → FCP с кэшем темы: {synced['Ctrl+T → FCP']:.1f} мс.")
    if args.wallpaper:
        print("Обои: проверены фото и видео из файла и по ссылке, локальное открытие и сброс в двух вкладках.")
    print("Анимированный фон: проверены cmatrix и Asciiquarium, цвет акцента, пауза в скрытой вкладке и уменьшение движения.")
    if frames:
        for label, (count, sample) in zip(("С кэшем", "Без кэша"), frames):
            print(f"{label}: {count} кадров; FCP {sample['FCP']:.1f} мс; "
                  f"настройки применены на {sample['Настройки применены']:.1f} мс.")
        print("Во всех видимых кадрах с первого: сохранённая палитра и четыре ярлыка.")


if __name__ == "__main__":
    main()
