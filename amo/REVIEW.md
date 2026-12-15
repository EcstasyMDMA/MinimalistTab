# Minimalist Tab 1.15.1 — source and reviewer notes

Gecko ID: `@quiet-newtab.ecstasy`. This is unchanged from the earlier development builds. The public name is **Minimalist Tab**.

## Source and build

`extension/` contains the full, readable JavaScript, HTML, CSS, translations, manifest, and assets shipped in the extension. There is no bundling, transpilation, minification, or generated JavaScript. `native/` contains the standalone Python helper source. It is not included in the add-on upload and is not required for normal use.

From the extracted source archive, with Node.js and npm installed:

```sh
npx --yes web-ext@10.10.0 lint --source-dir extension --no-config-discovery --warnings-as-errors
npx --yes web-ext@10.10.0 build --source-dir extension --no-config-discovery --filename minimalist-tab-1.15.1.zip
```

The build simply packages `extension/` into a ZIP. It was verified using Node.js 26.15.0, npm 12.2.3, and Firefox 162 on Linux. `npx` may download the pinned packaging tool; the add-on has no installable JavaScript dependencies. The source archive includes the shipped font subset as an asset. `extension/OFL.txt` accompanies the Hasklug Nerd Font subset; the selectable Firefox icon is taken from Firefox’s branding assets and is not the add-on’s logo. The original Minimalist Tab SVG is `extension/settings-icon.svg`. The separate store PNG can be rendered using `rsvg-convert -w 128 -h 128 extension/settings-icon.svg`.

## Test steps

1. In `about:debugging#/runtime/this-firefox`, temporarily load the ZIP or `extension/manifest.json`. Open a new tab. The default page opens without contacting an external service.
2. Use the Minimalist Tab action in Firefox’s extensions menu to open settings. The **Privacy policy** link next to the close button opens the bundled policy in a new tab without contacting any website. Adding shortcuts, arranging the page, selecting a local wallpaper, and importing a local palette need no external helper.
3. **Page → Search**: enable the search bar and grant Firefox’s optional search permission. Submitted queries use Firefox’s selected engine. Local recent searches appear when focusing the field. Online suggestions are off until a provider is selected and the Firefox permission prompt is accepted. With a provider enabled, typing a short test query displays suggestions after a brief delay.
4. **Colors**: the optional tab-bar tint uses `theme` and applies only with the Firefox system theme. It changes the current window while a Minimalist Tab page is selected and restores the system theme on leaving it.
5. **Colors → Follow the Hyprland theme** is optional and Linux/Hyprland-specific. Without the external helper, the add-on reports that the helper is unavailable and uses the saved palette. The helper source and installer are in `native/`; the installer is invoked manually by the user. It registers the helper for this Gecko ID and does not run during extension installation. The helper reads local appearance values and has no network functionality.

Firefox’s UI language determines the add-on language; Russian uses Russian text, all other languages use English. Restart Firefox after changing its UI language to test both translations.

## Permissions and data

- `storage`: local settings, shortcuts, local recent searches, and saved theme state. Wallpapers use local IndexedDB. No analytics or accounts.
- `theme`: supports the optional tab-bar tint, off by default.
- Optional `search`: submits user-confirmed searches through Firefox.
- Optional `nativeMessaging`: connects to the separately installed local theme helper after user action.
- Optional host access: the add-on requests the specific origin after the user imports a URL or enables a suggestion provider. Arbitrary HTTP(S) origins are declared as optional because media import accepts a user-supplied URL. The add-on has no content scripts and does not fetch shortcut destinations when opening new tabs.
- Optional `searchTerms`: when both data consent and the selected provider’s origin permission are granted, text entered in the search field is sent to that provider. This is off by default; private tabs do not send suggestions or use recent searches.

The privacy policy is included as `amo/PRIVACY.md`. Listing text and release notes are in `amo/LISTING.md`.
