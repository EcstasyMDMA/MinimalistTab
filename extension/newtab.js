"use strict";

const { DEFAULT_APPEARANCE, STORAGE_KEY, SYNC_KEY, FEED_KEY, LOCAL_ART: IMAGE, newDashboard, preview } = FirstFrame;
const byId = id => document.getElementById(id);
const page = byId("page");
const workspace = page?.querySelector(".workspace");
const heading = workspace?.querySelector(".page-heading");
const headingIcon = byId("heading-icon");
const searchForm = workspace?.querySelector(".search");
const searchIcon = byId("search-icon");
const dashboard = byId("dashboard");
const groupTemplate = byId("group-template");
const tileTemplate = byId("tile-template");
const status = byId("status");
const settingsMode = document.documentElement.classList.contains("settings-mode");

let state;
let syncEnabled = false;
let feed;
let renderedAppearance = preview?.appearance ?? DEFAULT_APPEARANCE;
let renderedRevision;
let renderedPage;
let renderedOrder = "heading,search,rows";
let wallpaperId;
let wallpaperView;
let settings;
let searchMenu;
let searchMenuReady;
let searching = false;
const syncKeysChanged = new Set();
const OUTLINE_UPDATE_KEYS = new Set([
  "revision", "shortcutLabelOutline", "shortcutLabelOutlineColor", "shortcutLabelOutlineWidth",
]);

async function save(change) {
  return navigator.locks.request(STORAGE_KEY, async () => {
    const stored = await browser.storage.local.get(STORAGE_KEY);
    const next = stored[STORAGE_KEY] ?? newDashboard();
    await change(next);
    next.revision += 1;
    try {
      await browser.storage.local.set({ [STORAGE_KEY]: next });
    } catch (error) {
      console.error(error);
      throw new Error(I18n.text("Не удалось сохранить данные. Возможно, заполнено хранилище расширения."));
    }
    try {
      update(next);
    } catch (error) {
      // A rendering error must not roll back media already referenced by storage.local.
      console.error("Данные сохранены, но не удалось обновить вкладку:", error);
    }
  });
}

function sameExceptLabelOutline(before, after) {
  if (before === after) return true;
  if (!before || !after || typeof before !== "object" || typeof after !== "object") return false;
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (OUTLINE_UPDATE_KEYS.has(key)) continue;
    // A shortcut can have no design object until its first override is set.
    const fallback = key === "design" ? {} : undefined;
    if (!sameExceptLabelOutline(before[key] ?? fallback, after[key] ?? fallback)) return false;
  }
  return true;
}

function update(next) {
  if (state && next.revision <= state.revision) return;
  const previous = state;
  state = next;
  renderAppearance();
  if (!settingsMode) {
    showWallpaper(next.wallpaper);
    renderPage(FirstFrame.pageFor(next));
    if (renderedRevision !== next.revision) {
      if (previous && sameExceptLabelOutline(previous, next)) {
        const links = new Map(next.groups.flatMap(group => group.links.map(link => [link.id, link])));
        for (const tile of dashboard.querySelectorAll(".tile")) {
          paintShortcutLabelOutline(tile.firstElementChild, links.get(tile.dataset.id)?.design);
        }
      } else {
        renderGroups(next.groups, next.appearance.rows);
      }
      renderedRevision = next.revision;
    }
  }
  settings?.refresh();
  if (!previous) {
    if (settingsMode) {
      openSettings();
    } else {
      dashboard.setAttribute("aria-busy", "false");
      page.classList.remove("awaiting-frame");
      performance.mark("shortcuts-ready");
    }
  }
}

function renderPage(preferences) {
  const signature = JSON.stringify(preferences);
  if (renderedPage === signature) return;
  renderedPage = signature;
  FirstFrame.applyTab(preferences);
  page.toggleAttribute("data-brand", preferences.showBrand);
  FirstFrame.applyBrandPosition(page, preferences);
  page.dataset.placement = preferences.placement;
  page.dataset.textAlign = preferences.textAlign;
  page.dataset.rowsAlign = preferences.rowsAlign;
  const title = byId("title");
  const headingTitle = title.parentElement;
  const subtitle = heading.querySelector(".lead");
  headingTitle.hidden = !preferences.showTitle || !preferences.title;
  title.textContent = preferences.title;
  subtitle.hidden = !preferences.showSubtitle || !preferences.subtitle;
  subtitle.textContent = preferences.subtitle;
  heading.hidden = headingTitle.hidden && subtitle.hidden;
  headingIcon.hidden = headingTitle.hidden || !Object.hasOwn(ICON_PATHS, preferences.titleIcon);
  if (!headingIcon.hidden) paintIcon(headingIcon, { kind: preferences.titleIcon }, "");
  searchForm.hidden = !preferences.showSearch;
  if (!searchForm.hidden) {
    searchForm.style.setProperty("--search-width", `${clamp(preferences.searchWidth, 180, 840, 540)}px`);
    FirstFrame.applySearchOutline(searchForm, preferences);
    byId("search-label").hidden = paintPageIcon(searchIcon, preferences.searchIcon, preferences.searchArt);
    searchMenuReady ??= import("./search-menu.js").then(module => {
      searchMenu = module.createSearchMenu(searchForm);
    }).catch(error => console.error("Не удалось открыть подсказки поиска:", error));
  }
  searchMenuReady?.then(() => searchMenu?.configure(preferences));
  const blocks = { heading, search: searchForm, rows: dashboard };
  const positioned = preferences.layoutMode !== "flow";
  FirstFrame.setLayoutMode(workspace, preferences.layoutMode);
  if (positioned) {
    for (const block of Object.values(blocks)) FirstFrame.placeComponent(block, preferences);
  }
  const order = FirstFrame.pageOrder(preferences);
  const position = order.join(",");
  if (renderedOrder !== position) {
    const active = document.activeElement;
    for (const key of order) workspace.insertBefore(blocks[key], status);
    if (workspace.contains(active) && !active.closest("[hidden]")) active.focus({ preventScroll: true });
    renderedOrder = position;
  }
}

function renderAppearance() {
  if (!state) return;
  const appearance = FirstFrame.appearanceFor(state, syncEnabled, feed);
  FirstFrame.applyAppearance(appearance, renderedAppearance);
  if (appearance.accent !== renderedAppearance.accent) {
    wallpaperView?.then(view => view.setAccent(appearance.accent), () => {});
  }
  renderedAppearance = appearance;
}

function showWallpaper(wallpaper, restored = false) {
  if (wallpaperId === wallpaper?.id) return;
  wallpaperId = wallpaper?.id;
  if (!restored) FirstFrame.applyPoster(wallpaper);
  wallpaperView ??= import("./wallpaper.js").then(module => module.createWallpaperView(byId("backdrop")));
  wallpaperView.then(view => {
    if (wallpaperId === wallpaper?.id) {
      view.setAccent(renderedAppearance.accent);
      return view.show(wallpaper);
    }
  }).catch(error => {
    console.error("Не удалось открыть сохранённый фон:", error);
  });
}

const COLOR = /^#[\da-f]{6}$/i;
const EFFECTS = new Set(["theme", "none", "lift", "book", "zoom", "glow", "tilt", "shimmer"]);
const ICON_LOOKS = new Set(["flat", "cutout", "raised"]);
const HORIZONTAL = new Set(["start", "center", "end"]);
const VERTICAL = new Set(["start", "center", "end", "space-between"]);
const BOOK_EDGES = {
  left: { hinge: "right center", axis: "Y", sign: 1, scale: "X" },
  right: { hinge: "left center", axis: "Y", sign: -1, scale: "X" },
  top: { hinge: "center bottom", axis: "X", sign: -1, scale: "Y" },
  bottom: { hinge: "center top", axis: "X", sign: 1, scale: "Y" },
};
const SVG_NS = "http://www.w3.org/2000/svg";
const cutoutMasks = new Map();
const waveImages = new Map();
const waitingWaves = new WeakMap();
let waveMotion;
let waveMotionReady;
let apertureObserver;

function glyphOf(icon, label) {
  return icon.kind === "glyph" ? icon.glyph : Array.from(label)[0]?.toLocaleUpperCase("ru") || "•";
}

function paintIcon(container, icon, label, lazy = false, design) {
  const color = COLOR.test(design?.iconColor) ? design.iconColor : "";
  container.style.color = color;
  if ((icon.kind === "image" || icon.kind === "site") && icon.data) {
    if ((icon.kind === "site" || (design?.tintIcon && color)) && IMAGE.test(icon.data)) {
      if (icon.kind === "site" && !color) container.style.color = "var(--accent)";
      const mask = document.createElement("span");
      mask.className = "icon-art icon-mask";
      mask.style.setProperty("--icon-mask", `url("${icon.data}")`);
      container.replaceChildren(mask);
      return;
    }
    const image = document.createElement("img");
    image.className = "icon-art";
    image.alt = "";
    image.decoding = "async";
    if (lazy) image.loading = "lazy";
    image.src = icon.data;
    container.replaceChildren(image);
    return;
  }
  if (Object.hasOwn(ICON_PATHS, icon.kind)) {
    const artwork = document.createElementNS(SVG_NS, "svg");
    artwork.classList.add("icon-art");
    artwork.setAttribute("viewBox", "0 0 24 24");
    artwork.setAttribute("aria-hidden", "true");
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", ICON_PATHS[icon.kind]);
    artwork.append(path);
    container.replaceChildren(artwork);
    return;
  }
  const glyph = document.createElement("span");
  glyph.className = "icon-art icon-glyph";
  glyph.textContent = glyphOf(icon, label);
  container.replaceChildren(glyph);
}

function paintPageIcon(container, variant, art) {
  const asset = FirstFrame.iconSource(variant, art);
  if (variant === "styled") {
    const mask = document.createElement("span");
    mask.className = "icon-art icon-mask";
    mask.style.setProperty("--icon-mask", `url("${asset}")`);
    container.replaceChildren(mask);
  } else if (asset) {
    paintIcon(container, { kind: "image", data: asset }, "");
  } else {
    container.replaceChildren();
    container.hidden = true;
    return false;
  }
  container.hidden = false;
  return true;
}

function inkMask(icon, glyph) {
  if ((icon.kind === "image" || icon.kind === "site") && IMAGE.test(icon.data)) return `url("${icon.data}")`;
  if (!Object.hasOwn(ICON_PATHS, icon.kind)) {
    if (!glyph) return null;
    const text = glyph.toWellFormed().replaceAll("&", "&amp;").replaceAll("<", "&lt;");
    const svg = `<svg xmlns="${SVG_NS}" viewBox="0 0 24 24"><text x="12" y="12" text-anchor="middle" ` +
      `dominant-baseline="central" font-size="18" font-family="monospace">${text}</text></svg>`;
    return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
  }
  if (!cutoutMasks.has(icon.kind)) {
    const svg = `<svg xmlns="${SVG_NS}" viewBox="0 0 24 24"><path d="${ICON_PATHS[icon.kind]}"/></svg>`;
    cutoutMasks.set(icon.kind, `url("data:image/svg+xml,${encodeURIComponent(svg)}")`);
  }
  return cutoutMasks.get(icon.kind);
}

function paintIconLook(container, icon, label, design, appearance) {
  const plate = design?.iconPlate ?? appearance.iconPlate ?? true;
  const look = design?.iconEffect ?? appearance.iconEffect;
  container.dataset.plate = plate ? "on" : "off";
  container.dataset.look = ICON_LOOKS.has(look) ? look : "flat";
  const cutout = look === "cutout";
  const mask = cutout || look === "raised" ? inkMask(icon, cutout ? glyphOf(icon, label) : null) : null;
  container.toggleAttribute("data-ink-mask", Boolean(mask));
  if (mask) container.style.setProperty("--ink-shape", mask);
  else container.style.removeProperty("--ink-shape");
  if (mask && cutout) {
    const bevel = document.createElement("span");
    bevel.className = "cutout-bevel";
    container.append(bevel);
  }
  return cutout ? mask : null;
}

function watchAperture(face, icon, mask) {
  if (face.hasAttribute("data-aperture")) {
    apertureObserver.unobserve(face);
    apertureObserver.unobserve(icon);
    face.removeAttribute("data-aperture");
  }
  if (!mask) return;
  apertureObserver ??= new ResizeObserver(entries => {
    const faces = new Set(entries.map(({ target }) => target.closest("[data-aperture]")));
    for (const face of faces) {
      if (!face) continue;
      const icon = face.querySelector(".icon");
      const size = parseFloat(getComputedStyle(icon).fontSize);
      face.style.setProperty("--aperture-size", `${size}px`);
      face.style.setProperty("--aperture-x", `${icon.offsetLeft + (icon.offsetWidth - size) / 2}px`);
      face.style.setProperty("--aperture-y", `${icon.offsetTop + (icon.offsetHeight - size) / 2}px`);
    }
  });
  face.style.setProperty("--aperture-shape", mask);
  face.setAttribute("data-aperture", "");
  apertureObserver.observe(face);
  apertureObserver.observe(icon);
}

function clamp(value, min, max, fallback) {
  return Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
}

function wavePattern(cover) {
  const density = clamp(cover.density, 20, 100, 65);
  const amplitude = clamp(cover.amplitude, 10, 100, 58) / 100;
  const style = ["lines", "filled"].includes(cover.style) ? cover.style : "dots";
  const strokeScale = clamp(style === "dots" ? cover.dotSize : cover.lineWidth, 25, 250, 100) / 100;
  const secondaryBend = .42 * (clamp(cover.bend, 0, 100, 50) / 50);
  const heightScale = 1.42 / (1 + secondaryBend);
  const seed = cover.seed >>> 0;
  const key = `${seed}/${cover.waveColor}/${density}/${amplitude}/${style}/${strokeScale}/${secondaryBend}`;
  let state = seed;
  const random = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
  const phase = random() * Math.PI * 2;
  const frequency = 6 + random() * 5;
  const slant = (random() - .5) * .62;
  const width = 280;
  const height = 200;
  const columns = Math.round(22 + density * .32);
  const rows = Math.round({ dots: 17 + density * .20, lines: 5 + density * .15, filled: 4 + density * .08 }[style]);
  return { key, color: cover.waveColor, style, strokeScale, amplitude, secondaryBend, heightScale,
    phase, frequency, slant, width, height, columns, rows };
}

function traceWaves(wave, seconds, bands) {
  const { style, strokeScale, amplitude, secondaryBend, heightScale, frequency, slant, width, height, columns, rows } = wave;
  const phase = wave.phase + seconds * .72;
  const filled = style === "filled";
  for (let row = 0; row <= rows; row += 1) {
    const v = row / rows;
    const highlight = Math.max(0, Math.sin(row * .91 + phase)) ** 3;
    const line = bands[Math.floor(1 + 4 * highlight)];
    const underside = filled ? [] : null;
    for (let column = 0; column <= columns; column += 1) {
      const u = column / columns;
      const crest = u * frequency + v * 5.8 + phase;
      const detail = Math.sin(u * (frequency * 1.7) - v * 9.7 + phase * 1.6);
      const front = (Math.sin(crest) + secondaryBend * detail) * heightScale;
      const x = Math.round(width * (u * 1.16 - .08 + slant * (v - .5)));
      const y = Math.round(height * (v * 1.16 - .08 + front * .2 * amplitude * Math.sin(Math.PI * v)));
      if (style !== "dots") {
        if (column === 0) line.moveTo(x, y);
        else line.lineTo(x, y);
        if (filled) {
          const thickness = height / rows * .65 * strokeScale * (.8 + .2 * Math.sin(u * 7 + v * 4 + phase));
          underside.push([x, Math.round(y + thickness)]);
        }
        continue;
      }
      if (x < 0 || x > width || y < 0 || y > height) continue;
      const gleam = Math.max(0, Math.sin(crest + .32)) ** 5;
      const ribbon = Math.max(0, Math.sin(v * 14 + Math.sin(u * 4 + phase) * 1.8 + phase)) ** 6;
      const light = Math.round(Math.min(5, .45 + v * .6 + 4 * Math.max(gleam, ribbon)));
      bands[light].dot(x, y);
    }
    if (filled) {
      for (let index = underside.length - 1; index >= 0; index -= 1) {
        const [x, y] = underside[index];
        line.lineTo(x, y);
      }
      line.closePath();
    }
  }
}

function bandOpacity(wave, level) {
  return wave.style === "filled" ? .12 + level * .10 : .12 + level * .17;
}

function waveImage(wave) {
  if (waveImages.has(wave.key)) return waveImages.get(wave.key);
  const bands = Array.from({ length: 6 }, () => {
    const points = [];
    return {
      points,
      moveTo(x, y) { points.push(`M${x} ${y}`); },
      lineTo(x, y) { points.push(`L${x} ${y}`); },
      dot(x, y) { points.push(`M${x} ${y}h.1`); },
      closePath() { points.push("Z"); },
    };
  });
  traceWaves(wave, 0, bands);
  const paths = bands.map(({ points }, level) =>
    `<path d="${points.join("")}" stroke-width="${(.85 + level * .4) * wave.strokeScale}" opacity="${bandOpacity(wave, level)}"/>`);
  const paint = wave.style === "filled" ? `fill="${wave.color}"` : `fill="none" stroke="${wave.color}" stroke-linecap="round"`;
  const svg = `<svg xmlns="${SVG_NS}" viewBox="0 0 ${wave.width} ${wave.height}" ${paint}><defs><filter id="glow">` +
    `<feGaussianBlur stdDeviation="3"/></filter></defs><g filter="url(#glow)" opacity=".7">${paths.slice(-3).join("")}</g>` +
    `${paths.join("")}</svg>`;
  const image = `data:image/svg+xml;base64,${btoa(svg)}`;
  if (waveImages.size >= 32) waveImages.delete(waveImages.keys().next().value);
  waveImages.set(wave.key, image);
  return image;
}

function drawMovingWave(ctx, wave, seconds) {
  const bands = Array.from({ length: 6 }, () => {
    const path = new Path2D();
    return {
      path,
      moveTo(x, y) { path.moveTo(x, y); },
      lineTo(x, y) { path.lineTo(x, y); },
      dot(x, y) { path.moveTo(x, y); path.lineTo(x + .1, y); },
      closePath() { path.closePath(); },
    };
  });
  traceWaves(wave, seconds, bands);
  ctx.clearRect(0, 0, wave.width, wave.height);
  ctx.fillStyle = ctx.strokeStyle = ctx.shadowColor = wave.color;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  for (const [level, { path }] of bands.entries()) {
    ctx.globalAlpha = bandOpacity(wave, level);
    ctx.shadowBlur = level >= 3 ? 4 : 0;
    if (wave.style === "filled") ctx.fill(path);
    else {
      ctx.lineWidth = (.85 + level * .4) * wave.strokeScale;
      ctx.stroke(path);
    }
  }
}

function updateWaveMotion(face, wave) {
  if (waveMotion) {
    waitingWaves.delete(face);
    waveMotion.set(face, wave);
    return;
  }
  if (!wave) {
    waitingWaves.delete(face);
    return;
  }
  waitingWaves.set(face, wave);
  waveMotionReady ??= import("./wave-motion.js").then(module => {
    waveMotion = module.createWaveMotion(drawMovingWave);
    return waveMotion;
  }).catch(error => {
    console.error("Не удалось запустить движение волн:", error);
  });
  waveMotionReady.then(motion => {
    if (waitingWaves.get(face) !== wave) return;
    waitingWaves.delete(face);
    if (face.isConnected) motion?.set(face, wave);
  });
}

function liftHeight(design) {
  return clamp(design.liftHeight, 1, 24, .08 * clamp(design.intensity, 10, 100, 55));
}

function paintShortcutLabelOutline(face, design, appearance = renderedAppearance) {
  if ((design?.shortcutLabelOutline ?? appearance.shortcutLabelOutline) !== true) {
    face.style.removeProperty("--shortcut-label-outline-width");
    face.style.removeProperty("--shortcut-label-outline-color");
    return;
  }
  const width = clamp(design?.shortcutLabelOutlineWidth ?? appearance.shortcutLabelOutlineWidth,
    .5, 4, DEFAULT_APPEARANCE.shortcutLabelOutlineWidth);
  const requestedColor = design?.shortcutLabelOutlineColor ?? appearance.shortcutLabelOutlineColor;
  const color = COLOR.test(requestedColor) ? requestedColor : DEFAULT_APPEARANCE.shortcutLabelOutlineColor;
  face.style.setProperty("--shortcut-label-outline-width", `${width}px`);
  face.style.setProperty("--shortcut-label-outline-color", color);
}

function paintShortcut(face, link, lazy = false, appearance = renderedAppearance) {
  const design = link.design;
  face.removeAttribute("style");
  face.toggleAttribute("data-no-outline", appearance.shortcutOutline === false);
  face.toggleAttribute("data-no-highlight", appearance.shortcutHighlight === false);
  const outlineWidth = clamp(appearance.shortcutOutlineWidth, 0, 8, 0);
  if (outlineWidth > 0) face.style.setProperty("--shortcut-outline-width", `${outlineWidth}px`);
  paintShortcutLabelOutline(face, design, appearance);
  const opacity = clamp(design?.shortcutOpacity ?? appearance.shortcutOpacity, 0, 100, 100);
  const blur = clamp(design?.shortcutBlur ?? appearance.shortcutBlur, 0, 32, 0);
  face.toggleAttribute("data-material", opacity < 100 || blur > 0);
  face.toggleAttribute("data-translucent-tile", opacity < 100);
  face.toggleAttribute("data-blurred-tile", blur > 0);
  if (opacity < 100) face.style.setProperty("--shortcut-opacity", `${opacity}%`);
  if (blur > 0) face.style.setProperty("--shortcut-blur", `${blur}px`);
  const label = face.querySelector(".label");
  label.textContent = link.label;
  const icon = face.querySelector(".icon");
  paintIcon(icon, link.icon, link.label, lazy, design);
  const bookBacking = design?.effect === "book" && COLOR.test(design.bookBacking);
  const aperture = paintIconLook(icon, link.icon, link.label, design, appearance);
  watchAperture(face, icon, aperture);
  face.toggleAttribute("data-book-aperture", Boolean(bookBacking && aperture));
  if (!design && lazy) return;

  face.dataset.hover = EFFECTS.has(design?.effect) ? design.effect : "theme";
  face.toggleAttribute("data-hide-label", Boolean(design?.hideLabel));
  const props = face.style;
  const tile = face.parentElement;
  tile.style.removeProperty("--book-backing");
  tile.style.removeProperty("--book-duration");
  if (Number.isFinite(design?.iconSize)) {
    props.setProperty("--icon-size", `${clamp(design.iconSize, 14, 72, 29)}px`);
  }
  if (Number.isFinite(design?.tileHeight)) {
    props.setProperty("--tile-height", `${clamp(design.tileHeight, 80, 240, 98)}px`);
  }
  if (HORIZONTAL.has(design?.iconAlign)) props.setProperty("--card-icon-align", design.iconAlign);
  if (HORIZONTAL.has(design?.labelAlign)) props.setProperty("--card-label-align", design.labelAlign);
  if (VERTICAL.has(design?.contentAlign)) props.setProperty("--card-content-align", design.contentAlign);
  delete face.dataset.cover;
  const cover = design?.cover;
  const waves = cover?.kind === "waves" && COLOR.test(cover.waveColor);
  let movingWave;
  if ((cover?.kind === "color" || waves) && COLOR.test(cover.color)) {
    face.dataset.cover = cover.kind;
    props.setProperty("--shortcut-fill", cover.color);
    props.setProperty("--shortcut-text", FirstFrame.luminance(cover.color) > .18 ? "#131316" : "#fff");
    if (waves) {
      const pattern = wavePattern(cover);
      props.setProperty("--cover-image", `url("${waveImage(pattern)}")`);
      if (cover.motion === true) movingWave = pattern;
    }
  } else if (cover?.kind === "image" && IMAGE.test(cover.data)) {
    face.dataset.cover = "image";
    props.setProperty("--cover-image", `url("${cover.data}")`);
    props.setProperty("--cover-shade", clamp(cover.shade, 0, 85, 50) / 100);
    props.setProperty("--cover-position", `${clamp(cover.position, 0, 100, 50)}%`);
  }
  updateWaveMotion(face, movingWave);
  if (face.dataset.hover !== "theme" && face.dataset.hover !== "none") {
    const strength = clamp(design.intensity, 10, 100, 55) / 100;
    const duration = `${clamp(design.duration, 80, 650, 220)}ms`;
    props.setProperty("--tile-move-ms", duration);
    props.setProperty("--tile-fade-ms", duration);
    props.setProperty("--effect-lift", `${-liftHeight(design)}px`);
    props.setProperty("--effect-zoom", 1 + .075 * strength);
    props.setProperty("--effect-tilt", `${3.5 * strength}deg`);
    props.setProperty("--effect-glow", `${8 + 23 * strength}px`);
    props.setProperty("--effect-shine", .42 * strength);
    if (face.dataset.hover === "book") {
      const edge = Object.hasOwn(BOOK_EDGES, design.bookEdge) ? BOOK_EDGES[design.bookEdge] : BOOK_EDGES.right;
      const angle = clamp(design.bookAngle, 5, 55, 32);
      props.setProperty("--book-hinge", edge.hinge);
      props.setProperty("--book-turn", `rotate${edge.axis}(${angle * edge.sign}deg) scale${edge.scale}(.91)`);
      tile.style.setProperty("--book-duration", duration);
      if (bookBacking) tile.style.setProperty("--book-backing", design.bookBacking);
    }
  }
}

function renderGroups(groups, rowCount) {
  for (const face of dashboard.querySelectorAll("[data-aperture]")) {
    apertureObserver.unobserve(face);
    apertureObserver.unobserve(face.querySelector(".icon"));
  }
  waveMotion?.clear();
  const fragment = document.createDocumentFragment();
  const active = document.activeElement;
  const focusedId = dashboard.contains(active) ? active.closest(".tile")?.dataset.id : null;
  let widestRow = 0;
  for (const group of groups) {
    const section = groupTemplate.content.firstElementChild.cloneNode(true);
    section.dataset.id = group.id;
    const header = section.querySelector(".section-head");
    const label = FirstFrame.groupLabel(group);
    header.querySelector("h2").textContent = label;
    header.hidden = group.hideTitle === true;
    if (header.hidden) section.setAttribute("aria-label", label);
    const rows = FirstFrame.linksByRow(group.links, rowCount);
    while (rows.length && !rows.at(-1).length) rows.pop();
    const container = section.querySelector(".shortcut-rows");
    for (const [index, links] of rows.entries()) {
      widestRow = Math.max(widestRow, links.length);
      const grid = document.createElement("ul");
      grid.className = "grid";
      grid.dataset.row = index + 1;
        if (rows.length > 1) grid.setAttribute("aria-label", I18n.text("Ряд {row}", { row: index + 1 }));
      let headroom = 9;
      for (const link of links) {
        const tile = tileTemplate.content.firstElementChild.cloneNode(true);
        tile.dataset.id = link.id;
        const anchor = tile.querySelector("a");
        anchor.href = link.url;
        anchor.title = link.label;
        paintShortcut(anchor, link, true);
        if (link.design?.effect === "lift") headroom = Math.max(headroom, liftHeight(link.design) + 2);
        grid.append(tile);
      }
      if (headroom > 9) grid.style.setProperty("--row-headroom", `${headroom}px`);
      container.append(grid);
    }
    fragment.append(section);
  }
  dashboard.replaceChildren(fragment);
  if (workspace.hasAttribute("data-positioned")) {
    const { tileSize, gap } = renderedAppearance;
    const width = widestRow * tileSize + Math.max(0, widestRow - 1) * gap + 10;
    dashboard.style.setProperty("--rows-width", `${Math.max(160, width)}px`);
  }
  if (focusedId) {
    const replacement = dashboard.querySelector(`.tile[data-id="${CSS.escape(focusedId)}"] a`);
    (replacement ?? page).focus({ preventScroll: true });
  }
}

function loadSettings() {
  const stylesheet = document.createElement("link");
  stylesheet.rel = "stylesheet";
  stylesheet.href = "settings.css";
  const cssReady = new Promise((resolve, reject) => {
    stylesheet.onload = resolve;
    stylesheet.onerror = reject;
  });
  document.head.append(stylesheet);
  return Promise.all([import("./settings.js"), cssReady]).then(([module]) => {
    settings = module.createSettings({
      getState: () => ({ state, syncEnabled, feed }), save, paintIcon, paintShortcut, paintShortcutLabelOutline, paintPageIcon,
    });
    return settings;
  }).catch(error => {
    stylesheet.remove();
    throw error;
  });
}

async function openSettings() {
  try {
    (await loadSettings()).open();
    byId("settings-status").textContent = "";
  } catch (error) {
    console.error(error);
    byId("settings-status").textContent = I18n.text("Не удалось открыть настройки. Перезагрузите эту вкладку.");
  }
}

browser.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  if (SYNC_KEY in changes) {
    syncKeysChanged.add(SYNC_KEY);
    syncEnabled = changes[SYNC_KEY].newValue === true;
  }
  if (FEED_KEY in changes) {
    syncKeysChanged.add(FEED_KEY);
    feed = changes[FEED_KEY].newValue;
  }
  if (changes[STORAGE_KEY]?.newValue) update(changes[STORAGE_KEY].newValue);
  if (SYNC_KEY in changes || FEED_KEY in changes) {
    renderAppearance();
    settings?.sync();
  }
});

searchForm?.addEventListener("submit", async event => {
  event.preventDefault();
  const text = searchForm.elements.query.value.trim();
  if (!text || searching) return;
  if (!browser.search?.query) {
    status.textContent = I18n.text("Включите разрешение на поиск в «Настройки → Страница».");
    return;
  }
  searching = true;
  searchMenu?.close();
  try {
    const tab = await browser.tabs.getCurrent();
    if (tab?.id !== undefined) {
      if (!tab.incognito) {
        await searchMenuReady;
        await searchMenu?.remember(text);
      }
      await browser.search.query({ text, tabId: tab.id });
    }
  } catch (error) {
    console.error(error);
    status.textContent = I18n.text("Firefox не смог выполнить поиск.");
  } finally {
    searching = false;
  }
});

if (!settingsMode) {
  I18n.translate(document.body);
  I18n.translate(groupTemplate.content);
  if (preview?.wallpaper) showWallpaper(preview.wallpaper, true);
  renderPage(FirstFrame.pageFor(preview));
}
if (!settingsMode && Array.isArray(preview?.groups) && Number.isInteger(preview.revision)) {
  try {
    renderGroups(preview.groups, preview.appearance.rows);
    renderedRevision = preview.revision;
    page.classList.remove("awaiting-frame");
    performance.mark("first-frame-cached");
  } catch (error) {
    console.warn("Не удалось открыть кэш первого кадра:", error);
  }
}

browser.storage.local.get(FirstFrame.KEYS).then(result => {
  if (!syncKeysChanged.has(SYNC_KEY)) syncEnabled = result[SYNC_KEY] === true;
  if (!syncKeysChanged.has(FEED_KEY)) feed = result[FEED_KEY];
  if (state) renderAppearance();
  update(result[STORAGE_KEY] ?? newDashboard());
}, error => {
  console.error(error);
  dashboard?.setAttribute("aria-busy", "false");
  page?.classList.remove("awaiting-frame");
  (settingsMode ? byId("settings-status") : status).textContent =
    I18n.text("Не удалось прочитать настройки. Перезагрузите вкладку.");
});
