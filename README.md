# Minimalist Tab

[Русская документация](README.ru.md) · [Privacy policy](amo/PRIVACY.md) · [Report an issue](https://github.com/EcstasyMDMA/MinimalistTab/issues)

Minimalist Tab is a customizable, local-first new tab for desktop Firefox 142+. Organize shortcuts in groups, arrange the page freely or on a grid, and choose your own palette or wallpaper.

![Minimalist Tab with grouped shortcuts and custom covers](docs/images/new-tab.png)

[Settings screenshot](docs/images/settings.png)

## Features

- Customize shortcut icons, covers, label outlines, and hover effects.
- Use a photo, video, or animated ASCII wallpaper.
- Add a search bar with local recent searches and optional online suggestions.
- Import a Dux/Matugen palette. Automatic Hyprland theme sync on Linux requires the optional [local helper](native/).
- Use the English or Russian interface according to your Firefox language.

Settings and imported media are stored locally. Online suggestions are off by default. The privacy policy is also available offline from the settings header.

## Try it in Firefox

1. Clone or download this repository.
2. Open `about:debugging#/runtime/this-firefox` in Firefox.
3. Choose **Load Temporary Add-on** and select [`extension/manifest.json`](extension/manifest.json).
4. Open a new tab. To edit it, click **Minimalist Tab** in Firefox’s Extensions menu.

Temporary add-ons are removed when Firefox restarts.

## Build and check

Run from the repository root with Node.js and npm installed:

```sh
npx --yes web-ext@10.10.0 lint -s extension --no-config-discovery --warnings-as-errors
npx --yes web-ext@10.10.0 build -s extension --no-config-discovery
```

The build packages the readable files in `extension/` without transpiling or minifying them. See the [reviewer instructions](amo/REVIEW.md) for the versioned build command and test steps.

## License

Original Minimalist Tab source code is licensed under the [Mozilla Public License 2.0](LICENSE). The bundled font is covered by the [SIL Open Font License](extension/OFL.txt). Firefox branding assets retain their original terms.
