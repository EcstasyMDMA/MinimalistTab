"use strict";

const NATIVE_HOST = "quiet_newtab_hyprland";
const NATIVE_PERMISSION = { permissions: ["nativeMessaging"] };
const { SYNC_KEY, FEED_KEY } = FirstFrame;
const COLOR_KEYS = ["background", "surface", "text", "accent", "borderColor", "activeBorder"];
const LIMITS = { radius: 128, borderWidth: 20, moveMs: 5000, fadeMs: 5000 };
let port;
let queue = Promise.resolve();

function validateTheme(input) {
  const theme = {};
  for (const key of COLOR_KEYS) {
    const value = input?.[key];
    if (typeof value === "string" && /^#(?:[\da-f]{6}|[\da-f]{8})$/i.test(value)) theme[key] = value;
  }
  for (const [key, max] of Object.entries(LIMITS)) {
    const value = input?.[key];
    if (Number.isFinite(value)) theme[key] = Math.round(Math.min(max, Math.max(0, value)));
  }
  for (const key of ["moveCurve", "fadeCurve"]) {
    const points = input?.[key];
    if (!Array.isArray(points) || points.length !== 4 || !points.every(Number.isFinite)) continue;
    if ([points[0], points[2]].some(x => x < 0 || x > 1)) continue;
    theme[key] = `cubic-bezier(${points.join(", ")})`;
  }
  return theme;
}

// Serialize native events with enabling/disabling so a late packet cannot overwrite status.
function schedule(action) {
  queue = queue.then(action).catch(error => console.error("Hyprland:", error));
  return queue;
}

async function storeFeed(status, theme = {}) {
  const before = (await browser.storage.local.get(FEED_KEY))[FEED_KEY];
  const next = { status, theme: { ...before?.theme, ...theme } };
  if (JSON.stringify(next) !== JSON.stringify(before)) {
    await browser.storage.local.set({ [FEED_KEY]: next });
  }
}

function disconnect() {
  const previous = port;
  port = null;
  previous?.disconnect();
}

async function reconcile() {
  const enabled = (await browser.storage.local.get(SYNC_KEY))[SYNC_KEY];
  if (!enabled) {
    disconnect();
    return;
  }
  if (!await browser.permissions.contains(NATIVE_PERMISSION)) {
    disconnect();
    await storeFeed("permission");
    return;
  }
  if (port) return;
  await storeFeed("connecting");
  const connected = browser.runtime.connectNative(NATIVE_HOST);
  port = connected;
  connected.onMessage.addListener(message => schedule(async () => {
    if (port !== connected) return;
    const status = message?.status;
    if (["ready", "partial", "waiting"].includes(status)) {
      await storeFeed(status, validateTheme(message.theme));
    }
  }));
  connected.onDisconnect.addListener(() => schedule(async () => {
    if (port !== connected) return;
    port = null;
    if (connected.error) console.warn("Hyprland:", connected.error.message);
    await storeFeed("unavailable");
  }));
}

async function updatePreview() {
  const data = await browser.storage.local.get(FirstFrame.KEYS);
  FirstFrame.write(data);
  await TabBar.configure(data);
}

function start() {
  return schedule(async () => {
    await updatePreview();
    await reconcile();
  });
}

browser.runtime.onStartup.addListener(start);
browser.runtime.onInstalled.addListener(start);
browser.action.onClicked.addListener(() => schedule(async () => {
  const url = browser.runtime.getURL("manage.html");
  if (browser.extension.getViews({ type: "tab" }).some(view => view.location.href === url)) {
    await browser.runtime.openOptionsPage();
  } else {
    await browser.tabs.create({ url });
  }
}));
browser.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && FirstFrame.KEYS.some(key => key in changes)) return schedule(updatePreview);
});
browser.runtime.onMessage.addListener(message => {
  if (message?.type === "hyprland.reconcile") return schedule(reconcile);
});
browser.permissions.onRemoved.addListener(change => {
  if (change.permissions?.includes("nativeMessaging")) return schedule(reconcile);
});
