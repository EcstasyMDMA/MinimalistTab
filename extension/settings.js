import { localArtwork, downloadArtwork, siteArtwork } from "./artwork.js";
import { clearSearchHistory, suggestionPermissions } from "./search-sources.js";
import { settingsEnglish } from "./settings-english.js";

const DEFAULT_GROUP = "main";
const { DEFAULT_APPEARANCE, DEFAULT_PAGE, PAGE_BLOCKS, GRID_COLUMN_STEP, GRID_ROW_STEP, SYNC_KEY, WALLPAPER_ANIMATIONS,
  groupLabel, rowCount, rowFor, linksByRow } = FirstFrame;
const PALETTE_KEYS = ["background", "surface", "text", "accent"];
const byId = id => document.getElementById(id);
const t = (source, values) => I18n.text(source, values, settingsEnglish);

function randomWaveSeed(previous) {
  const seed = crypto.getRandomValues(new Uint32Array(1))[0];
  return seed === previous ? (seed + 1) >>> 0 : seed;
}

function make(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function button(action, text, label = text) {
  const node = make("button", "compact", text);
  node.type = "button";
  node.dataset.action = action;
  node.setAttribute("aria-label", label);
  return node;
}

function grip(kind) {
  const node = make("span", "grab", "⠿");
  node.draggable = true;
  node.dataset.drag = kind;
  node.setAttribute("aria-hidden", "true");
  node.title = t("Перетащить");
  return node;
}

function findGroup(groups, id) {
  const group = groups.find(item => item.id === id);
  if (!group) throw new Error(t("Эта группа уже удалена."));
  return group;
}

function findLink(groups, id) {
  for (const group of groups) {
    const index = group.links.findIndex(link => link.id === id);
    if (index !== -1) return { group, index, link: group.links[index] };
  }
  throw new Error(t("Этот ярлык уже удалён."));
}

function webURL(value, acceptBare = false) {
  let url;
  try {
    const input = value.trim();
    const withScheme = /^[a-z][a-z\d+.-]*:(?!\d)/i.test(input);
    url = new URL(acceptBare && !withScheme ? `https://${input.replace(/^\/\//, "")}` : input);
  } catch {
    throw new Error(t("Укажите корректный адрес."));
  }
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) {
    throw new Error(t("Допустимы только ссылки HTTP и HTTPS без логина и пароля."));
  }
  return url;
}

function nameFrom(form) {
  const name = form.elements.label.value.trim();
  if (!name) throw new Error(t("Укажите название."));
  return name;
}

async function importPalette(file) {
  if (file.size > 1024 ** 2) throw new Error(t("Файл палитры должен быть меньше 1 МБ."));
  let palette;
  try {
    palette = JSON.parse(await file.text());
  } catch {
    throw new Error(t("В файле нет корректного JSON."));
  }
  const mode = palette?.mode === "light" ? "light" : "dark";
  const colors = palette?.colors?.[mode] ?? palette?.colors;
  const mapping = { background: "background", surface: "surface_container", text: "on_surface", accent: "primary" };
  const result = {};
  for (const [target, key] of Object.entries(mapping)) {
    const entry = colors?.[key];
    const value = typeof entry === "string" ? entry : entry?.[mode];
    if (typeof value !== "string" || !/^#[\da-f]{6}$/i.test(value)) {
      throw new Error(t("В палитре Dux / Matugen не хватает цвета: {key}", { key }));
    }
    result[target] = value.toLowerCase();
  }
  return result;
}

async function runForm(form, action, close = false) {
  const fieldset = form.querySelector("fieldset");
  if (fieldset.disabled) return;
  const active = document.activeElement;
  const dialog = form.closest("dialog");
  const closeButtons = dialog.querySelectorAll("[data-close]");
  const errorBox = form.querySelector(".error");
  errorBox.textContent = "";
  fieldset.disabled = true;
  for (const button of closeButtons) button.disabled = true;
  try {
    await action();
    if (close) await closeDialog(dialog);
  } catch (error) {
    errorBox.textContent = error.message ?? t("Не удалось сохранить изменения.");
  } finally {
    fieldset.disabled = false;
    for (const button of closeButtons) button.disabled = false;
    if (dialog.open && form.contains(active) && !active.disabled) {
      active.focus({ preventScroll: true });
    }
  }
}

async function closeDialog(dialog) {
  if (!dialog.open || dialog.classList.contains("closing")) return;
  dialog.classList.add("closing");
  const exit = dialog.getAnimations().find(animation => animation.animationName === "dialog-out");
  if (exit) await exit.finished.catch(() => {});
  dialog.close();
  dialog.classList.remove("closing");
}

function showValues(form) {
  for (const output of form.querySelectorAll("[data-value]")) {
    const input = form.elements[output.dataset.value];
    output.value = output.dataset.unit ? `${input.value} ${t(output.dataset.unit)}` : input.value;
  }
}

function valueOf(input) {
  if (input.type === "checkbox") return input.checked;
  if (input.type === "range") return input.valueAsNumber;
  return input.value;
}

function submit(form, action, close = false) {
  form.addEventListener("submit", event => {
    event.preventDefault();
    runForm(form, () => action(event.submitter?.value), close);
  });
}

function moveButtons(kind, label, index, length) {
  const up = button(`up-${kind}`, "↑", t("Выше: {label}", { label }));
  const down = button(`down-${kind}`, "↓", t("Ниже: {label}", { label }));
  up.disabled = index === 0;
  down.disabled = index === length - 1;
  return [up, down];
}

function shift(items, index, delta) {
  const target = index + delta;
  if (target >= 0 && target < items.length) {
    [items[index], items[target]] = [items[target], items[index]];
  }
}

export function createSettings({ getState, save, paintIcon, paintShortcut, paintShortcutLabelOutline, paintPageIcon }) {
  const content = byId("settings-template").content.cloneNode(true);
  I18n.translate(content, settingsEnglish);
  document.body.append(content);
  const sheet = byId("settings");
  const list = byId("settings-groups");
  const linkDialog = byId("link-dialog");
  const groupDialog = byId("group-dialog");
  const linkForm = linkDialog.querySelector("form");
  const groupForm = groupDialog.querySelector("form");
  const appearanceForm = byId("appearance-form");
  const layoutForm = byId("layout-form");
  const pageForm = byId("page-form");
  const pageFields = pageForm.querySelector("fieldset");
  const pageStage = byId("model-workspace");
  const modelBlocks = { heading: byId("model-heading"), search: byId("model-search"), rows: byId("model-rows") };
  const layoutExample = byId("layout-example");
  const wallpaperForm = byId("wallpaper-form");
  const backgroundStyleForm = byId("background-style-form");
  const preview = byId("shortcut-preview");
  const gallery = byId("icon-gallery");
  const progress = byId("wallpaper-progress");
  const reorderError = byId("reorder-error");
  let panel = "shortcuts";
  let linkId;
  let groupId;
  let currentImage;
  let currentCover;
  let waveSeed;
  const artwork = {};
  let previewTimer;
  let invalidTabPending = false;
  const baselines = new Map();
  let initialPage;
  const currentPageArt = {};
  let positions;
  let componentDrag;
  let dragging;
  let highlighted;

  function locate(previous) {
    if (previous?.isConnected) return previous;
    const action = previous?.dataset.action;
    const item = previous?.closest("[data-link-id], [data-group-id]");
    if (action && item) {
      const key = item.hasAttribute("data-link-id") ? "link-id" : "group-id";
      const row = previous.closest("[data-setting-row]")?.dataset.settingRow;
      const rowSelector = action === "add-link" && row ? ` [data-setting-row="${row}"]` : "";
      const replacement = list.querySelector(
        `[data-${key}="${CSS.escape(item.getAttribute(`data-${key}`))}"]${rowSelector} [data-action="${action}"]`,
      );
      if (replacement && !replacement.disabled) return replacement;
      const alternate = replacement?.parentElement.querySelector("button:not(:disabled)");
      if (alternate) return alternate;
    }
    return byId("add-group");
  }

  function renderList() {
    const active = document.activeElement;
    const focused = list.contains(active);
    const fragment = document.createDocumentFragment();
    const { groups, appearance } = getState().state;
    const count = rowCount(appearance.rows);
    byId("change-rows").textContent = t("Ряды: {count}", { count });
    for (const [index, group] of groups.entries()) {
      const label = groupLabel(group);
      const section = make("section", "settings-group");
      section.dataset.groupId = group.id;
      const heading = make("div", "list-head actions");
      const groupActions = make("div", "actions");
      groupActions.append(...moveButtons("group", label, index, groups.length),
        button("edit-group", t("Изменить"), t("Изменить группу «{label}»", { label })));
      heading.append(grip("group"), make("h3", "item-name", label), groupActions);
      section.append(heading);
      for (const [rowIndex, links] of linksByRow(group.links, count).entries()) {
        const rowNumber = rowIndex + 1;
        const row = make("div", "settings-row");
        row.dataset.settingRow = rowNumber;
        const rowHead = make("div", "row-head actions");
        rowHead.append(make("span", "row-label", t("Ряд {row}", { row: rowNumber })),
          button("add-link", t("+ Ярлык"), t("Добавить ярлык в ряд {row} группы «{label}»", { row: rowNumber, label })));
        row.append(rowHead);
        const items = make("ul", "link-list");
        for (const [linkIndex, link] of links.entries()) {
          const item = make("li", "link-row");
          item.dataset.linkId = link.id;
          const icon = make("span", "icon");
          icon.setAttribute("aria-hidden", "true");
          paintIcon(icon, link.icon, link.label, false, link.design);
          const title = make("div", "item-name", link.label);
          const savedRow = rowCount(link.row);
          const address = make("small", null, new URL(link.url).hostname +
            (savedRow > count ? ` · ${t("сохранён ряд {row}", { row: savedRow })}` : ""));
          address.title = link.url;
          title.append(address);
          const actions = make("div", "actions");
          actions.append(...moveButtons("link", link.label, linkIndex, links.length),
            button("edit-link", t("Изменить"), t("Изменить ярлык «{label}»", { label: link.label })));
          item.append(grip("link"), icon, title, actions);
          items.append(item);
        }
        if (links.length) row.append(items);
        section.append(row);
      }
      fragment.append(section);
    }
    list.replaceChildren(fragment);
    if (focused) locate(active).focus({ preventScroll: true });
  }

  function selectPanel(name) {
    panel = name;
    for (const control of sheet.querySelectorAll("[data-panel]")) {
      const selected = control.dataset.panel === name;
      control.setAttribute("aria-pressed", selected);
      byId(`${control.dataset.panel}-panel`).hidden = !selected;
    }
    if (name === "shortcuts") renderList();
    if (name === "page") renderPageModel();
    if (name === "appearance") renderTabBarColour();
    if (name === "wallpaper") showWallpaperSettings();
  }

  function fillAppearance(form, appearance) {
    for (const [key, value] of Object.entries(appearance)) {
      const input = form.elements[key];
      if (!input) continue;
      if (input.type === "checkbox") input.checked = value;
      else input.value = value;
    }
    showValues(form);
    if (form === layoutForm) renderLayoutPreview();
  }

  function renderLayoutPreview() {
    const fields = layoutForm.elements;
    const appearance = {
      shortcutOutline: fields.shortcutOutline.checked,
      shortcutOutlineWidth: fields.shortcutOutlineWidth.valueAsNumber,
      shortcutLabelOutline: fields.shortcutLabelOutline.checked,
      shortcutLabelOutlineColor: fields.shortcutLabelOutlineColor.value,
      shortcutLabelOutlineWidth: fields.shortcutLabelOutlineWidth.valueAsNumber,
      shortcutHighlight: fields.shortcutHighlight.checked,
      shortcutOpacity: fields.shortcutOpacity.valueAsNumber,
      shortcutBlur: fields.shortcutBlur.valueAsNumber,
    };
    byId("shortcut-outline-settings").hidden = !appearance.shortcutOutline;
    byId("shortcut-label-outline-settings").hidden = !appearance.shortcutLabelOutline;
    if (!appearance.shortcutOutlineWidth) layoutForm.querySelector("[data-value=shortcutOutlineWidth]").value = t("По теме");
    const icon = { kind: "star" };
    const design = {
      tileHeight: fields.tileHeight.valueAsNumber, iconSize: fields.iconSize.valueAsNumber,
      iconAlign: fields.iconAlign.value, labelAlign: fields.labelAlign.value, contentAlign: fields.contentAlign.value,
      iconPlate: fields.iconPlate.checked, iconEffect: fields.iconEffect.value,
    };
    layoutExample.style.setProperty("--example-width", `${fields.tileSize.valueAsNumber}px`);
    layoutExample.style.setProperty("--tile-size", `${fields.tileSize.valueAsNumber}px`);
    paintShortcut(layoutExample.firstElementChild, { label: t("Ваш ярлык"), icon, design }, false, appearance);
  }

  function pagePreferences() {
    const settings = {};
    for (const key of Object.keys(DEFAULT_PAGE)) {
      const input = pageForm.elements[key];
      if (input) settings[key] = valueOf(input);
    }
    settings.title = settings.title.trim().slice(0, 80);
    settings.subtitle = settings.subtitle.trim().slice(0, 120);
    settings.tabTitle = settings.tabTitle.trim() || DEFAULT_PAGE.tabTitle;
    for (const key of ["searchArt", "tabArt"]) settings[key] = artwork[`${key}File`]?.data ?? currentPageArt[key];
    settings.positions = Object.fromEntries(PAGE_BLOCKS.map(key => [key, FirstFrame.pagePosition({
      positions, layoutMode: settings.layoutMode,
    }, key)]));
    return settings;
  }

  function fillPage(preferences) {
    positions = structuredClone(preferences.positions ?? DEFAULT_PAGE.positions);
    for (const key of ["searchArt", "tabArt"]) {
      currentPageArt[key] = preferences[key];
      artwork[`${key}File`] = null;
      pageForm.elements[`${key}File`].value = "";
      pageForm.elements[`${key}Url`].value = "";
    }
    for (const [key, value] of Object.entries(preferences)) {
      const input = pageForm.elements[key];
      if (!input) continue;
      if (input.type === "checkbox") input.checked = value;
      else input.value = value;
    }
    renderPageModel();
  }

  function renderPageModel() {
    const preferences = pagePreferences();
    const positioned = preferences.layoutMode !== "flow";
    byId("brand-position-settings").hidden = !preferences.showBrand;
    byId("title-settings").hidden = !preferences.showTitle;
    byId("subtitle-settings").hidden = !preferences.showSubtitle;
    byId("search-settings").hidden = !preferences.showSearch;
    byId("search-custom-settings").hidden = preferences.searchIcon !== "custom";
    byId("search-outline-settings").hidden = preferences.searchOutline !== "custom";
    byId("tab-title-settings").hidden = !preferences.showTabTitle;
    byId("tab-custom-settings").hidden = preferences.tabIcon !== "custom";
    byId("layout-drag-hint").hidden = !positioned;
    byId("reset-positions").hidden = !positioned;
    for (const field of pageForm.querySelectorAll("[data-flow-only]")) field.hidden = positioned;
    showValues(pageForm);
    const model = byId("page-model");
    byId("page-panel").toggleAttribute("data-positioned", positioned);
    model.toggleAttribute("data-positioned", positioned);
    FirstFrame.setLayoutMode(pageStage, preferences.layoutMode);
    model.dataset.placement = preferences.placement;
    model.dataset.textAlign = preferences.textAlign;
    model.dataset.rowsAlign = preferences.rowsAlign;
    FirstFrame.applyBrandPosition(model, preferences);
    byId("model-brand").hidden = !preferences.showBrand;
    const title = byId("model-title");
    const subtitle = byId("model-subtitle");
    title.textContent = preferences.title;
    subtitle.textContent = preferences.subtitle;
    title.hidden = !preferences.showTitle || !preferences.title;
    subtitle.hidden = !preferences.showSubtitle || !preferences.subtitle;
    const titleIcon = byId("model-title-icon");
    byId("model-title-row").hidden = title.hidden;
    titleIcon.hidden = title.hidden || preferences.titleIcon === "none";
    if (!titleIcon.hidden) paintIcon(titleIcon, { kind: preferences.titleIcon }, "");
    paintPageIcon(byId("model-search-icon"), preferences.searchIcon, preferences.searchArt);
    paintPageIcon(byId("model-tab-icon"), preferences.tabIcon, preferences.tabArt);
    const tabTitle = byId("model-tab-title");
    tabTitle.textContent = preferences.tabTitle;
    tabTitle.hidden = !preferences.showTabTitle;
    modelBlocks.heading.hidden = title.hidden && subtitle.hidden;
    modelBlocks.search.hidden = !preferences.showSearch;
    modelBlocks.search.style.setProperty("--model-search-width", `${Math.max(25, (preferences.searchWidth + 55) / 10)}%`);
    FirstFrame.applySearchOutline(modelBlocks.search, preferences);
    const group = getState().state.groups[0];
    const groupTitle = byId("model-group-title");
    groupTitle.textContent = group ? groupLabel(group) : "";
    groupTitle.hidden = !group || group.hideTitle === true;
    for (const block of Object.values(modelBlocks)) {
      block.tabIndex = positioned ? 0 : -1;
      if (positioned) FirstFrame.placeComponent(block, preferences);
    }
    const order = FirstFrame.pageOrder(preferences);
    if (order.some((key, index) => pageStage.children[index] !== modelBlocks[key])) {
      const focused = document.activeElement;
      pageStage.append(...order.map(key => modelBlocks[key]));
      if (positioned && pageStage.contains(focused) && !focused.hidden) focused.focus({ preventScroll: true });
    }
  }

  function moveComponent(block, x, y) {
    const layoutMode = pageForm.elements.layoutMode.value;
    const key = block.dataset.component;
    if (layoutMode === "grid") {
      const limit = FirstFrame.gridLimit(block, FirstFrame.gridBounds(pageStage));
      x = Math.min(x, limit.x);
      y = Math.min(y, limit.y);
    }
    positions[key] = FirstFrame.pagePosition({ layoutMode, positions: { [key]: { x, y } } }, key);
    FirstFrame.placeComponent(block, { layoutMode, positions, showSearch: pageForm.elements.showSearch.checked });
  }

  pageStage.addEventListener("pointerdown", event => {
    if (pageFields.disabled || !pageStage.dataset.positioned || event.button !== 0) return;
    const block = event.target.closest("[data-component]");
    if (!block) return;
    const frame = block.getBoundingClientRect();
    componentDrag = { block, pointerId: event.pointerId, dx: event.clientX - frame.left, dy: event.clientY - frame.top };
    block.focus({ preventScroll: true });
    pageStage.setPointerCapture(event.pointerId);
    pageStage.classList.add("moving");
    event.preventDefault();
  });
  pageStage.addEventListener("pointermove", event => {
    if (!componentDrag || event.pointerId !== componentDrag.pointerId) return;
    const { block, dx, dy } = componentDrag;
    const frame = pageStage.getBoundingClientRect();
    let { width, height } = FirstFrame.gridBounds(pageStage);
    if (pageStage.dataset.positioned === "free") {
      width -= block.offsetWidth;
      height -= block.offsetHeight;
    }
    const x = width > 0 ? 100 * (event.clientX - frame.left - pageStage.clientLeft - dx) / width : 0;
    const y = height > 0 ? 100 * (event.clientY - frame.top - pageStage.clientTop - dy) / height : 0;
    moveComponent(block, x, y);
  });
  pageStage.addEventListener("lostpointercapture", () => {
    componentDrag = null;
    pageStage.classList.remove("moving");
    renderPageModel();
  });
  pageStage.addEventListener("keydown", event => {
    const direction = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
    if (pageFields.disabled || !direction || !pageStage.dataset.positioned || !event.target.dataset.component) return;
    event.preventDefault();
    const block = event.target;
    const current = FirstFrame.pagePosition(pagePreferences(), block.dataset.component);
    const grid = pageStage.dataset.positioned === "grid";
    if (grid) {
      const limit = FirstFrame.gridLimit(block, FirstFrame.gridBounds(pageStage));
      current.x = Math.min(current.x, limit.x);
      current.y = Math.min(current.y, limit.y);
    }
    moveComponent(block, current.x + direction[0] * (grid ? GRID_COLUMN_STEP : 3),
      current.y + direction[1] * (grid ? GRID_ROW_STEP : 3));
    renderPageModel();
  });
  byId("reset-positions").addEventListener("click", () => {
    positions = structuredClone(DEFAULT_PAGE.positions);
    renderPageModel();
  });

  function watchArtwork(form, key, repaint) {
    form.elements[key].addEventListener("change", event => {
      const file = event.target.files[0];
      const task = file ? { promise: localArtwork(file, key === "coverFile"), kind: "image" } : null;
      artwork[key] = task;
      const errorBox = form.querySelector(".error");
      errorBox.textContent = "";
      repaint();
      task?.promise.then(data => {
        if (task !== artwork[key]) return;
        task.data = data;
        repaint();
      }, error => {
        if (task === artwork[key]) errorBox.textContent = error.message;
      });
    });
  }

  function remoteArtwork(id, form, address, key, repaint, fromSite = false) {
    byId(id).addEventListener("click", () => runForm(form, async () => {
      const url = webURL(form.elements[address].value, fromSite);
      const origin = `${url.protocol}//${url.hostname}/*`;
      if (!await browser.permissions.request({ origins: [origin] })) {
        throw new Error(t("Разрешите Firefox загрузить изображение с этого сайта."));
      }
      const data = fromSite ? await siteArtwork(url) : await downloadArtwork(url, key === "coverFile");
      const kind = fromSite ? "site" : "image";
      artwork[key] = { data, kind, promise: Promise.resolve(data) };
      form.elements[key].value = "";
      if (key === "iconFile") linkForm.elements.iconKind.value = kind;
      repaint();
    }));
  }

  function renderTabBarColour() {
    const { state, syncEnabled, feed } = getState();
    byId("tab-bar-url").value = browser.runtime.getURL("newtab.html");
    const field = byId("tab-bar-colour");
    const colour = FirstFrame.appearanceFor(state, syncEnabled, feed).background;
    if (field.value !== colour) byId("tab-bar-copy-status").textContent = "";
    field.value = colour;
  }

  function renderSyncControls() {
    const { syncEnabled, feed } = getState();
    byId("hyprland-sync").setAttribute("aria-pressed", syncEnabled);
    byId("hyprland-retry").hidden = !syncEnabled || !["unavailable", "permission"].includes(feed?.status);
    for (const key of PALETTE_KEYS) appearanceForm.elements[key].disabled = syncEnabled;
    byId("palette-file").disabled = syncEnabled;
    const text = {
      connecting: "Подключение к локальному помощнику…",
      ready: "Применены цвета Dux и параметры Hyprland. Ручные цвета сохранены.",
      partial: "Применены доступные параметры. Один из источников темы недоступен.",
      waiting: "Ожидание Dux или Hyprland. Используется сохранённое оформление.",
      unavailable: "Помощник недоступен. Используется сохранённое оформление.",
      permission: "Firefox не разрешил подключение к помощнику.",
    };
    byId("hyprland-status").textContent = t(syncEnabled ? text[feed?.status] ?? text.connecting :
      "При включении Firefox запросит доступ к локальному помощнику.");
  }

  async function toggleTheme(enabled) {
    if (enabled && !await browser.permissions.request({ permissions: ["nativeMessaging"] })) {
      throw new Error(t("Разрешите Firefox подключаться к локальному помощнику."));
    }
    if (getState().syncEnabled !== enabled) await browser.storage.local.set({ [SYNC_KEY]: enabled });
    await browser.runtime.sendMessage({ type: "hyprland.reconcile" });
  }

  function waveCoverFrom(fields) {
    return {
      kind: "waves", seed: waveSeed, color: fields.coverColor.value, waveColor: fields.waveColor.value,
      amplitude: fields.waveAmplitude.valueAsNumber, density: fields.waveDensity.valueAsNumber,
      style: fields.waveStyle.value, motion: fields.waveMotion.checked,
      bend: fields.waveBend.valueAsNumber, dotSize: fields.waveDotSize.valueAsNumber,
      lineWidth: fields.waveLineWidth.valueAsNumber,
    };
  }

  function fillWaveFields(fields, cover, defaultColor) {
    fields.coverColor.value = cover?.color ?? defaultColor;
    fields.waveColor.value = cover?.waveColor ?? "#50ccff";
    fields.waveAmplitude.value = cover?.amplitude ?? 58;
    fields.waveDensity.value = cover?.density ?? 65;
    fields.waveBend.value = cover?.bend ?? 50;
    fields.waveDotSize.value = cover?.dotSize ?? 100;
    fields.waveLineWidth.value = cover?.lineWidth ?? 100;
    fields.waveStyle.value = ["lines", "filled"].includes(cover?.style) ? cover.style : "dots";
    fields.waveMotion.checked = cover?.motion === true;
    waveSeed = cover?.seed ?? randomWaveSeed();
  }

  function updateWavePresetButtons() {
    const available = Boolean(linkForm.elements.wavePresetId.value);
    byId("apply-wave-preset").disabled = !available;
    byId("delete-wave-preset").disabled = !available;
  }

  function renderWavePresets(selected) {
    const field = linkForm.elements.wavePresetId;
    const id = selected ?? field.value;
    const presets = getState().state.wavePresets ?? [];
    field.replaceChildren(new Option(t(presets.length ? "Выберите пресет" : "Сохранённых пресетов пока нет"), ""),
      ...presets.map(({ id, name }) => new Option(name, id)));
    field.value = presets.some(preset => preset.id === id) ? id : "";
    updateWavePresetButtons();
  }

  function linkLabelOutline(fields) {
    const mode = fields.shortcutLabelOutline.value;
    if (mode === "on") return {
      shortcutLabelOutline: true,
      shortcutLabelOutlineColor: fields.shortcutLabelOutlineColor.value,
      shortcutLabelOutlineWidth: fields.shortcutLabelOutlineWidth.valueAsNumber,
    };
    return mode === "off" ? { shortcutLabelOutline: false } : {};
  }

  function designFrom(fields, coverImage) {
    const design = linkLabelOutline(fields);
    if (fields.customIconColor.checked) {
      design.iconColor = fields.iconColor.value;
      if (fields.iconKind.value === "image" && fields.tintIcon.checked) design.tintIcon = true;
    }
    if (fields.customIconSize.checked) design.iconSize = fields.iconSize.valueAsNumber;
    if (fields.iconPlate.value) design.iconPlate = fields.iconPlate.value === "on";
    if (fields.iconEffect.value) design.iconEffect = fields.iconEffect.value;
    if (fields.customTileHeight.checked) design.tileHeight = fields.tileHeight.valueAsNumber;
    for (const key of ["iconAlign", "labelAlign", "contentAlign"]) {
      if (fields[key].value) design[key] = fields[key].value;
    }
    if (fields.hideLabel.checked) design.hideLabel = true;
    if (fields.customMaterial.checked) {
      design.shortcutOpacity = fields.shortcutOpacity.valueAsNumber;
      design.shortcutBlur = fields.shortcutBlur.valueAsNumber;
    }
    if (fields.coverKind.value === "color") design.cover = { kind: "color", color: fields.coverColor.value };
    if (fields.coverKind.value === "waves") design.cover = waveCoverFrom(fields);
    if (fields.coverKind.value === "image" && coverImage) {
      design.cover = {
        kind: "image", data: coverImage,
        shade: fields.coverShade.valueAsNumber, position: fields.coverPosition.valueAsNumber,
      };
    }
    if (fields.effect.value !== "theme") {
      design.effect = fields.effect.value;
      if (design.effect !== "none") {
        design.duration = fields.duration.valueAsNumber;
        if (design.effect === "lift") {
          design.liftHeight = fields.liftHeight.valueAsNumber;
        } else if (design.effect === "book") {
          design.bookEdge = fields.bookEdge.value;
          design.bookAngle = fields.bookAngle.valueAsNumber;
          if (fields.customBookBacking.checked) design.bookBacking = fields.bookBacking.value;
        } else {
          design.intensity = fields.intensity.valueAsNumber;
        }
      }
    }
    return design;
  }

  function updatePreview() {
    const fields = linkForm.elements;
    const kind = fields.iconKind.value;
    byId("glyph-field").hidden = kind !== "glyph";
    byId("image-field").hidden = kind !== "image";
    byId("icon-color-field").hidden = !fields.customIconColor.checked;
    byId("icon-tint-field").hidden = kind !== "image" || !fields.customIconColor.checked;
    byId("icon-size-field").hidden = !fields.customIconSize.checked;
    byId("tile-height-field").hidden = !fields.customTileHeight.checked;
    byId("link-label-outline-settings").hidden = fields.shortcutLabelOutline.value !== "on";
    const waves = fields.coverKind.value === "waves";
    const styles = { dots: "Плотность точек", lines: "Плотность линий", filled: "Плотность волн" };
    const waveStyle = fields.waveStyle.value;
    byId("wave-density-label").textContent = t(styles[waveStyle]);
    byId("wave-dot-size-field").hidden = waveStyle !== "dots";
    byId("wave-line-width-field").hidden = waveStyle === "dots";
    byId("cover-color-field").hidden = fields.coverKind.value !== "color" && !waves;
    byId("cover-wave-fields").hidden = !waves;
    byId("custom-material-fields").hidden = !fields.customMaterial.checked;
    byId("cover-image-fields").hidden = fields.coverKind.value !== "image";
    byId("effect-sliders").hidden = ["none", "theme"].includes(fields.effect.value);
    byId("effect-intensity").hidden = ["lift", "book"].includes(fields.effect.value);
    byId("lift-height").hidden = fields.effect.value !== "lift";
    byId("book-controls").hidden = fields.effect.value !== "book";
    byId("book-color-field").hidden = !fields.customBookBacking.checked;
    byId("play-preview").disabled = fields.effect.value === "none";
    for (const choice of gallery.children) choice.setAttribute("aria-pressed", choice.dataset.kind === kind);
    showValues(linkForm);
    const imported = artwork.iconFile?.kind === kind ? artwork.iconFile.data : undefined;
    const icon = { kind, glyph: fields.glyph.value, data: imported ?? (currentImage?.kind === kind ? currentImage.data : undefined) };
    const design = designFrom(fields, artwork.coverFile?.data ?? currentCover);
    paintShortcut(preview, { icon, design, label: fields.label.value.trim() || t("Название сайта") });
  }

  function editorSection(section) {
    for (const control of linkDialog.querySelectorAll("[data-editor]")) {
      const selected = control.dataset.editor === section;
      control.setAttribute("aria-pressed", selected);
      byId(`editor-${control.dataset.editor}`).hidden = !selected;
    }
  }

  function editLink(trigger, destination, id, targetRow) {
    const { state, syncEnabled, feed } = getState();
    const { groups } = state;
    const found = id ? findLink(groups, id) : null;
    linkId = id;
    linkForm.reset();
    const fields = linkForm.elements;
    fields.groupId.replaceChildren(...groups.map(group => new Option(groupLabel(group), group.id)));
    fields.groupId.value = found?.group.id ?? destination ?? DEFAULT_GROUP;
    const currentRow = rowCount(found?.link.row ?? targetRow);
    const count = rowCount(state.appearance.rows);
    const choices = Array.from({ length: count }, (_, index) => new Option(t("Ряд {row}", { row: index + 1 }), index + 1));
    if (currentRow > count) choices.push(new Option(t("Ряд {row} (сейчас в {visible}-м)", { row: currentRow, visible: count }), currentRow));
    fields.row.replaceChildren(...choices);
    fields.row.value = currentRow;
    fields.label.value = found?.link.label ?? "";
    fields.url.value = found?.link.url ?? "";
    fields.iconKind.value = found?.link.icon.kind ?? "initial";
    fields.glyph.value = found?.link.icon.glyph ?? "";
    currentImage = found?.link.icon;
    const design = found?.link.design;
    const theme = FirstFrame.appearanceFor(state, syncEnabled, feed);
    fields.hideLabel.checked = Boolean(design?.hideLabel);
    fields.customIconColor.checked = Boolean(design?.iconColor);
    fields.iconColor.value = design?.iconColor ?? theme.accent;
    fields.tintIcon.checked = Boolean(design?.tintIcon);
    fields.customIconSize.checked = Number.isFinite(design?.iconSize);
    fields.iconSize.value = design?.iconSize ?? theme.iconSize;
    fields.iconPlate.value = typeof design?.iconPlate === "boolean" ? (design.iconPlate ? "on" : "off") : "";
    fields.iconEffect.value = design?.iconEffect ?? "";
    fields.shortcutLabelOutline.value = typeof design?.shortcutLabelOutline === "boolean" ?
      (design.shortcutLabelOutline ? "on" : "off") : "";
    fields.shortcutLabelOutlineColor.value = design?.shortcutLabelOutlineColor ?? theme.shortcutLabelOutlineColor;
    fields.shortcutLabelOutlineWidth.value = design?.shortcutLabelOutlineWidth ?? theme.shortcutLabelOutlineWidth;
    fields.customTileHeight.checked = Number.isFinite(design?.tileHeight);
    fields.tileHeight.value = design?.tileHeight ?? theme.tileHeight;
    for (const key of ["iconAlign", "labelAlign", "contentAlign"]) fields[key].value = design?.[key] ?? "";
    fields.coverKind.value = design?.cover?.kind ?? "theme";
    fillWaveFields(fields, design?.cover, theme.surface);
    renderWavePresets("");
    byId("wave-preset-status").textContent = "";
    fields.customMaterial.checked = Number.isFinite(design?.shortcutOpacity) || Number.isFinite(design?.shortcutBlur);
    fields.shortcutOpacity.value = design?.shortcutOpacity ?? theme.shortcutOpacity;
    fields.shortcutBlur.value = design?.shortcutBlur ?? theme.shortcutBlur;
    fields.coverShade.value = design?.cover?.shade ?? 50;
    fields.coverPosition.value = design?.cover?.position ?? 50;
    fields.effect.value = design?.effect ?? "theme";
    fields.intensity.value = design?.intensity ?? 55;
    fields.duration.value = design?.duration ?? 220;
    fields.liftHeight.value = design?.liftHeight ?? Math.max(1, Math.round(8 * (design?.intensity ?? 55) / 100));
    fields.bookEdge.value = design?.bookEdge ?? "right";
    fields.bookAngle.value = design?.bookAngle ?? 32;
    fields.customBookBacking.checked = Boolean(design?.bookBacking);
    fields.bookBacking.value = design?.bookBacking ?? theme.accent;
    currentCover = design?.cover?.data;
    artwork.iconFile = null;
    artwork.coverFile = null;
    clearTimeout(previewTimer);
    preview.classList.remove("effect-preview");
    byId("link-title").textContent = t(id ? "Изменить ярлык" : "Новый ярлык");
    linkForm.querySelector("[value=delete]").hidden = !id;
    editorSection("general");
    updatePreview();
    showEditDialog(linkDialog, trigger);
  }

  function editGroup(trigger, id) {
    groupId = id;
    const group = id ? findGroup(getState().state.groups, id) : null;
    groupForm.elements.label.value = group ? groupLabel(group) : "";
    groupForm.elements.hideTitle.checked = group?.hideTitle === true;
    byId("group-title").textContent = t(id ? "Изменить группу" : "Новая группа");
    const canDelete = Boolean(id && id !== DEFAULT_GROUP);
    groupForm.querySelector("[value=delete]").hidden = !canDelete;
    byId("group-delete-hint").hidden = !canDelete;
    showEditDialog(groupDialog, trigger);
  }

  function showEditDialog(dialog, trigger) {
    dialog.querySelector(".error").textContent = "";
    dialog.returnFocus = trigger;
    dialog.showModal();
  }

  function changeWallpaperSource() {
    const { source, file, url } = wallpaperForm.elements;
    const isFile = source.value === "file";
    const isURL = source.value === "url";
    byId("wallpaper-file-field").hidden = !isFile;
    byId("wallpaper-url-field").hidden = !isURL;
    byId("wallpaper-media-hint").hidden = !isFile && !isURL;
    byId("wallpaper-animation-hint").hidden = isFile || isURL;
    file.disabled = !isFile;
    url.disabled = !isURL;
    file.required = isFile;
    url.required = isURL;
  }

  function showWallpaperSettings() {
    const wallpaper = getState().state.wallpaper;
    byId("clear-wallpaper").hidden = !wallpaper;
    byId("wallpaper-title").textContent = wallpaper?.title ?? t("Используется цвет темы");
    byId("wallpaper-kind").textContent = t(Object.hasOwn(WALLPAPER_ANIMATIONS, wallpaper?.kind) ?
      "Анимация · цвет акцента" : { video: "Видео · без звука", image: "Изображение" }[wallpaper?.kind] ??
      "Выберите изображение, видео или анимацию");
    const image = byId("wallpaper-preview");
    image.hidden = !wallpaper?.poster;
    if (wallpaper?.poster) image.src = wallpaper.poster;
    else image.removeAttribute("src");
  }

  submit(linkForm, async operation => {
    const id = linkId;
    if (operation === "delete") {
      return save(next => {
        const found = findLink(next.groups, id);
        found.group.links.splice(found.index, 1);
      });
    }
    const fields = linkForm.elements;
    const label = nameFrom(linkForm);
    const url = webURL(fields.url.value, true).href;
    const target = fields.groupId.value;
    const selectedRow = rowCount(Number(fields.row.value));
    const icon = { kind: fields.iconKind.value };
    if (icon.kind === "glyph") {
      icon.glyph = fields.glyph.value.trim();
      if (!icon.glyph) {
        editorSection("art");
        throw new Error(t("Укажите символ или эмодзи."));
      }
    }
    if (icon.kind === "image" || icon.kind === "site") {
      if (artwork.iconFile?.kind === icon.kind) icon.data = await artwork.iconFile.promise;
      else if (currentImage?.kind === icon.kind) icon.data = currentImage.data;
      if (!icon.data) {
        editorSection("art");
        throw new Error(t("Выберите файл иконки."));
      }
    }
    let coverImage;
    if (fields.coverKind.value === "image") {
      coverImage = artwork.coverFile ? await artwork.coverFile.promise : currentCover;
      if (!coverImage) {
        editorSection("art");
        throw new Error(t("Выберите файл обложки."));
      }
    }
    const design = designFrom(fields, coverImage);
    return save(next => {
      const destination = findGroup(next.groups, target);
      const link = { id: id ?? crypto.randomUUID(), label, url, icon };
      if (selectedRow > 1) link.row = selectedRow;
      if (Object.keys(design).length) link.design = design;
      if (id) {
        const found = findLink(next.groups, id);
        if (found.group === destination && rowCount(found.link.row) === selectedRow) {
          destination.links[found.index] = link;
          return;
        }
        found.group.links.splice(found.index, 1);
      }
      destination.links.push(link);
    });
  }, true);

  submit(groupForm, operation => {
    const id = groupId;
    if (operation === "delete") {
      return save(next => {
        if (id === DEFAULT_GROUP) return;
        const group = findGroup(next.groups, id);
        findGroup(next.groups, DEFAULT_GROUP).links.push(...group.links);
        next.groups.splice(next.groups.indexOf(group), 1);
      });
    }
    const label = nameFrom(groupForm);
    const hideTitle = groupForm.elements.hideTitle.checked;
    return save(next => {
      if (id) {
        const group = findGroup(next.groups, id);
        if (label !== groupLabel(group)) group.label = label;
        group.hideTitle = hideTitle;
      } else {
        next.groups.push({ id: crypto.randomUUID(), label, hideTitle, links: [] });
      }
    });
  }, true);

  async function saveAppearance(form) {
    const changes = {};
    const baseline = baselines.get(form);
    for (const key of Object.keys(DEFAULT_APPEARANCE)) {
      const input = form.elements[key];
      if (!input || input.disabled) continue;
      const value = valueOf(input);
      if (value !== baseline[key]) changes[key] = value;
    }
    await save(next => Object.assign(next.appearance, changes));
    baselines.set(form, { ...DEFAULT_APPEARANCE, ...getState().state.appearance });
  }

  submit(appearanceForm, () => saveAppearance(appearanceForm));
  submit(layoutForm, () => saveAppearance(layoutForm));
  submit(backgroundStyleForm, () => saveAppearance(backgroundStyleForm));
  submit(pageForm, async () => {
    const preferences = pagePreferences();
    if (preferences.showSearch) {
      const suggestions = suggestionPermissions(preferences.searchSuggestions);
      const permissions = browser.search?.query ? suggestions : { ...suggestions, permissions: ["search"] };
      if (permissions && !await browser.permissions.request(permissions)) {
        throw new Error(t(suggestions ? "Разрешите интернет-подсказки или выберите «Выключены»." :
          "Разрешите использовать поиск Firefox."));
      }
    }
    for (const [key, active, message] of [
      ["searchArt", preferences.showSearch && preferences.searchIcon === "custom", "Выберите файл или загрузите иконку поиска по ссылке."],
      ["tabArt", preferences.tabIcon === "custom", "Выберите файл или загрузите иконку вкладки по ссылке."],
    ]) {
      if (!active) continue;
      const task = artwork[`${key}File`];
      if (task) preferences[key] = await task.promise;
      if (!preferences[key]) throw new Error(t(message));
    }
    const changes = Object.fromEntries(
      Object.entries(preferences).filter(([key, value]) => key === "positions" ?
        JSON.stringify(value) !== JSON.stringify(initialPage[key]) : value !== initialPage[key]),
    );
    await save(next => {
      const current = FirstFrame.pageFor(next);
      next.page = { ...next.page, positions: current.positions, gridVersion: current.gridVersion, ...changes };
    });
    initialPage = FirstFrame.pageFor(getState().state);
    currentPageArt.searchArt = initialPage.searchArt;
    currentPageArt.tabArt = initialPage.tabArt;
  });
  byId("clear-search-history").addEventListener("click", () => runForm(pageForm, async () => {
    await clearSearchHistory();
    byId("search-history-status").textContent = t("Недавние запросы удалены.");
  }));

  submit(wallpaperForm, async () => {
    const fields = wallpaperForm.elements;
    const kind = fields.source.value;
    const animation = Object.hasOwn(WALLPAPER_ANIMATIONS, kind);
    const file = fields.file.files[0];
    const url = kind === "url" ? webURL(fields.url.value) : null;
    if (url) {
      const origin = `${url.protocol}//${url.hostname}/*`;
      if (!await browser.permissions.request({ origins: [origin] })) {
        throw new Error(t("Разрешите Firefox скачать файл с этого сайта."));
      }
    }
    progress.textContent = t(animation ? "Установка анимации…" : url ? "Скачивание файла…" : "Подготовка файла…");
    try {
      const { downloadWallpaper, prepareWallpaper, replaceWallpaper } = await import("./wallpaper.js");
      let candidate;
      if (animation) {
        candidate = { metadata: { id: crypto.randomUUID(), kind, title: WALLPAPER_ANIMATIONS[kind] } };
      } else {
        const source = url ? await downloadWallpaper(url) : { blob: file, title: file.name };
        candidate = await prepareWallpaper(source.blob, source.title);
      }
      await replaceWallpaper(save, candidate);
      wallpaperForm.reset();
      changeWallpaperSource();
      progress.textContent = t("Фон установлен.");
    } catch (error) {
      progress.textContent = "";
      throw error;
    }
  });

  const iconSelect = linkForm.elements.iconKind;
  for (const option of iconSelect.options) {
    if (["glyph", "image", "site"].includes(option.value)) continue;
    const choice = button("pick-icon", "", option.textContent);
    choice.dataset.kind = option.value;
    choice.title = option.textContent;
    const glyph = make("span", "icon");
    glyph.setAttribute("aria-hidden", "true");
    paintIcon(glyph, { kind: option.value }, I18n.language === "ru" ? "А" : "A");
    choice.append(glyph);
    gallery.append(choice);
  }
  gallery.addEventListener("click", event => {
    const choice = event.target.closest("[data-kind]");
    if (!choice) return;
    iconSelect.value = choice.dataset.kind;
    updatePreview();
  });
  linkDialog.querySelector(".editor-tabs").addEventListener("click", event => {
    const section = event.target.closest("[data-editor]")?.dataset.editor;
    if (section) editorSection(section);
  });
  byId("play-preview").addEventListener("click", () => {
    clearTimeout(previewTimer);
    preview.classList.add("effect-preview");
    previewTimer = setTimeout(() => preview.classList.remove("effect-preview"), linkForm.elements.duration.valueAsNumber + 200);
  });
  byId("regenerate-waves").addEventListener("click", () => {
    waveSeed = randomWaveSeed(waveSeed);
    updatePreview();
  });
  const wavePresetFields = linkForm.elements;
  wavePresetFields.wavePresetId.addEventListener("change", updateWavePresetButtons);
  byId("apply-wave-preset").addEventListener("click", () => {
    const preset = getState().state.wavePresets?.find(item => item.id === wavePresetFields.wavePresetId.value);
    if (!preset) return;
    fillWaveFields(wavePresetFields, preset.cover, DEFAULT_APPEARANCE.surface);
    byId("wave-preset-status").textContent = t("Пресет применён к предпросмотру. Сохраните ярлык.");
    updatePreview();
  });
  byId("save-wave-preset").addEventListener("click", () => runForm(linkForm, async () => {
    const name = wavePresetFields.wavePresetName.value.trim().slice(0, 60);
    if (!name) throw new Error(t("Введите название пресета."));
    const foldedName = name.toLocaleLowerCase("ru");
    const cover = waveCoverFrom(wavePresetFields);
    const id = crypto.randomUUID();
    await save(next => {
      const presets = next.wavePresets ??= [];
      if (presets.some(preset => preset.name.toLocaleLowerCase("ru") === foldedName)) {
        throw new Error(t("Пресет с таким названием уже существует."));
      }
      presets.push({ id, name, cover });
    });
    wavePresetFields.wavePresetName.value = "";
    renderWavePresets(id);
    byId("wave-preset-status").textContent = t("Пресет сохранён.");
  }));
  wavePresetFields.wavePresetName.addEventListener("keydown", event => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    byId("save-wave-preset").click();
  });
  byId("delete-wave-preset").addEventListener("click", () => runForm(linkForm, async () => {
    const id = wavePresetFields.wavePresetId.value;
    if (!id) return;
    await save(next => { next.wavePresets = (next.wavePresets ?? []).filter(preset => preset.id !== id); });
    byId("wave-preset-status").textContent = t("Пресет удалён из списка.");
  }));
  linkForm.addEventListener("input", event => {
    const fields = linkForm.elements;
    const outlineSettings = byId("link-label-outline-settings");
    if (event.target === fields.shortcutLabelOutline || outlineSettings.contains(event.target)) {
      outlineSettings.hidden = fields.shortcutLabelOutline.value !== "on";
      showValues(linkForm);
      paintShortcutLabelOutline(preview, linkLabelOutline(fields));
    } else {
      updatePreview();
    }
  });
  linkForm.addEventListener("invalid", event => {
    if (invalidTabPending) return;
    const section = event.target.closest(".editor-section[id]");
    if (section) editorSection(section.id.slice("editor-".length));
    invalidTabPending = true;
    setTimeout(() => { invalidTabPending = false; }, 0);
  }, true);
  watchArtwork(linkForm, "iconFile", updatePreview);
  watchArtwork(linkForm, "coverFile", updatePreview);
  watchArtwork(pageForm, "searchArtFile", renderPageModel);
  watchArtwork(pageForm, "tabArtFile", renderPageModel);
  remoteArtwork("use-site-icon", linkForm, "url", "iconFile", updatePreview, true);
  remoteArtwork("download-shortcut-icon", linkForm, "iconUrl", "iconFile", updatePreview);
  remoteArtwork("download-shortcut-cover", linkForm, "coverUrl", "coverFile", updatePreview);
  remoteArtwork("download-search-art", pageForm, "searchArtUrl", "searchArtFile", renderPageModel);
  remoteArtwork("download-tab-art", pageForm, "tabArtUrl", "tabArtFile", renderPageModel);

  appearanceForm.addEventListener("input", () => showValues(appearanceForm));
  for (const control of sheet.querySelectorAll("[data-copy-tab-bar]")) {
    control.addEventListener("click", async () => {
      const field = byId(control.dataset.copyTabBar);
      const status = byId("tab-bar-copy-status");
      try {
        await navigator.clipboard.writeText(field.value);
        status.textContent = t("Скопировано.");
      } catch {
        field.focus();
        field.select();
        status.textContent = t("Значение выделено. Нажмите Ctrl+C.");
      }
    });
  }
  backgroundStyleForm.addEventListener("input", () => showValues(backgroundStyleForm));
  layoutForm.addEventListener("input", () => {
    showValues(layoutForm);
    renderLayoutPreview();
  });
  pageForm.addEventListener("input", renderPageModel);
  byId("palette-file").addEventListener("change", event => {
    const file = event.target.files[0];
    if (file) runForm(appearanceForm, async () => fillAppearance(appearanceForm, await importPalette(file)));
  });
  byId("reset-appearance").addEventListener("click", () => {
    appearanceForm.reset();
    appearanceForm.querySelector(".error").textContent = "";
    fillAppearance(appearanceForm, DEFAULT_APPEARANCE);
  });
  byId("reset-layout").addEventListener("click", () => {
    layoutForm.querySelector(".error").textContent = "";
    fillAppearance(layoutForm, DEFAULT_APPEARANCE);
  });
  byId("reset-page").addEventListener("click", () => {
    pageForm.querySelector(".error").textContent = "";
    fillPage(DEFAULT_PAGE);
  });
  byId("hyprland-sync").addEventListener("click", () => {
    runForm(appearanceForm, () => toggleTheme(!getState().syncEnabled));
  });
  byId("hyprland-retry").addEventListener("click", () => runForm(appearanceForm, () => toggleTheme(true)));
  wallpaperForm.elements.source.addEventListener("change", changeWallpaperSource);
  byId("clear-wallpaper").addEventListener("click", () => runForm(wallpaperForm, async () => {
    const { replaceWallpaper } = await import("./wallpaper.js");
    await replaceWallpaper(save, null);
    progress.textContent = t("Используется цвет темы.");
  }));

  for (const dialog of [sheet, linkDialog, groupDialog]) {
    for (const control of dialog.querySelectorAll("[data-close]")) {
      control.addEventListener("click", () => {
        if (!dialog.querySelector("fieldset:disabled")) closeDialog(dialog);
      });
    }
    dialog.addEventListener("cancel", event => {
      event.preventDefault();
      if (!dialog.querySelector("fieldset:disabled")) closeDialog(dialog);
    });
    dialog.addEventListener("close", () => {
      if (dialog === sheet) browser.tabs.getCurrent().then(tab => {
        if (tab?.id !== undefined) return browser.tabs.remove(tab.id);
      }).catch(console.error);
      else locate(dialog.returnFocus).focus({ preventScroll: true });
    });
  }

  sheet.querySelector(".sections").addEventListener("click", event => {
    const name = event.target.closest("[data-panel]")?.dataset.panel;
    if (name && name !== panel) selectPanel(name);
  });
  byId("add-group").addEventListener("click", event => editGroup(event.currentTarget));
  byId("change-rows").addEventListener("click", () => {
    selectPanel("layout");
    layoutForm.elements.rows.focus();
  });
  list.addEventListener("click", event => {
    const control = event.target.closest("[data-action]");
    if (!control) return;
    const action = control.dataset.action;
    const group = control.closest("[data-group-id]").dataset.groupId;
    const link = control.closest("[data-link-id]")?.dataset.linkId;
    if (action === "add-link" || action === "edit-link") {
      const row = rowCount(Number(control.closest("[data-setting-row]")?.dataset.settingRow));
      editLink(control, group, link, row);
    }
    else if (action === "edit-group") editGroup(control, group);
    else {
      const delta = action.startsWith("up-") ? -1 : 1;
      reorder(next => {
        if (link) {
          const found = findLink(next.groups, link);
          const count = rowCount(next.appearance.rows);
          const row = linksByRow(found.group.links, count)[rowFor(found.link, count) - 1];
          const neighbor = row[row.indexOf(found.link) + delta];
          if (neighbor) {
            const neighborIndex = found.group.links.indexOf(neighbor);
            [found.group.links[found.index], found.group.links[neighborIndex]] = [neighbor, found.link];
          }
        } else {
          shift(next.groups, next.groups.indexOf(findGroup(next.groups, group)), delta);
        }
      });
    }
  });

  function highlight(element, marker) {
    if (highlighted?.element === element && highlighted?.marker === marker) return;
    highlighted?.element.classList.remove(highlighted.marker);
    highlighted = element ? { element, marker } : null;
    if (element) element.classList.add(marker);
  }

  function dropTarget(event) {
    const group = event.target.closest("[data-group-id]");
    if (!dragging || !group) return null;
    const groupId = group.dataset.groupId;
    const row = event.target.closest("[data-link-id]");
    const rowArea = event.target.closest("[data-setting-row]");
    const linkId = row?.dataset.linkId;
    if (dragging.id === (dragging.kind === "group" ? groupId : linkId)) return null;
    const element = dragging.kind === "group" ? group : row ?? rowArea ?? group;
    const rect = element.getBoundingClientRect();
    const after = event.clientY >= rect.top + rect.height / 2;
    const marker = dragging.kind === "link" && !row ? "drop-end" : after ? "drop-after" : "drop-before";
    return { element, marker, after, groupId, linkId, row: rowCount(Number(rowArea?.dataset.settingRow)) };
  }

  async function reorder(change) {
    reorderError.textContent = "";
    try {
      await save(change);
    } catch (error) {
      reorderError.textContent = error.message;
    }
  }

  function finishDrag() {
    dragging = null;
    highlight(null);
  }

  list.addEventListener("dragstart", event => {
    const handle = event.target.closest("[data-drag]");
    if (!handle) return;
    const kind = handle.dataset.drag;
    const id = kind === "link" ? handle.closest("[data-link-id]").dataset.linkId :
      handle.closest("[data-group-id]").dataset.groupId;
    dragging = { kind, id };
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("application/x-quiet-newtab", id);
  });
  list.addEventListener("dragover", event => {
    const target = dropTarget(event);
    highlight(target?.element, target?.marker);
    if (target) {
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
    }
  });
  list.addEventListener("dragleave", event => {
    if (!list.contains(event.relatedTarget)) highlight(null);
  });
  document.addEventListener("dragend", finishDrag);
  list.addEventListener("drop", event => {
    const target = dropTarget(event);
    if (!target) return;
    event.preventDefault();
    const { kind, id } = dragging;
    finishDrag();
    reorder(next => {
      const destination = findGroup(next.groups, target.groupId);
      const offset = Number(target.after);
      if (kind === "group") {
        const source = findGroup(next.groups, id);
        next.groups.splice(next.groups.indexOf(source), 1);
        next.groups.splice(next.groups.indexOf(destination) + offset, 0, source);
      } else {
        const source = findLink(next.groups, id);
        const count = rowCount(next.appearance.rows);
        const anchor = target.linkId ? findLink([destination], target.linkId) : null;
        const row = anchor ? rowFor(anchor.link, count) : Math.min(target.row, count);
        if (source.group !== destination || rowFor(source.link, count) !== row) {
          if (row === 1) delete source.link.row;
          else source.link.row = row;
        }
        source.group.links.splice(source.index, 1);
        const index = target.linkId ? findLink([destination], target.linkId).index + offset : destination.links.length;
        destination.links.splice(index, 0, source.link);
      }
    });
  });

  return {
    open() {
      if (sheet.open) return;
      const appearance = { ...DEFAULT_APPEARANCE, ...getState().state.appearance };
      for (const form of [appearanceForm, layoutForm, backgroundStyleForm]) {
        baselines.set(form, appearance);
        form.reset();
        fillAppearance(form, appearance);
      }
      initialPage = FirstFrame.pageFor(getState().state);
      fillPage(initialPage);
      renderSyncControls();
      changeWallpaperSource();
      selectPanel(panel);
      sheet.showModal();
    },
    refresh() {
      if (!sheet.open) return;
      if (linkDialog.open) renderWavePresets();
      if (panel === "shortcuts") renderList();
      if (panel === "page") renderPageModel();
      if (panel === "appearance") renderTabBarColour();
      if (panel === "wallpaper") showWallpaperSettings();
    },
    sync() {
      if (!sheet.open) return;
      renderSyncControls();
      if (panel === "appearance") renderTabBarColour();
    },
  };
}

