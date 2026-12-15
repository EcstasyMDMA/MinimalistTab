"use strict";

async function loadManager() {
  I18n.translate(document.body);
  // Reuse the packaged tile styles so the preview and the new tab render identically.
  const response = await fetch("newtab.html");
  if (!response.ok) throw new Error(I18n.text("Не найден шаблон настроек."));
  const source = new DOMParser().parseFromString(await response.text(), "text/html");
  document.head.append(source.querySelector("style"));
  document.body.append(source.getElementById("settings-template"));
  const script = document.createElement("script");
  script.src = "newtab.js";
  document.head.append(script);
}

loadManager().catch(error => {
  console.error(error);
  document.getElementById("settings-status").textContent = I18n.text("Не удалось открыть настройки.");
});
