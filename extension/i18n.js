"use strict";

const I18n = (() => {
  const language = /^ru(?:-|$)/i.test(browser.i18n.getUILanguage()) ? "ru" : "en";
  const english = {
    "Новая вкладка": "New tab",
    "Быстрый доступ": "Quick access",
    "Ваши сайты в одном месте": "Your sites in one place",
    "Избранное": "Favorites",
    "Поиск в интернете": "Search the web",
    "Поисковый запрос": "Search query",
    "Найти": "Search",
    "Недавние запросы и подсказки": "Recent searches and suggestions",
    "Недавний запрос: {query}": "Recent search: {query}",
    "Подсказка: {query}": "Suggestion: {query}",
    "Для загрузки ярлыков необходим JavaScript.": "Enable JavaScript to load shortcuts.",
    "В этой группе пока нет ярлыков.": "There are no shortcuts in this group yet.",
    "Настройки — Minimalist Tab": "Settings — Minimalist Tab",
    "Политика приватности — Minimalist Tab": "Privacy policy — Minimalist Tab",
    "Загрузка настроек…": "Loading settings…",
    "Не найден шаблон настроек.": "The settings template is missing.",
    "Не удалось открыть настройки.": "Could not open settings.",
    "Не удалось открыть настройки. Перезагрузите эту вкладку.": "Could not open settings. Reload this tab.",
    "Не удалось прочитать настройки. Перезагрузите вкладку.": "Could not read settings. Reload this tab.",
    "Не удалось сохранить данные. Возможно, заполнено хранилище расширения.": "Could not save your data. The extension storage may be full.",
    "Включите разрешение на поиск в «Настройки → Страница».": "Allow Firefox search in Settings → Page.",
    "Firefox не смог выполнить поиск.": "Firefox could not complete the search.",
    "Ряд {row}": "Row {row}",
    "Адрес или файл не содержит поддерживаемое изображение.": "The URL or file does not contain a supported image.",
    "Выберите изображение до {size} МБ.": "Choose an image no larger than {size} MB.",
    "Не удалось открыть изображение.": "Could not open the image.",
    "Сайт не отдал файл.": "The website did not return a file.",
    "Файл слишком большой.": "The file is too large.",
    "Не удалось скачать изображение. Укажите прямую ссылку без перенаправления.": "Could not download the image. Use a direct URL without redirects.",
    "Сайт не отдал изображение (HTTP {status}).": "The website did not return an image (HTTP {status}).",
    "Не удалось найти значок на сайте. Попробуйте прямую ссылку или локальный файл.": "Could not find the site icon. Try a direct URL or a local file.",
    "Этот формат обоев не поддерживается. Нужен JPEG, PNG, WebP, AVIF, MP4, WebM или Ogg.": "Unsupported wallpaper format. Use JPEG, PNG, WebP, AVIF, MP4, WebM, or Ogg.",
    "Размер обоев превышает 64 МБ.": "The wallpaper is larger than 64 MB.",
    "Не удалось скачать обои. Проверьте, что это прямая ссылка на файл без переадресации.": "Could not download the wallpaper. Use a direct URL without redirects.",
    "Сервер не отдал файл (HTTP {status}).": "The server did not return a file (HTTP {status}).",
    "Firefox не смог прочитать первый кадр видео.": "Firefox could not read the first video frame.",
    "Firefox не поддерживает кодек этого видео или файл повреждён.": "Firefox does not support this video codec, or the file is damaged.",
    "В файле нет видеодорожки.": "There is no video track in the file.",
    "Firefox не смог открыть это изображение.": "Firefox could not open this image.",
    "В хранилище Firefox не хватает места для обоев.": "There is not enough space for the wallpaper in Firefox storage.",
  };

  function text(source, values, catalogue = {}) {
    const message = language === "ru" ? source : Object.hasOwn(catalogue, source) ? catalogue[source] :
      Object.hasOwn(english, source) ? english[source] : source;
    return values ? message.replace(/\{(\w+)\}/g, (match, key) => Object.hasOwn(values, key) ? values[key] : match) : message;
  }

  function translate(root, catalogue) {
    if (language === "ru") return;
    const nodes = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    for (let node = nodes.nextNode(); node; node = nodes.nextNode()) {
      if (node.nodeType === Node.TEXT_NODE) {
        const trimmed = node.data.trim();
        const key = trimmed.replace(/\s+/g, " ");
        const translated = text(key, null, catalogue);
        if (translated !== key) node.data = node.data.replace(trimmed, () => translated);
      } else {
        for (const attribute of ["aria-label", "title", "placeholder", "alt"]) {
          const value = node.getAttribute(attribute);
          if (!value) continue;
          const translated = text(value, null, catalogue);
          if (translated !== value) node.setAttribute(attribute, translated);
        }
      }
    }
  }

  return { language, text, translate };
})();
