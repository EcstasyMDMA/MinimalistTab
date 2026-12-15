# Minimalist Tab — Privacy policy

Minimalist Tab has no developer-operated servers, accounts, advertising, or analytics. It stores settings, shortcuts, imported media, and enabled recent-search history in the Firefox profile. The extension does not read Firefox’s general browsing or search history. Recent searches are limited to queries submitted through the add-on’s own search box. They can be cleared or disabled in Settings → Page → Search.

## Network requests

- Submitting a search hands the query to Firefox, which opens results using the browser’s selected search engine.
- Online suggestions are **off by default**. If you select a provider and grant Firefox’s permission for search terms and access to that provider, the add-on sends the text typed into its search box to Google, DuckDuckGo, Microsoft Bing, or Yandex, according to your choice. It omits cookies and the referrer. The provider receives the query and standard connection information and handles it under its own privacy policy. Opening the tab or focusing an empty search box does not send a suggestion request. You can turn suggestions off in settings or revoke the permission in Firefox.
- When you explicitly import an icon, cover, wallpaper, or site icon from a URL, the extension contacts that site with your permission to retrieve the selected media. Imports are stored locally. The extension does not fetch shortcut destinations in the background just because you opened a new tab.

In a private tab the add-on does not save or show recent searches or ask a suggestion provider for results. A search you submit still goes through Firefox.

The optional Linux Hyprland helper reads locally available theme and palette data. It exchanges that data with the extension locally through Firefox Native Messaging and does not transmit it over the internet. It is separate from the extension and is not installed by it.

## Политика приватности

У Minimalist Tab нет серверов разработчика, аккаунтов, рекламы и аналитики. Настройки, ярлыки, импортированные файлы и недавние запросы сохраняются в профиле Firefox. Расширение не читает общую историю браузера. В недавние попадают только запросы, подтверждённые в строке самого расширения; их можно очистить или отключить в настройках поиска.

Подтверждённый запрос запускает поиск средствами Firefox. Интернет-подсказки выключены по умолчанию. Если выбрать поставщика и выдать разрешение Firefox, введённый текст будет отправляться выбранному Google, DuckDuckGo, Microsoft Bing или Яндексу без cookies и адреса страницы-источника. Поставщик получает запрос и обычные данные подключения и обрабатывает их по своей политике. При открытии новой вкладки или фокусе на пустом поле такие запросы не отправляются. В приватных вкладках недавние запросы и интернет-подсказки отключены.

При явном импорте по ссылке расширение с разрешения пользователя обращается к указанному сайту и сохраняет полученный файл локально. Необязательный помощник Hyprland читает локальные параметры оформления и передаёт их расширению по Native Messaging без доступа к сети.
