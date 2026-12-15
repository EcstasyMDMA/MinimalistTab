const FORMAT_BY_EXTENSION = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", avif: "image/avif",
  svg: "image/svg+xml", ico: "image/x-icon",
};
const COMMON_TYPES = ["image/png", "image/jpeg", "image/webp", "image/avif"];
const ICON_TYPES = [...COMMON_TYPES, "image/svg+xml", "image/x-icon", "image/vnd.microsoft.icon"];
const MEGABYTE = 1024 ** 2;

function artSize(cover) {
  return (cover ? 12 : 5) * MEGABYTE;
}

function artType(value, path, cover) {
  const types = cover ? COMMON_TYPES : ICON_TYPES;
  const mime = value?.split(";")[0].trim().toLowerCase();
  const extension = /\.(\w+)$/.exec(path)?.[1]?.toLowerCase();
  const inferred = FORMAT_BY_EXTENSION[extension];
  if (types.includes(mime)) return mime;
  if ((!mime || ["application/octet-stream", "text/plain"].includes(mime)) && types.includes(inferred)) return inferred;
  throw new Error(I18n.text("Адрес или файл не содержит поддерживаемое изображение."));
}

export async function localArtwork(file, cover = false, monochrome = false) {
  const type = artType(file.type, file.name ?? "", cover);
  if (file.size > artSize(cover)) throw new Error(I18n.text("Выберите изображение до {size} МБ.", { size: cover ? 12 : 5 }));
  const url = URL.createObjectURL(file.type === type ? file : file.slice(0, file.size, type));
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d");
    for (const edge of cover ? [420, 300, 210] : [128]) {
      const scale = Math.min(1, edge / Math.max(image.naturalWidth, image.naturalHeight));
      canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      if (monochrome) stencilArtwork(canvas, context);
      const data = (cover ? canvas : centerArtwork(canvas, context)).toDataURL("image/webp", cover ? .74 : .85);
      if (!cover || data.length <= 28 * 1024 || edge === 210) return data;
    }
  } catch {
    throw new Error(I18n.text("Не удалось открыть изображение."));
  } finally {
    URL.revokeObjectURL(url);
  }
}

function stencilArtwork(canvas, context) {
  const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
  const { data } = pixels;
  let visible = 0;
  let ink = 0;
  for (let offset = 0; offset < data.length; offset += 4) {
    if (data[offset + 3] < 32) continue;
    visible += 1;
    if (Math.min(data[offset], data[offset + 1], data[offset + 2]) < 160) ink += 1;
  }
  // Keep light monochrome logos; drop light details only when there is contrasting ink.
  if (ink < visible * .06) return;
  for (let offset = 0; offset < data.length; offset += 4) {
    const light = Math.min(data[offset], data[offset + 1], data[offset + 2]);
    data[offset + 3] *= 1 - Math.min(1, Math.max(0, (light - 176) / 64));
  }
  context.putImageData(pixels, 0, 0);
}

function centerArtwork(canvas, context) {
  const { width, height } = canvas;
  const { data } = context.getImageData(0, 0, width, height);
  let left = width;
  let top = height;
  let right = -1;
  let bottom = -1;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (data[(y * width + x) * 4 + 3] <= 8) continue;
      left = Math.min(left, x);
      top = Math.min(top, y);
      right = Math.max(right, x);
      bottom = Math.max(bottom, y);
    }
  }
  if (right < left || bottom < top) return canvas;
  const cropWidth = right - left + 1;
  const cropHeight = bottom - top + 1;
  const side = Math.max(cropWidth, cropHeight);
  if (cropWidth === width && cropHeight === height && width === height) return canvas;
  const centered = document.createElement("canvas");
  centered.width = side;
  centered.height = side;
  centered.getContext("2d").drawImage(canvas, left, top, cropWidth, cropHeight,
    (side - cropWidth) / 2, (side - cropHeight) / 2, cropWidth, cropHeight);
  return centered;
}

async function readLimited(response, limit, prefix = false) {
  if (!response.body) throw new Error(I18n.text("Сайт не отдал файл."));
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    if (!response.ok) throw new Error(I18n.text("Сайт не отдал файл."));
    if (!prefix && Number(response.headers.get("content-length")) > limit) throw new Error(I18n.text("Файл слишком большой."));
    while (size < limit || !prefix) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!prefix && size + value.length > limit) throw new Error(I18n.text("Файл слишком большой."));
      const part = value.subarray(0, limit - size);
      chunks.push(part);
      size += part.length;
    }
    return new Blob(chunks);
  } finally {
    await reader.cancel().catch(() => {});
  }
}

function fetchOptions(signal) {
  return { credentials: "omit", redirect: "error", referrerPolicy: "no-referrer", signal };
}

export async function downloadArtwork(url, cover = false, signal = AbortSignal.timeout(18_000), monochrome = false) {
  let response;
  try {
    response = await fetch(url, fetchOptions(signal));
  } catch {
    throw new Error(I18n.text("Не удалось скачать изображение. Укажите прямую ссылку без перенаправления."));
  }
  let type;
  try {
    if (!response.ok) throw new Error(I18n.text("Сайт не отдал изображение (HTTP {status}).", { status: response.status }));
    type = artType(response.headers.get("content-type"), url.pathname, cover);
  } catch (error) {
    await response.body?.cancel().catch(() => {});
    throw error;
  }
  const file = await readLimited(response, artSize(cover));
  return localArtwork(file.slice(0, file.size, type), cover, monochrome);
}

function siteIconLinks(html, root) {
  // Read link tags as text so remote markup cannot load subresources.
  const links = [];
  for (const tag of html.matchAll(/<link\b((?:"[^"]*"|'[^']*'|[^"'<>])*)>/gi)) {
    const attributes = Object.fromEntries(Array.from(
      tag[1].matchAll(/([-\w:]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g),
      ([, name, double, single, bare]) => [name.toLowerCase(), double ?? single ?? bare],
    ));
    const rel = attributes.rel?.toLowerCase().split(/\s+/);
    if (!rel?.includes("icon") && !rel?.includes("apple-touch-icon")) continue;
    if (!attributes.href) continue;
    try {
      const url = new URL(attributes.href.replaceAll("&amp;", "&"), root);
      if (url.origin === root.origin && !url.username && !url.password) links.push(url);
    } catch {
      // Some pages declare unusable icon links.
    }
    if (links.length === 5) break;
  }
  return links;
}

export async function siteArtwork(site) {
  const root = new URL("/", site);
  const signal = AbortSignal.timeout(18_000);
  let links = [];
  try {
    const response = await fetch(root, fetchOptions(signal));
    const html = await (await readLimited(response, 256 * 1024, true)).text();
    links = siteIconLinks(html, root);
  } catch {
    // A site may have a conventional favicon without publishing an HTML link.
  }
  const fallback = new URL("/favicon.ico", root);
  const candidates = new Set([...links, fallback].map(url => url.href));
  for (const href of candidates) {
    try {
      return await downloadArtwork(new URL(href), false, signal, true);
    } catch {
      if (signal.aborted) break;
    }
  }
  throw new Error(I18n.text("Не удалось найти значок на сайте. Попробуйте прямую ссылку или локальный файл."));
}
