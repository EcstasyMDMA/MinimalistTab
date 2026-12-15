"use strict";

const FirstFrame = (() => {
  const STORAGE_KEY = "dashboard";
  const SYNC_KEY = "hyprlandEnabled";
  const FEED_KEY = "hyprlandFeed";
  const KEYS = [STORAGE_KEY, SYNC_KEY, FEED_KEY];
  const CACHE_KEY = "quiet-newtab:first-frame:3";
  const CACHE_LIMIT = 64 * 1024;
  const MAX_ROWS = 6;
  const DEFAULT_APPEARANCE = {
    tileSize: 134, tileHeight: 98, iconSize: 29, gap: 12, inset: 24, rows: 1,
    iconAlign: "center", labelAlign: "center", contentAlign: "space-between",
    iconPlate: true, iconEffect: "flat",
    shortcutOutline: true, shortcutOutlineWidth: 0, shortcutHighlight: true,
    shortcutLabelOutline: false, shortcutLabelOutlineColor: "#131316", shortcutLabelOutlineWidth: 1,
    shortcutOpacity: 100, shortcutBlur: 0, backgroundOpacity: 100, backgroundBlur: 0,
    tintTabBar: false,
    background: "#131316", surface: "#1f1f22", text: "#e4e2e5", accent: "#b9c5f0",
  };
  const PAGE_BLOCKS = ["heading", "search", "rows"];
  const GRID_COLUMN_STEP = 12.5;
  const GRID_ROW_STEP = 3.125;
  const GRID_VERSION = 2;
  const WALLPAPER_ANIMATIONS = { matrix: "cmatrix", aquarium: "Asciiquarium" };
  const TAB_ICONS = {
    firefox: "firefox-original.png", styled: "firefox-styled.svg", extension: "settings-icon.svg",
  };
  const LOCAL_ART = /^data:image\/(?:webp|png);base64,[a-z\d+/=]+$/i;
  const EMPTY_TAB_ICON = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='16' height='16'/%3E";
  const gridObservers = new WeakMap();
  const DEFAULT_POSITIONS = {
    heading: { x: 50, y: 16 },
    search: { x: 50, y: 40 },
    rows: { x: 50, y: 67 },
  };
  const DEFAULT_PAGE = {
    title: I18n.text("Быстрый доступ"), subtitle: I18n.text("Ваши сайты в одном месте"), titleIcon: "none",
    showBrand: true, brandCorner: "top-left", showTitle: true, showSubtitle: true,
    brandInsetX: 0, brandInsetY: 0,
    textAlign: "start", rowsAlign: "start", placement: "top", rowsFirst: false,
    showSearch: false, searchIcon: "styled", searchWidth: 540, searchArt: null, searchPosition: "after-heading",
    searchOutline: "theme", searchOutlineColor: "#b9c5f0", searchOutlineWidth: 2,
    searchHistory: true, searchSuggestions: "off",
    showTabTitle: true, tabTitle: I18n.text("Новая вкладка"), tabIcon: "none", tabArt: null,
    layoutMode: "flow", positions: DEFAULT_POSITIONS, gridVersion: GRID_VERSION,
  };
  const STYLE_PROPERTIES = {
    tileSize: "--tile-size", tileHeight: "--tile-height", iconSize: "--icon-size", gap: "--gap", inset: "--inset",
    iconAlign: "--tile-icon-align", labelAlign: "--tile-label-align", contentAlign: "--tile-content-align",
    background: "--bg", surface: "--surface", text: "--text", accent: "--accent",
    backgroundOpacity: "--background-opacity", backgroundBlur: "--background-blur",
    radius: "--tile-radius", borderWidth: "--tile-border-width",
    borderColor: "--tile-border", activeBorder: "--tile-active-border",
    moveMs: "--tile-move-ms", fadeMs: "--tile-fade-ms",
    moveCurve: "--tile-move-curve", fadeCurve: "--tile-fade-curve",
  };
  let preview;

  function newDashboard() {
    return {
      revision: 0,
      appearance: { ...DEFAULT_APPEARANCE },
      groups: [{
        id: "main", label: "Избранное",
        links: [
          { id: "mozilla", label: "Firefox", url: "https://support.mozilla.org/", icon: { kind: "globe" } },
          { id: "mdn", label: "MDN", url: "https://developer.mozilla.org/", icon: { kind: "book" } },
          { id: "github", label: "GitHub", url: "https://github.com/", icon: { kind: "github" } },
        ],
      }],
    };
  }

  function appearanceFor(state, syncEnabled, feed) {
    return { ...DEFAULT_APPEARANCE, ...state.appearance, ...(syncEnabled ? feed?.theme : null) };
  }

  function groupLabel(group) {
    return group.id === "main" && group.label === "Избранное" ? I18n.text(group.label) : group.label;
  }

  function pageFor(state) {
    const page = { ...DEFAULT_PAGE, ...state?.page };
    if (typeof page.searchIcon === "boolean") page.searchIcon = page.searchIcon ? "styled" : "none";
    if (page.layoutMode === "grid" && page.showSearch && state?.page?.gridVersion !== GRID_VERSION) {
      const search = pagePosition(page, "search");
      const rows = pagePosition(page, "rows");
      if (search.x === rows.x && rows.y - search.y === GRID_COLUMN_STEP) {
        page.positions = { ...page.positions, rows: { ...rows, y: search.y + GRID_ROW_STEP } };
      }
    }
    page.gridVersion = GRID_VERSION;
    return page;
  }

  function applyBrandPosition(element, preferences) {
    element.dataset.brandCorner = preferences.brandCorner;
    for (const [value, property] of [[preferences.brandInsetX, "--brand-inset-x"], [preferences.brandInsetY, "--brand-inset-y"]]) {
      const inset = Number.isFinite(value) ? Math.min(80, Math.max(0, value)) : 0;
      element.style.setProperty(property, `${inset}px`);
    }
  }

  function applySearchOutline(element, preferences) {
    const custom = preferences.searchOutline === "custom";
    const requestedWidth = preferences.searchOutlineWidth;
    const width = Number.isFinite(requestedWidth) ? Math.min(4, Math.max(1, requestedWidth)) :
      DEFAULT_PAGE.searchOutlineWidth;
    const requestedColor = preferences.searchOutlineColor;
    const color = /^#[\da-f]{6}$/i.test(requestedColor) ? requestedColor : DEFAULT_PAGE.searchOutlineColor;
    const borderWidth = preferences.searchOutline === "off" ? "0px" : "";
    element.style.setProperty("--search-outline-width", custom ? `${width}px` : borderWidth);
    element.style.setProperty("--search-outline-color", custom ? color : "");
  }

  function positionValue(value, fallback, step) {
    const bounded = Number.isFinite(value) ? Math.min(100, Math.max(0, value)) : fallback;
    return step ? Math.round(bounded / step) * step : Math.round(bounded * 10) / 10;
  }

  function pagePosition(preferences, block) {
    const saved = preferences.positions?.[block];
    const initial = DEFAULT_POSITIONS[block];
    const grid = preferences.layoutMode === "grid";
    return {
      x: positionValue(saved?.x, initial.x, grid ? GRID_COLUMN_STEP : 0),
      y: positionValue(saved?.y, initial.y, grid ? GRID_ROW_STEP : 0),
    };
  }

  function placeComponent(element, preferences) {
    const position = pagePosition(preferences, element.dataset.component);
    element.style.setProperty("--component-x", `${position.x}%`);
    element.style.setProperty("--component-y", `${position.y}%`);
    if (preferences.layoutMode === "grid" && element.dataset.component !== "heading") {
      const search = pagePosition(preferences, "search");
      const rows = pagePosition(preferences, "rows");
      const distance = rows.y - search.y;
      element.parentElement.toggleAttribute("data-compact-stack",
        preferences.showSearch && search.x === rows.x && distance > 0 && distance <= 2 * GRID_ROW_STEP);
      element.parentElement.style.setProperty("--grid-search-y", `${search.y}%`);
    }
  }

  function gridBounds(surface) {
    return {
      width: surface.clientWidth,
      height: surface.clientHeight - (parseFloat(getComputedStyle(surface).paddingBlockStart) || 0),
    };
  }

  function gridLimit(block, { width, height }) {
    return {
      x: width > 0 ? Math.max(0, Math.floor((width - block.offsetWidth) / width * 100 / GRID_COLUMN_STEP) * GRID_COLUMN_STEP) : 0,
      y: height > 0 ? Math.max(0, Math.floor((height - block.offsetHeight) / height * 100 / GRID_ROW_STEP) * GRID_ROW_STEP) : 0,
    };
  }

  function setLayoutMode(surface, mode) {
    if (surface.dataset.positioned === mode) return;
    gridObservers.get(surface)?.disconnect();
    gridObservers.delete(surface);
    if (mode === "flow") delete surface.dataset.positioned;
    else surface.dataset.positioned = mode;
    if (mode !== "grid") {
      surface.removeAttribute("data-compact-stack");
      return;
    }
    const blocks = surface.querySelectorAll("[data-component]");
    const search = surface.querySelector('[data-component="search"]');
    const gap = surface.id === "model-workspace" ? 1 : 8;
    const observer = new ResizeObserver(() => {
      const bounds = gridBounds(surface);
      for (const block of blocks) {
        const limit = gridLimit(block, bounds);
        block.style.setProperty("--component-max-x", `${limit.x}%`);
        block.style.setProperty("--component-max-y", `${limit.y}%`);
        if (block.dataset.component === "rows") surface.style.setProperty("--grid-rows-limit", `${limit.y}%`);
      }
      // On short viewports, reserve enough whole grid rows for the search bar.
      const rowHeight = bounds.height * GRID_ROW_STEP / 100;
      const clearance = rowHeight > 0 ? Math.ceil((search.offsetHeight + gap) / rowHeight) * GRID_ROW_STEP : 0;
      surface.style.setProperty("--grid-search-clearance", `${clearance}%`);
    });
    observer.observe(surface);
    for (const block of blocks) observer.observe(block);
    gridObservers.set(surface, observer);
  }

  function iconSource(variant, art) {
    if (Object.hasOwn(TAB_ICONS, variant)) return TAB_ICONS[variant];
    return variant === "custom" && LOCAL_ART.test(art) ? art : null;
  }

  function applyTab(preferences) {
    const icon = document.getElementById("tab-icon");
    if (!icon) return;
    // Firefox replaces an empty title with "New Tab". Keep the name after
    // a run of blank cells that fills the tab strip's clipped label.
    const title = preferences.showTabTitle ? preferences.tabTitle : "\u2800".repeat(96) + preferences.tabTitle;
    if (document.title !== title) document.title = title;
    const previous = icon.getAttribute("href");
    // Firefox retains the current tab's favicon when the link is removed.
    const source = iconSource(preferences.tabIcon, preferences.tabArt) ?? (previous && EMPTY_TAB_ICON);
    if (source && previous !== source) icon.setAttribute("href", source);
  }

  function pageOrder(preferences) {
    if (preferences.layoutMode !== "flow") {
      return PAGE_BLOCKS.toSorted((first, second) => {
        const a = pagePosition(preferences, first);
        const b = pagePosition(preferences, second);
        return a.y - b.y || a.x - b.x;
      });
    }
    const order = preferences.rowsFirst ? ["rows", "heading"] : ["heading", "rows"];
    if (preferences.searchPosition === "top") return ["search", ...order];
    const after = preferences.searchPosition === "after-rows" ? "rows" : "heading";
    order.splice(order.indexOf(after) + 1, 0, "search");
    return order;
  }

  function rowCount(value) {
    return Number.isInteger(value) ? Math.max(1, Math.min(value, MAX_ROWS)) : 1;
  }

  function rowFor(link, count) {
    return Math.min(rowCount(link.row), rowCount(count));
  }

  function linksByRow(links, count) {
    const rows = Array.from({ length: rowCount(count) }, () => []);
    for (const link of links) rows[rowFor(link, count) - 1].push(link);
    return rows;
  }

  function luminance(color) {
    const rgb = [1, 3, 5].map(offset => {
      const channel = parseInt(color.slice(offset, offset + 2), 16) / 255;
      return channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4;
    });
    return .2126 * rgb[0] + .7152 * rgb[1] + .0722 * rgb[2];
  }

  function applyAppearance(appearance, previous = DEFAULT_APPEARANCE) {
    const root = document.documentElement;
    for (const [key, property] of Object.entries(STYLE_PROPERTIES)) {
      const value = appearance[key];
      if (value === previous[key]) continue;
      if (value === undefined) {
        root.style.removeProperty(property);
      } else {
        const unit = key.endsWith("Ms") ? "ms" : key.endsWith("Opacity") ? "%" : "px";
        root.style.setProperty(property, typeof value === "number" ? `${value}${unit}` : value);
      }
    }
    if (appearance.background !== previous.background) {
      const rgb = parseInt(appearance.background.slice(1, 7), 16);
      const light = .299 * (rgb >> 16) + .587 * (rgb >> 8 & 255) + .114 * (rgb & 255) > 155;
      root.style.colorScheme = light ? "light" : "dark";
    }
    if (appearance.accent !== previous.accent) {
      root.style.setProperty("--on-accent", luminance(appearance.accent) > .18 ? "#131316" : "#fff");
    }
    if (appearance.moveMs !== previous.moveMs) {
      root.classList.toggle("no-theme-motion", appearance.moveMs === 0);
    }
    root.toggleAttribute("data-translucent-background", appearance.backgroundOpacity < 100);
    root.toggleAttribute("data-blurred-background", appearance.backgroundBlur > 0);
  }

  function applyPoster(wallpaper) {
    const root = document.documentElement;
    const poster = wallpaper?.poster;
    root.classList.toggle("has-wallpaper", Boolean(wallpaper) && !Object.hasOwn(WALLPAPER_ANIMATIONS, wallpaper.kind));
    if (LOCAL_ART.test(poster)) {
      root.style.setProperty("--wallpaper-poster", `url("${poster}")`);
    } else {
      root.style.removeProperty("--wallpaper-poster");
    }
  }

  // Only the background page writes the preview. storage.local remains authoritative.
  function write(data) {
    const state = data[STORAGE_KEY] ?? newDashboard();
    const appearance = appearanceFor(state, data[SYNC_KEY] === true, data[FEED_KEY]);
    const wallpaper = state.wallpaper ?? null;
    const frame = { language: I18n.language, appearance, wallpaper, page: pageFor(state) };
    let serialized = JSON.stringify({ ...frame, revision: state.revision, groups: state.groups });
    // For large boards, keep the background color but reveal all shortcuts together.
    if (serialized.length > CACHE_LIMIT) serialized = JSON.stringify(frame);
    try {
      if (localStorage.getItem(CACHE_KEY) !== serialized) localStorage.setItem(CACHE_KEY, serialized);
    } catch {
      // The page can still render directly from storage.local.
    }
  }

  function restore(showWallpaper) {
    try {
      const saved = localStorage.getItem(CACHE_KEY);
      if (!saved || saved.length > CACHE_LIMIT) return;
      const snapshot = JSON.parse(saved);
      if (snapshot?.language !== I18n.language || typeof snapshot.appearance?.background !== "string") return;
      applyAppearance(snapshot.appearance);
      if (showWallpaper) {
        applyPoster(snapshot.wallpaper);
        applyTab(pageFor(snapshot));
      }
      preview = snapshot;
    } catch {
      // No cached frame is required to use the page.
    }
  }

  return {
    DEFAULT_APPEARANCE, DEFAULT_PAGE, PAGE_BLOCKS, GRID_COLUMN_STEP, GRID_ROW_STEP,
    MAX_ROWS, STORAGE_KEY, SYNC_KEY, FEED_KEY, KEYS, WALLPAPER_ANIMATIONS,
    newDashboard, appearanceFor, groupLabel, pageFor, pageOrder, pagePosition, placeComponent, gridBounds, gridLimit, setLayoutMode,
    applyAppearance, applyPoster, applyBrandPosition, applySearchOutline, applyTab, iconSource, LOCAL_ART,
    rowCount, rowFor, linksByRow, luminance, write, restore,
    get preview() { return preview; },
  };
})();

if (document.currentScript?.hasAttribute("data-first-frame")) {
  const settingsMode = location.pathname.endsWith("/manage.html");
  document.documentElement.lang = I18n.language;
  document.title = I18n.text(document.title);
  document.documentElement.classList.toggle("settings-mode", settingsMode);
  FirstFrame.restore(!settingsMode);
}
