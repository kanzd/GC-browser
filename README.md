# Cove

A fast, private, Chromium-based desktop browser by **GetConvertor**, for Windows, macOS and Linux.

> **Renamed from Convertium.** On first start, Cove moves an existing Convertium profile (settings, history, bookmarks, extensions, Test Lab projects) to its new location, and old `convertium://` addresses, `CONVERTIUM_*` environment variables and the `--convertium-app` flag keep working.

[Cove](https://getconvertor.com) is built on [castLabs Electron for Content Security](https://github.com/castlabs/electron-releases). That's the Chromium engine (Chromium 156 in Electron 45.2) with Google's Widevine DRM module, so protected streaming works.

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

**Signing in and big sites**
- **Google sign-in** (Gmail, YouTube, Drive, "Sign in with Google"). On Google's sign-in pages (`accounts.google.com`, `accounts.youtube.com`), Cove identifies as exactly what it is: Cove on Chromium, via Electron. It also runs none of its page patches there. Google refuses Electron-based browsers that claim to be Chrome, but accepts this. Everywhere else Cove keeps a plain Chrome identity, because many sites refuse "Electron". This applies to every route onto those pages: typed addresses, links, redirects, new tabs and pop-ups.
- **Sign-in pop-ups** from Microsoft, Apple, GitHub and payment providers open as real pop-up windows. They stay linked to the page that opened them, and the title always shows the site's address.
- **Site permissions** (camera, microphone, location, notifications) are asked once per site. Until you decide, sites see "ask", not "denied", so Meet, Gmail and maps know to ask. "Remember my decision" now survives a restart. To see or reset a site's decisions, click the icon left of the address and choose **Permissions**.
- **Screen sharing** (Meet, Teams, Zoom, Slack) shows a picker for a whole screen, a window or the current tab. It can also share the tab's sound, or the computer's sound on Windows. On Linux Wayland, the desktop's own picker is used.
- **Passkeys and security keys** open a Cove window with Cancel, and the site's time limit is honoured, so a passkey request no longer waits forever. USB security keys can be used there. On Windows, the Windows Hello window handles this instead.
- **Password-protected sites and proxies** (intranets, routers, staging servers) get a sign-in dialog. It warns you when the connection isn't private.
- **"Leave site?"** appears when a page with unsaved work is reloaded or navigated away from. Before, Cove silently stayed on the page.
- **Google's one-tap sign-in (FedCM) and the Payment Request sheet are turned off.** They need Chrome's own windows, so in Electron requests would hang or fail. Without them, sites fall back to the Google sign-in pop-up and their own card form.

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

**Test Lab: AI-written regression and unit tests** (Developer Hub → Tests)
- **Dev mode, per site.** Turn it on in the Tests tab, or from the site menu (the icon left of the address). A **DEV** badge appears in the address bar. While Dev mode is on, Test Lab records what you do (clicks, typing, selects, checkboxes, Enter/Escape and page changes) with robust selectors. It also records how the app responded: headings, messages, network results and console errors. **New flow** separates user journeys and **Pause** stops recording.
- **Generate.** Your AI model turns the recording into regression tests: one per flow, one for any server errors it saw, and a few exploratory variations. It also writes unit tests for the app's own JavaScript modules. You choose the files, and Test Lab suggests the likeliest ones. Tests that contradict what the code appears to intend are kept and marked `// Possible bug:`.
- **Safe by design.** Regression tests are declarative steps (go to, click, fill, select, expect text, URL or response…). The model's output is checked against that fixed vocabulary and is never run as code in your browser. Unit tests run in a separate, signed-out session that, once the app page has loaded, can only reach the app's own origin. Password and similar fields are replaced with placeholders before anything is sent to the model. Their values stay on this device: encrypted with the OS keychain, or only in memory when no keychain is available.
- **Run.** Regression tests drive a hidden browser window with real mouse and keyboard input. They run in a clean session by default, or in your signed-in session if you choose. Each test records failed requests and console errors, takes a screenshot, and compares it with the accepted baseline.
- **Report.** Shows the pass rate and what broke or got fixed since the previous run. It includes an AI summary of likely causes, the failed requests and errors, step-by-step results with screenshots and visual diffs ("Accept as new baseline"), and the unit test results. **Download** saves it as a single HTML file you can share.
- **Export.** Writes `tests/cove/` into your project: a Playwright spec for the regression tests and Vitest files for the unit tests, ready for CI.

**Devices: every screen at once** (View → View on Devices, Ctrl+Shift+M, the site menu, or Developer Hub → Compare)
- **Side by side.** Renders a page on iPhone, Android, iPad, Windows laptop, MacBook and 1080p desktop profiles at the same time. Each one emulates that device's screen size, pixel density, touch input and user agent. Rendering is always Chromium, so Safari-specific quirks aren't reproduced. Scroll one screen and the others follow. **Large** mode shows every device at full height.
- **Layout checks on each device.** It flags content wider than the screen (and the elements causing it), tap targets under the WCAG 2.2 minimum, low-contrast text (WCAG AA), text under 12px, clipped text, fixed bars covering the screen, broken or oversized images, JavaScript errors, layout shift and slow main content. Problems are outlined on the screenshots. Hover an issue to find it on every device.
- **AI design review.** Your model looks at screenshots of a phone, a tablet and a desktop, plus the measurements, and suggests fixes, improvements and design changes. Models without image input get the measurements only.

**SEO analyser** (Developer Hub → SEO)
- Scores the page in the current tab on content, crawling & indexing, social sharing, structured data, and speed & mobile. It uses both what the browser rendered and what the server sent. The checks cover:
  - title, meta description, headings, alt text and link targets
  - status codes and redirects, HTTPS, noindex and robots.txt rules, sitemap, canonical URL and language
  - broken internal links (up to 25 checked) and content that only appears with JavaScript
  - Open Graph and twitter:card tags, and JSON-LD validity
  - server response time, LCP, CLS, page weight, compression and mixed content
- Shows how the page looks as a search result and as a shared link card.
- **✨ What should I fix first?** asks your AI model for prioritized fixes, a better title and meta description, and next steps.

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
cove-browser --cove-app=json-formatter      # ids are listed in src/main/apps.js
```

Two optional environment variables help with development:

- `COVE_PROFILE=/some/dir` uses a separate profile folder.
- `COVE_DEBUG=1` forwards the browser UI's console output to the terminal.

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

## Videos

### Feature tour: “A tour of Cove” (new)

`video/tour/cove-tour.mp4` is a 130-second, 1080p 60 fps walkthrough of every feature, in 18 numbered chapters. The style is editorial: warm paper, a chapter index rail, and callouts on real screenshots of the current browser. The chapters run from browsing, GetConvertor tools, extensions, protected streaming, private windows, performance and old-site compatibility, through the whole Developer Hub, Test Lab, Devices and SEO, to AI models, themes and installers for every platform. The soundtrack is original, 100 BPM in G major.

- `video/tour/tour.html` is the storyboard, `timeline.js` holds the chapters and their copy, and `compose.js` is the music.
- `npm run video:tour-music` writes `soundtrack.wav`. `npm run video:tour` renders the MP4 (about 40 minutes).

### TV spot: “Zero surprises.” (new)

`video/ad/cove-tv-spot.mp4` is a 46-second, 1080p 60 fps commercial with fast, beat-cut editing. It uses bold color fields, big kinetic type, 3D device shots and an on-screen cursor that clicks through the product. The soundtrack is an original 120 BPM electronic track in F minor. Typing, glitches, clicks and passing-test ticks land on the picture's cues, and there's a beat of silence before the payoff.

- `video/ad/ad.html` is the storyboard, `video/ad/timeline.js` holds the cuts and sound cues, and `video/ad/compose.js` is the music and sound design.
- `npm run video:ad-music` writes `soundtrack.wav` (-16 LUFS). `npm run video:ad` renders the MP4.

### Keynote film 2: Test Lab, Devices and SEO (new)

`video/keynote2/cove-keynote-2.mp4` is a 105-second keynote-style film. It covers the browser and the Developer Hub, then moves to a dark chapter for web-app developers: Test Lab (Dev mode, AI-written tests, runs, the report, visual diffs and CI export), Devices and the SEO analyser. It closes with AI models, low-end devices and themes. The soundtrack moves up a whole step for that chapter.

- Same pipeline as the first film: `video/keynote2/keynote.html`, `timeline.js` and `compose.js`. `npm run video:music2` writes the soundtrack and `npm run video:keynote2` renders it (about 30 minutes).
- **About the AI output on screen:** the Test Lab, Devices and SEO screenshots in the new films (keynote 2, the TV spot and the feature tour) come from the real UI, running against a demo app. The AI-written text in them (tests, summaries, the design review, SEO advice) came from a scripted stand-in model, not a real one. Before publishing, you may want to re-capture those screens with your own model connected.

### Keynote film (first version)

`video/keynote/cove-keynote.mp4` is a 57-second, 1080p 60 fps product film in a bright keynote style, with an original soundtrack. It uses real screenshots of the current browser, including the Developer Hub on a demo dashboard, a streamed AI explanation, the React inspector and screenshot comparison.

- **Picture:** `video/keynote/keynote.html` is the storyboard. Every frame is a pure function of time, so renders are exactly repeatable. Open it in a browser to preview it (click to play it with sound).
- **Music:** `video/keynote/compose.js` synthesizes the soundtrack in code (FM keys and bells, saw pads, synthesized drums, delay and reverb), so there are no samples and no licensing questions. `npm run video:music` writes `soundtrack.wav`, normalized to -16 LUFS with a true peak of -1.5 dB.
- **Timing:** `video/keynote/timeline.js` (96 BPM, scenes in bars) drives both, so every cut lands on a bar line. To retime, change the scene bars there, then re-run both commands.
- **Render:** `npm run video:keynote` writes the MP4 (needs ffmpeg; about 15 minutes). `STILLS="3,12.5,27" npm run video:keynote` writes review stills to `video/keynote/stills/`.
- **After UI changes,** replace the screenshots in `video/keynote/assets/`. The `hi-*.png` files are 2x captures of single Developer Hub panels.

### Launch video (first version)

`video/convertium-launch.mp4` is the earlier 39-second launch video, made before the rename to Cove,, rendered from `video/launch.html` with `npm run video`. It's silent and predates the Developer Hub.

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
| View on Devices | Ctrl+Shift+M |
| Full screen | F11 |

## Project layout

```
src/main/main.js            Windows, tabs, menus, downloads, DRM, session restore
src/main/page-guards.js     Per-page identity (Google sign-in, Compatibility Mode) and "Leave site?"
src/main/permissions.js     Site permission prompts, remembered decisions, "ask" states
src/main/screen-share.js    Screen-sharing picker (UI in src/ui/share.html)
src/main/http-auth.js       Sign-in dialog for HTTP authentication and proxies (UI in src/ui/login.html)
src/main/extensions.js      Chrome extension APIs + Chrome Web Store installs
src/main/apps.js            The GetConvertor tool catalogue (names, URLs, colors, icons)
src/main/app-window.js      Standalone app window used by --cove-app
src/main/perf.js            Low-end device detection, startup flags, sleeping-tab policy
src/main/legacy.js          Compatibility Mode, Google sign-in identity, prompt()/showModalDialog(), Backspace,
                            certificate exceptions, passkey window (+ legacy-preload.js: page shims)
src/main/local-extensions.js  .crx/.zip/unpacked extension installs (incl. Manifest V2)
src/main/devhub.js          Developer Hub backend: network/console capture, API client, React inspector, screenshots
src/main/workspace.js       Local workspace server, file editing, npm scripts
src/main/ai.js              AI connector: Anthropic (SDK), OpenAI-compatible, Gemini, Ollama
src/main/testlab/           Test Lab: Dev-mode recorder, AI test generation, regression and unit runners, exports
src/main/devices.js         Devices: multi-device rendering, layout checks, AI design review (UI in src/pages/devices/)
src/main/seo.js             SEO analyser: rendered + server HTML, robots.txt, sitemap, link check, scoring
src/pages/tests/            Test report page (also the downloadable HTML report)
src/devhub/                 Developer Hub UI
src/main/internal-pages.js  cove:// pages and their JSON API
src/main/preload.js         IPC bridge + extension toolbar for the browser UI (never given to web pages)
src/main/store.js           Settings, bookmarks, history, session (JSON in the profile folder)
src/main/constants.js       Name, URLs, search engines, theme colors
src/ui/                     Tab strip, toolbar, bookmarks bar, find bar
src/pages/                  newtab, history, settings, extensions, error, shared styles
scripts/                    Dev launcher, packaging hooks (VMP signing, Linux launcher), icon and video renderers
video/                      Launch video and keynote film: storyboards, assets, soundtrack composer, renders
```

To change branding, edit `src/main/constants.js` and the `build` section of `package.json`.

## Known limitations

- **Extension API coverage.** Cove adds the Chrome APIs Electron lacks (`src/main/extension-compat.js`): `runtime.onInstalled`, extension keyboard shortcuts (`commands`), `sidePanel` (opens beside the window), `identity.launchWebAuthFlow` (sign-in pop-ups) and `tts` (read aloud). It also exposes them on the `browser` namespace. Still missing: `identity.getAuthToken` (Google-account sign-in), `scripting` and `offscreen`, so extensions that depend on those lose those features.
- **Manifest V2 extensions** load and run today, including background pages and content scripts. Chromium prints a deprecation warning for them, and a future engine update may remove MV2 support.
- **Things old sites relied on that no browser engine can bring back:** Flash, Java applets, ActiveX controls (other than the XMLHTTP shim) and TLS 1.0/1.1.
- **`showModalDialog()`** blocks the calling page, like it did in old browsers. If the dialog can't start within 5 seconds, the call returns `undefined` and the dialog opens as a normal window.
- **Google sign-in depends on Google's policy.** Google decides on its own servers which browsers may sign in. Other Electron browsers reported in October and November 2026 that Google accepts an Electron browser presenting its real identity, and that's what Cove now does. Cove's side was tested locally, against a stand-in for Google's sign-in address. It wasn't tested against Google's live servers during development. If Google tightens the rule, sign-in may be refused again ("This browser or app may not be secure"). The lasting fix is to build Cove directly on Chromium, as Brave, Vivaldi and Edge are.
- **Passkeys:** only USB security keys work (and Windows Hello on Windows). Passkeys saved on a phone or in a password manager, and Touch ID on macOS, need browser windows Electron doesn't provide. Sites offer another way to sign in.
- **Closing a tab** doesn't ask "Leave site?"; only reloading or navigating away does.
- **Session-level request rewriting isn't used** (`session.webRequest`): any listener there switches off `chrome.webRequest` for every extension, which would break ad blockers. Identity is set per page instead, so a link or form that leaves Google's sign-in page may send one request with Cove's own identity before switching back.
- **Test Lab** records the top-level page only (not iframes). It doesn't record drag-and-drop, file uploads or hover-only menus. Unit tests need the app's modules served unbundled, for example by a dev server such as Vite or as plain scripts. For minified production bundles, export the suite and run Vitest against your source. Visual baselines are per machine, since fonts and GPU rendering differ. Generated tests are only as good as the model that wrote them, so review them before relying on them.
- **Devices and SEO** see the page as this browser does. Devices emulates screen size, pixel density, touch and user agent in Chromium; it isn't a real iPhone or Safari. The SEO analyser checks up to 25 internal links per run and doesn't crawl the rest of the site.
- **No built-in auto-update yet.** `electron-updater` can be added once release hosting is set up.
