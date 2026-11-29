# Convertium

A fast, private, Chromium-based desktop browser by **GetConvertor**, for Windows, macOS and Linux.

Convertium is built on [castLabs Electron for Content Security](https://github.com/castlabs/electron-releases). That's the Chromium engine (Chromium 140 in Electron 45) with Google's Widevine DRM module, so protected streaming works.

## Features

- **GetConvertor apps on the home screen**: all 16 GetConvertor tools (PDF Editor/Merger/Splitter/Demerger, JS Editor, JSON Formatter, JWT Decoder, Regex Tester, SQL Formatter, XML/HTML Prettifier, Text Diff Viewer, URL Parser, QR Generator, Time Convertor, Currency Converter, Salary Reality Checker), filterable by category. Clicking a tool opens it in a new tab; the main menu lists them too.
- **Clean interface** in light and dark themes that follow your system (or set one in Settings). The address bar emphasizes the site's domain, and there's an optional bookmarks bar.
- **Tabs**: drag to reorder, middle-click to close, mute, duplicate, reopen closed tabs.
- **Protected media (DRM)**: Widevine is downloaded on first launch and kept up to date by Chromium's component updater.
- **Chrome extensions** installed straight from the Chrome Web Store, with toolbar buttons, popups, and extension items in context menus. Manage them at `convertium://extensions`.
- **Private windows**: in-memory only, with extensions turned off.
- **Bookmarks, history, downloads, find in page, zoom, print, save page and DevTools**.
- **Settings page** (`convertium://settings`): theme, search engine (Google, DuckDuckGo, Bing, Brave, Ecosia), startup behavior (new tab, or continue where you left off), home page, clearing data, default browser, and an About section that shows the DRM status.
- **Permission prompts** for camera, microphone, location, notifications and similar requests. Nothing is granted silently.

## Develop

```bash
npm install      # npm 11+: add --allow-git=root (the castLabs Electron build is a git dependency)
npm start
```

`npm start` runs `scripts/start.js`, which clears `ELECTRON_RUN_AS_NODE` and `CHROME_DESKTOP` before launching. Terminals inside VS Code and other Electron apps set these variables, and they break Electron or crash the castLabs Linux build at startup.

Optionally, launch a single GetConvertor tool in its own app window, without the browser around it. This is useful for desktop or Start-menu shortcuts:

```bash
convertium --convertium-app=json-formatter      # ids are listed in src/main/apps.js
```

Two optional environment variables help with development:

- `CONVERTIUM_PROFILE=/some/dir` uses a separate profile folder.
- `CONVERTIUM_DEBUG=1` forwards the browser UI's console output to the terminal.

## Build installers

| Platform | Command | Output (in `dist/`) |
|---|---|---|
| Linux | `npm run dist:linux` | `.AppImage`, `.deb`, `.rpm` |
| Windows | `npm run dist:win` | NSIS installer + portable `.exe` |
| macOS | `npm run dist:mac` | `.dmg` + `.zip` (Intel and Apple Silicon) |

electron-builder downloads the matching castLabs binaries for each platform (`build.electronDownload`).
Build macOS installers on a Mac. Windows installers are easiest to build on Windows.
`.github/workflows/build.yml` builds all three platforms when you push a `v*` tag.

## Release checklist: signing and DRM

All three need accounts or certificates that only you can get. The build is already wired up for each one; supply the credentials and it takes effect.

### 1. Widevine VMP signing (needed for Netflix, Disney+ and similar on Windows and macOS)

Streaming services only send licenses to browsers that are VMP-signed. castLabs signs builds for free through their EVS service:

```bash
python3 -m pip install --upgrade castlabs-evs
python3 -m castlabs_evs.account signup      # one-time; confirms by email
```

After that, `npm run dist:win` and `npm run dist:mac` VMP-sign automatically (`scripts/vmp.js`). macOS is signed before Apple code signing, and Windows after Authenticode, as castLabs requires.
To test DRM in development on Windows or macOS, run `npm run vmp:dev` once after installing.
Linux has no VMP, so Widevine works there as-is (Linux builds get lower resolutions from some services).

Each streaming service still decides which browsers it supports.

### 2. Windows code signing (removes the SmartScreen "unknown publisher" warning)

Buy an OV or EV code-signing certificate, or use Azure Trusted Signing. Then set:

```
WIN_CSC_LINK=<path or base64 of your .pfx>
WIN_CSC_KEY_PASSWORD=<password>
```

Set `build.win.signtoolOptions.publisherName` to the exact name on your certificate.
For Azure Trusted Signing, use electron-builder's `win.azureSignOptions` instead.

### 3. macOS signing and notarization (removes the Gatekeeper warning)

Join the Apple Developer Program, create a **Developer ID Application** certificate, then set:

```
CSC_LINK=<path or base64 of your .p12>
CSC_KEY_PASSWORD=<password>
APPLE_ID=<your Apple ID>
APPLE_APP_SPECIFIC_PASSWORD=<app-specific password>
APPLE_TEAM_ID=<team id>
```

The hardened runtime, entitlements (`build/entitlements.mac.plist`) and notarization are already configured.

In CI, add the same values as repository secrets. Also add `EVS_ACCOUNT_NAME` and `EVS_PASSWD` for VMP signing.

## Launch video

`video/convertium-launch.mp4` is a 39-second 1080p launch video. It's rendered from `video/launch.html`, an animated storyboard that uses real screenshots from `video/assets/`.

- Preview it live by opening `video/launch.html` in a browser.
- Re-render it with `npm run video` (needs ffmpeg; takes a few minutes).
- Render stills for review: `VIDEO_STILLS="3,8,14" npm run video` writes them to `video/stills/`.

To change the wording or timing, edit the `SCENES` table and the scene markup in `launch.html`. After UI changes, replace the screenshots in `video/assets/`.

## Keyboard shortcuts

On macOS, use Cmd in place of Ctrl.

| Action | Shortcut |
|---|---|
| New tab / window / private window | Ctrl+T / Ctrl+N / Ctrl+Shift+N |
| Close tab / reopen closed tab | Ctrl+W / Ctrl+Shift+T |
| Next / previous tab | Ctrl+Tab / Ctrl+Shift+Tab |
| Go to tab 1–8 / last tab | Ctrl+1…8 / Ctrl+9 |
| Address bar | Ctrl+L, Alt+D, F6 |
| Reload / hard reload | Ctrl+R or F5 / Ctrl+Shift+R |
| Back / forward | Alt+Left / Alt+Right (macOS: Cmd+[ / Cmd+]) |
| Find in page | Ctrl+F |
| Bookmark page / bookmarks bar / history | Ctrl+D / Ctrl+Shift+B / Ctrl+H |
| Settings | Ctrl+, |
| Zoom in / out / reset | Ctrl+= / Ctrl+- / Ctrl+0 |
| Full screen / DevTools | F11 / F12 |

## Project layout

```
src/main/main.js            Windows, tabs, menus, downloads, permissions, DRM, session restore
src/main/extensions.js      Chrome extension APIs + Chrome Web Store installs
src/main/apps.js            The GetConvertor tool catalogue (names, URLs, colors, icons)
src/main/app-window.js      Standalone app window used by --convertium-app
src/main/internal-pages.js  convertium:// pages and their JSON API
src/main/preload.js         IPC bridge + extension toolbar for the browser UI (never given to web pages)
src/main/store.js           Settings, bookmarks, history, session (JSON in the profile folder)
src/main/constants.js       Name, URLs, search engines, theme colors
src/ui/                     Tab strip, toolbar, bookmarks bar, find bar
src/pages/                  newtab, history, settings, extensions, error, shared styles
scripts/                    Dev launcher, packaging hooks (VMP signing, Linux launcher), icon and video renderers
video/                      Launch video storyboard, assets and the rendered MP4
```

To change branding, edit `src/main/constants.js` and the `build` section of `package.json`.

## Known limitations

- **Partial extension API coverage.** Most popular extensions work, including ad blockers, password managers and dark-mode tools. A few APIs, such as `chrome.commands`, aren't implemented yet, so some extensions lose individual features.
- **Google sign-in** can block embedded browsers. Convertium sends a standard Chrome user agent, which helps in most cases.
- **No built-in auto-update yet.** `electron-updater` can be added once release hosting is set up.
