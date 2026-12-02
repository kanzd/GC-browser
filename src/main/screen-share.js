// Screen sharing (getDisplayMedia: Meet, Teams, Zoom, Slack…). Electron refuses these
// requests unless the app picks a source, so Cove shows a picker: a screen, a window,
// or this tab. On Linux Wayland the desktop's own picker asks instead.
const path = require('path');
const { BrowserWindow, desktopCapturer, ipcMain, webContents: WebContents } = require('electron');

const isWin = process.platform === 'win32';
const isWayland = process.platform === 'linux' && (process.env.XDG_SESSION_TYPE === 'wayland' || !!process.env.WAYLAND_DISPLAY);
const hostOf = (url) => { try { return new URL(url).host; } catch { return ''; } };

ipcMain.on('share:done', (event, choice) => {
  BrowserWindow.fromWebContents(event.sender)?.__shareFinish?.(choice);
});

function showPicker(parent, init) {
  return new Promise((resolve) => {
    const win = new BrowserWindow({
      parent: parent || undefined, modal: !!parent, width: 760, height: 560, minWidth: 520, minHeight: 420,
      minimizable: false, maximizable: false, autoHideMenuBar: true, show: false, title: 'Share your screen',
      webPreferences: { preload: path.join(__dirname, 'share-preload.js'), sandbox: true, contextIsolation: true },
    });
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v || null); if (!win.isDestroyed()) win.destroy(); } };
    win.__shareFinish = finish;
    win.webContents.once('did-finish-load', () => win.webContents.send('share:init', init));
    win.loadFile(path.join(__dirname, '..', 'ui', 'share.html'));
    win.once('ready-to-show', () => win.show());
    win.on('closed', () => finish(null));
  });
}

// What you picked for a page, waiting for its capture request (by webContents id).
const chosen = new Map();

// Ask which screen, window or tab to share. This is the consent: Electron asks for the
// "display-capture" permission first (permissions.js calls this), then for the
// stream (the handler below uses the same choice). Resolves to a choice or null.
async function pick(wc, { audio, windowFor }) {
  chosen.delete(wc.id);
  const parent = windowFor(wc) || BrowserWindow.getFocusedWindow();
  const sources = await desktopCapturer.getSources({
    types: ['screen', 'window'],
    thumbnailSize: isWayland ? { width: 0, height: 0 } : { width: 320, height: 200 },
  });
  let choice = null;
  if (isWayland && sources.length === 1) {
    // Wayland: the desktop already showed its own picker and returned the choice.
    choice = { kind: 'screen', id: sources[0].id, audio: false };
  } else {
    const own = new Set(BrowserWindow.getAllWindows().map((w) => w.getMediaSourceId()));
    const items = sources
      .filter((s) => !own.has(s.id) || s.id.startsWith('screen:'))
      .map((s) => ({ id: s.id, kind: s.id.startsWith('screen:') ? 'screen' : 'window', name: s.name, thumb: s.thumbnail?.isEmpty() ? null : s.thumbnail?.toDataURL() }));
    choice = await showPicker(parent, {
      host: hostOf(wc.getURL()),
      items,
      tab: { title: wc.getTitle() || hostOf(wc.getURL()) },
      audio: !!audio,
      systemAudio: isWin, // screens can include system audio on Windows only
    });
  }
  if (!choice) return null;
  const source = sources.find((s) => s.id === choice.id) || null;
  if (choice.kind !== 'tab' && !source) return null;
  chosen.set(wc.id, { ...choice, source, at: Date.now() });
  return choice;
}

function streamsFor(choice, request) {
  if (choice.kind === 'tab') {
    const frame = request.frame;
    if (!frame) return null;
    return choice.audio && request.audioRequested ? { video: frame, audio: frame } : { video: frame };
  }
  return choice.audio && request.audioRequested && isWin ? { video: choice.source, audio: 'loopback' } : { video: choice.source };
}

module.exports = {
  // permissions.js: the "display-capture" request. true once you picked something.
  async consent(wc, details, windowFor) {
    const audio = Array.isArray(details?.mediaTypes) && details.mediaTypes.includes('audio');
    return !!(await pick(wc, { audio, windowFor }).catch(() => null));
  },
  attach(ses, { windowFor }) {
    ses.setDisplayMediaRequestHandler((request, callback) => {
      (async () => {
        const wc = request.frame ? WebContents.fromFrame(request.frame) : null;
        if (!wc) return null;
        let choice = chosen.get(wc.id);
        chosen.delete(wc.id);
        if (!choice || Date.now() - choice.at > 60000) {
          await pick(wc, { audio: request.audioRequested, windowFor });
          choice = chosen.get(wc.id);
          chosen.delete(wc.id);
        }
        return choice ? streamsFor(choice, request) : null;
      })().then(
        (streams) => { try { callback(streams); } catch { /* frame gone */ } },
        () => { try { callback(null); } catch { /* frame gone */ } },
      );
    });
  },
};
