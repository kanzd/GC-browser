# Convertium

A fast, private, Chromium-based desktop browser by **GetConvertor**, for Windows, macOS and Linux.

Convertium is built on [castLabs Electron for Content Security](https://github.com/castlabs/electron-releases). That's the Chromium engine (Chromium 156 in Electron 45.2) with Google's Widevine DRM module, so protected streaming works.

## Features

**Browsing**
- **GetConvertor apps on the home screen**: all 16 GetConvertor tools, filterable by category. Clicking a tool opens it in a new tab.
- **Clean interface** in light and dark themes, with an optional bookmarks bar, a settings page, and continue-where-you-left-off.
- **Protected media (DRM)** through Widevine, plus **Chrome extensions** from the Chrome Web Store, and **private windows**.

**Runs well on low-end devices**
- **Efficiency mode** turns on automatically with ≤4 GB RAM or ≤2 CPU cores. It caps renderer processes, uses a smaller disk cache, turns off the back-forward page cache, and reduces motion.
- **Sleeping tabs** free memory from background tabs after a period of inactivity (10 minutes in efficiency mode, otherwise 30, or set your own). In efficiency mode, no more than 6 background tabs stay awake. Sleeping tabs restore when clicked.
- **Lazy restore:** after a restart, only the active tab loads; the rest load when you open them.
- **Hardware acceleration** can be turned off for old graphics drivers.

**Older websites, extensions and browser features**
- **Per-site Compatibility Mode** (click the icon left of the address) identifies the browser as IE 11, Chrome 49, Firefox 52, Safari or mobile. It sets both the HTTP header and `navigator.userAgent`. IE mode also adds `attachEvent`/`detachEvent` and `ActiveXObject("XMLHTTP")`.
- **Removed web APIs restored:** `window.prompt()` (which Electron lacks) and `window.showModalDialog()` (removed from Chromium in 2015), including `dialogArguments` and `returnValue`.
- **"Continue anyway"** on certificate errors, for old intranet or abandoned sites (valid until restart).
- **Older extensions:** install Manifest V2 or other non-store extensions from a `.crx` (v2 or v3) or `.zip` file, or load an unpacked folder.
- **Classic Backspace-to-go-back** (optional).

**Developer Hub** (Ctrl+Shift+E, or the `</>` button): a dock beside the page. It costs nothing until it's opened.
- **Network/API inspector:** every request with status, type, size and time, plus filters. Request details include headers, payload, the response (JSON tree or image preview) and timing. You can copy a request as cURL or `fetch`, send it to the API tester, or ask AI about it.
- **Console with AI explanations:** errors, warnings, exceptions and failed network requests, each with an ✨ **Explain** button. The AI sees the message, the stack trace and the source code around the error, and you can ask follow-up questions.
- **API tester:** method, URL, query params, headers and a JSON/text/form body, with optional use of the browser's cookies and cURL import. Requests are sent from the browser itself, so there are no CORS limits. Recent requests are kept in history.
- **React inspector:** the component tree for any React 16–19 app, with hover-to-highlight on the page plus props, state and hooks for the selected component.
- **Screenshot comparison:** capture two environments (for example production and staging or localhost) at desktop, laptop, tablet or mobile size, full page. View them side by side, with a slider, as a pixel diff with % changed, or as an overlay.
- **Local workspace:** serves a folder on `127.0.0.1` with live reload. You can browse and edit files (Ctrl+S saves) and run `package.json` scripts with live output. Detected dev-server URLs get an "Open" button.

**AI: connect any model, cloud or local** (Settings → AI assistant)
- **Cloud:** Anthropic Claude (official SDK, default `claude-opus-5-5`), OpenAI, Google Gemini, Groq, OpenRouter, Mistral and DeepSeek.
- **Local:** Ollama, LM Studio, or any OpenAI-compatible server (vLLM, llama.cpp, LocalAI…).
- "Load models" lists what the provider offers, and "Test connection" checks your setup.
- The API key is encrypted with the OS keychain, or kept in a local file if no keychain is available, and is only sent to the provider you chose.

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
| Developer Hub / DevTools | Ctrl+Shift+E / F12 |
| Full screen | F11 |

## Project layout

```
src/main/main.js            Windows, tabs, menus, downloads, permissions, DRM, session restore
src/main/extensions.js      Chrome extension APIs + Chrome Web Store installs
src/main/apps.js            The GetConvertor tool catalogue (names, URLs, colors, icons)
src/main/app-window.js      Standalone app window used by --convertium-app
src/main/perf.js            Low-end device detection, startup flags, sleeping-tab policy
src/main/legacy.js          Compatibility Mode, prompt()/showModalDialog(), Backspace, certificate exceptions (+ legacy-preload.js)
src/main/local-extensions.js  .crx/.zip/unpacked extension installs (incl. Manifest V2)
src/main/devhub.js          Developer Hub backend: network/console capture, API client, React inspector, screenshots
src/main/workspace.js       Local workspace server, file editing, npm scripts
src/main/ai.js              AI connector: Anthropic (SDK), OpenAI-compatible, Gemini, Ollama
src/devhub/                 Developer Hub UI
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

- **Extension API coverage.** Convertium adds the Chrome APIs Electron lacks (`src/main/extension-compat.js`): `runtime.onInstalled`, extension keyboard shortcuts (`commands`), `sidePanel` (opens beside the window), `identity.launchWebAuthFlow` (sign-in pop-ups) and `tts` (read aloud). It also exposes them on the `browser` namespace. Still missing: `identity.getAuthToken` (Google-account sign-in), `scripting` and `offscreen`, so extensions that depend on those lose those features.
- **Manifest V2 extensions** load and run today, including background pages and content scripts. Chromium prints a deprecation warning for them, and a future engine update may remove MV2 support.
- **Things old sites relied on that no browser engine can bring back:** Flash, Java applets, ActiveX controls (other than the XMLHTTP shim) and TLS 1.0/1.1.
- **`showModalDialog()`** blocks the calling page, like it did in old browsers. If the dialog can't start within 5 seconds, the call returns `undefined` and the dialog opens as a normal window.
- **Google sign-in** can block embedded browsers. Convertium sends a standard Chrome user agent, which helps in most cases.
- **No built-in auto-update yet.** `electron-updater` can be added once release hosting is set up.
