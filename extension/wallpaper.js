const SIZE_LIMIT = 64 * 1024 * 1024;
const TYPES = {
  jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", avif: "image/avif",
  mp4: "video/mp4", webm: "video/webm", ogv: "video/ogg", ogg: "video/ogg",
};
const ACCEPTED = new Set(Object.values(TYPES));
let database;

function openDatabase() {
  if (!database) {
    database = new Promise((resolve, reject) => {
      const request = indexedDB.open("quiet-newtab-media", 1);
      request.onupgradeneeded = () => request.result.createObjectStore("wallpapers");
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => {
          db.close();
          database = null;
        };
        resolve(db);
      };
      request.onerror = () => reject(request.error);
    }).catch(error => {
      database = null;
      throw error;
    });
  }
  return database;
}

async function mediaRequest(mode, action) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction("wallpapers", mode);
    const request = action(transaction.objectStore("wallpapers"));
    transaction.oncomplete = () => resolve(request.result);
    transaction.onabort = () => reject(transaction.error);
  });
}

function mimeType(type, filename) {
  const mime = type?.split(";")[0].trim().toLowerCase();
  const fallback = TYPES[filename.split(".").pop()?.toLowerCase()];
  if (ACCEPTED.has(mime)) return mime;
  if ((!mime || mime === "application/octet-stream") && typeof fallback === "string") return fallback;
  throw new Error(I18n.text("Этот формат обоев не поддерживается. Нужен JPEG, PNG, WebP, AVIF, MP4, WebM или Ogg."));
}

function checkSize(bytes) {
  if (bytes > SIZE_LIMIT) throw new Error(I18n.text("Размер обоев превышает 64 МБ."));
}

export async function downloadWallpaper(url) {
  const filename = url.pathname.split("/").pop() || url.hostname;
  let response;
  try {
    response = await fetch(url.href, {
      credentials: "omit", redirect: "error", referrerPolicy: "no-referrer",
      signal: AbortSignal.timeout(60_000),
    });
  } catch {
    throw new Error(I18n.text("Не удалось скачать обои. Проверьте, что это прямая ссылка на файл без переадресации."));
  }
  if (!response.ok || !response.body) throw new Error(I18n.text("Сервер не отдал файл (HTTP {status}).", { status: response.status }));
  const reader = response.body.getReader();
  try {
    checkSize(Number(response.headers.get("content-length")));
    const type = mimeType(response.headers.get("content-type"), filename);
    const chunks = [];
    let length = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      checkSize(length);
      chunks.push(value);
    }
    let title = filename;
    try { title = decodeURIComponent(filename); } catch { /* Keep the original name. */ }
    return { blob: new Blob(chunks, { type }), title };
  } finally {
    await reader.cancel().catch(() => {});
  }
}

function makePoster(image, width, height) {
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d");
  for (const edge of [640, 400, 240]) {
    const scale = Math.min(1, edge / Math.max(width, height));
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const poster = canvas.toDataURL("image/webp", .64);
    if (poster.length <= 28 * 1024) return poster;
  }
  return null;
}

async function videoPoster(blob) {
  const video = document.createElement("video");
  video.preload = "auto";
  video.muted = true;
  const url = URL.createObjectURL(blob);
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(I18n.text("Firefox не смог прочитать первый кадр видео."))), 8000);
      video.onloadeddata = () => {
        clearTimeout(timer);
        resolve();
      };
      video.onerror = () => {
        clearTimeout(timer);
        reject(new Error(I18n.text("Firefox не поддерживает кодек этого видео или файл повреждён.")));
      };
      video.src = url;
    });
    if (!video.videoWidth || !video.videoHeight) throw new Error(I18n.text("В файле нет видеодорожки."));
    return makePoster(video, video.videoWidth, video.videoHeight);
  } finally {
    video.removeAttribute("src");
    video.load();
    URL.revokeObjectURL(url);
  }
}

export async function prepareWallpaper(original, name) {
  checkSize(original.size);
  const type = mimeType(original.type, name);
  const blob = original.type === type ? original : original.slice(0, original.size, type);
  const kind = type.startsWith("video/") ? "video" : "image";
  let poster;
  if (kind === "video") {
    poster = await videoPoster(blob);
  } else {
    let bitmap;
    try {
      bitmap = await createImageBitmap(blob);
      poster = makePoster(bitmap, bitmap.width, bitmap.height);
    } catch {
      throw new Error(I18n.text("Firefox не смог открыть это изображение."));
    } finally {
      bitmap?.close();
    }
  }
  return { blob, metadata: { id: crypto.randomUUID(), kind, title: name.slice(0, 100), poster } };
}

export async function replaceWallpaper(save, candidate) {
  let previous;
  let uploaded;
  try {
    await save(async next => {
      if (!Object.hasOwn(FirstFrame.WALLPAPER_ANIMATIONS, next.wallpaper?.kind)) previous = next.wallpaper?.id;
      if (candidate?.blob) {
        const { blob, metadata } = candidate;
        await mediaRequest("readwrite", store => store.put(blob, metadata.id));
        uploaded = metadata.id;
      }
      next.wallpaper = candidate?.metadata ?? null;
    });
  } catch (error) {
    if (uploaded) await forgetWallpaper(uploaded);
    if (error?.name === "QuotaExceededError") throw new Error(I18n.text("В хранилище Firefox не хватает места для обоев."));
    throw error;
  }
  if (previous) await forgetWallpaper(previous);
}

async function forgetWallpaper(id) {
  try {
    await mediaRequest("readwrite", store => store.delete(id));
  } catch (error) {
    console.warn("Не удалось очистить неиспользуемые обои:", error);
  }
}

export function createWallpaperView(backdrop) {
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  let version = 0;
  let current;
  let element;
  let objectURL;
  let animation;
  let accent = FirstFrame.DEFAULT_APPEARANCE.accent;

  function playback() {
    const playing = !document.hidden && !motion.matches;
    animation?.setPlaying(playing);
    if (element instanceof HTMLVideoElement) {
      if (playing) element.play().catch(() => {});
      else element.pause();
    }
  }

  function setAccent(color) {
    accent = color;
    animation?.setAccent(accent);
  }

  async function show(wallpaper) {
    const showing = ++version;
    current = wallpaper;
    animation?.destroy();
    animation = null;
    if (element instanceof HTMLVideoElement) {
      element.pause();
      element.removeAttribute("src");
      element.load();
    }
    backdrop.replaceChildren();
    element = null;
    if (objectURL) {
      URL.revokeObjectURL(objectURL);
      objectURL = null;
    }
    if (!wallpaper || (wallpaper.kind === "video" && motion.matches)) return;
    if (Object.hasOwn(FirstFrame.WALLPAPER_ANIMATIONS, wallpaper.kind)) {
      const { createWallpaperAnimation } = await import("./wallpaper-effects.js");
      if (showing !== version) return;
      const canvas = document.createElement("canvas");
      canvas.dataset.effect = wallpaper.kind;
      backdrop.append(canvas);
      animation = createWallpaperAnimation(canvas, wallpaper.kind, accent);
      playback();
      return;
    }
    const blob = await mediaRequest("readonly", store => store.get(wallpaper.id));
    if (!blob || showing !== version) return;

    const video = wallpaper.kind === "video";
    const media = document.createElement(video ? "video" : "img");
    media.hidden = true;
    media.addEventListener(video ? "loadeddata" : "load", () => { media.hidden = false; }, { once: true });
    if (video) {
      media.muted = true;
      media.loop = true;
      media.playsInline = true;
      media.preload = "auto";
    } else {
      media.alt = "";
      media.decoding = "async";
    }
    objectURL = URL.createObjectURL(blob);
    media.src = objectURL;
    element = media;
    backdrop.append(media);
    playback();
  }

  document.addEventListener("visibilitychange", playback);
  motion.addEventListener("change", () => {
    if (current?.kind === "video") show(current).catch(console.error);
    else playback();
  });
  return { show, setAccent };
}
