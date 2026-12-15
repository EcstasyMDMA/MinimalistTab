"use strict";

const TabBar = (() => {
  const NEW_TAB_URL = browser.runtime.getURL("newtab.html");
  const SESSION_KEY = "tabBarWindows";
  let colours;
  let painted;
  let queue = Promise.resolve();

  function textOn(colour) {
    return FirstFrame.luminance(colour) > .18 ? "#131316" : "#ffffff";
  }

  function palette(data) {
    const state = data[FirstFrame.STORAGE_KEY];
    if (!state?.appearance?.tintTabBar) return null;
    const { background, surface } = FirstFrame.appearanceFor(state, data[FirstFrame.SYNC_KEY], data[FirstFrame.FEED_KEY]);
    const frame = background.slice(0, 7);
    const selected = surface.slice(0, 7);
    return {
      frame, frame_inactive: frame, tab_background_text: textOn(frame),
      tab_selected: selected, tab_text: textOn(selected),
    };
  }

  function withWindows(action) {
    if (colours === null && painted && !Object.keys(painted).length) return;
    queue = queue.then(async () => {
      painted ??= (await browser.storage.session.get(SESSION_KEY))[SESSION_KEY] ?? {};
      if (await action()) await browser.storage.session.set({ [SESSION_KEY]: painted });
    }).catch(error => console.error("Панель вкладок Firefox:", error));
    return queue;
  }

  function matches(theme, expected) {
    return expected && Object.entries(expected).every(([key, value]) => theme.colors?.[key] === value);
  }

  async function setWindow(id, next) {
    const previous = painted[id];
    if (!next) {
      if (!previous) return false;
      await browser.theme.reset(id);
      delete painted[id];
      return true;
    }

    const current = await browser.theme.getCurrent(id);
    const owned = matches(current, previous);
    // A window override would replace another add-on's or a custom theme.
    if (!owned && Object.values(current).some(Boolean)) {
      delete painted[id];
      return Boolean(previous);
    }
    if (owned && matches(current, next)) return false;
    await browser.theme.update(id, { colors: next });
    painted[id] = next;
    return true;
  }

  function reconcile(windowId) {
    return withWindows(async () => {
      if (colours === undefined) {
        const data = await browser.storage.local.get(FirstFrame.KEYS);
        if (colours === undefined) colours = palette(data);
      }
      const next = colours;
      const tabs = next ? await browser.tabs.query({ active: true, windowId }) : [];
      const newTabs = new Set(tabs.filter(tab => tab.url === NEW_TAB_URL).map(tab => tab.windowId));
      const ids = windowId === undefined ? new Set([...Object.keys(painted).map(Number), ...newTabs]) : [windowId];
      let changed = false;
      for (const id of ids) {
        try {
          if (await setWindow(id, newTabs.has(id) ? next : null)) changed = true;
        } catch (error) {
          // A window can close between querying tabs and applying the theme.
          if (await browser.windows.get(id).catch(() => null)) console.error("Панель вкладок Firefox:", error);
          else if (painted[id]) {
            delete painted[id];
            changed = true;
          }
        }
      }
      return changed;
    });
  }

  browser.tabs.onActivated.addListener(({ windowId }) => reconcile(windowId));
  browser.tabs.onUpdated.addListener((_tabId, _change, tab) => {
    if (tab.active) return reconcile(tab.windowId);
  }, { properties: ["status"] });
  browser.windows.onRemoved.addListener(id => withWindows(() => {
    if (!painted[id]) return false;
    delete painted[id];
    return true;
  }));

  return {
    configure(data) {
      const next = palette(data);
      if (JSON.stringify(colours) === JSON.stringify(next)) return;
      colours = next;
      return reconcile();
    },
  };
})();
