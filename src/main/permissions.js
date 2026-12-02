// Site permissions (camera, microphone, location, notifications…): ask once per site.
// Decisions you ask Cove to remember are kept across restarts in normal windows, and
// for the window's lifetime in private ones; "Allow" without remembering lasts until
// Cove closes. Sites read "ask" for anything you haven't decided yet (see
// legacy-preload.js), so they know to request it instead of assuming it's blocked.
const { BrowserWindow, dialog } = require('electron');
const { APP_NAME, SCHEME } = require('./constants');

const AUTO_GRANT = new Set(['fullscreen', 'clipboard-sanitized-write', 'pointerLock', 'window-management', 'mediaKeySystem']);
const LABEL = {
  media: 'use your camera and/or microphone',
  geolocation: 'know your location',
  notifications: 'show notifications',
  midi: 'use your MIDI devices',
  midiSysex: 'get full control of your MIDI devices',
  'clipboard-read': 'see text and images copied to the clipboard',
  'display-capture': 'capture your screen',
  openExternal: 'open an external application',
  idleDetection: 'know when you are actively using this device',
  'speaker-selection': 'choose audio output devices',
  'storage-access': 'use cookies and site data in this context',
  'top-level-storage-access': 'use cookies and site data',
};
// Permissions a site can ask for (and so may be "ask" rather than "denied").
const ASKABLE = new Set(['media', 'geolocation', 'notifications', 'clipboard-read', 'midi']);

let store = null;
const sessions = new WeakMap(); // session -> { persist, decided: Map }

const originOf = (url) => { try { return new URL(url).origin; } catch { return url || ''; } };
const hostOf = (url) => { try { return new URL(url).host; } catch { return url || ''; } };

function stateFor(ses) {
  let s = sessions.get(ses);
  if (!s) { s = { persist: false, decided: new Map() }; sessions.set(ses, s); }
  return s;
}

function decision(ses, origin, permission) {
  const s = stateFor(ses);
  const key = `${origin}|${permission}`;
  if (s.decided.has(key)) return s.decided.get(key);
  if (s.persist) {
    const saved = (store.get('sitePermissions') || {})[key];
    if (typeof saved === 'boolean') return saved;
  }
  return undefined;
}

function decide(ses, origin, permission, allow, remember) {
  const s = stateFor(ses);
  const key = `${origin}|${permission}`;
  s.decided.set(key, allow);
  if (remember && s.persist) store.set('sitePermissions', { ...(store.get('sitePermissions') || {}), [key]: allow });
}

// { media: 'granted' | 'denied' | 'prompt', ... } for one origin.
function states(ses, origin) {
  const out = {};
  for (const p of ASKABLE) {
    const d = decision(ses, origin, p);
    out[p] = d === true ? 'granted' : d === false ? 'denied' : 'prompt';
  }
  return out;
}

function attach(ses, { persist, windowFor, displayCapture = async () => false }) {
  stateFor(ses).persist = !!persist;
  const hooks = { displayCapture };

  ses.setPermissionRequestHandler(async (wc, permission, callback, details) => {
    if (AUTO_GRANT.has(permission)) return callback(true);
    const url = details.requestingUrl || '';
    if (url.startsWith('chrome-extension://')) return callback(true);
    const origin = originOf(url);
    if (origin.startsWith(`${SCHEME}://`)) return callback(false);
    // Screen sharing: the picker (screen-share.js) is the question, every time.
    if (permission === 'display-capture') return callback(await hooks.displayCapture(wc, details));
    const known = decision(ses, origin, permission);
    if (known !== undefined) return callback(known);
    const win = (wc && windowFor(wc)) || BrowserWindow.getFocusedWindow();
    const what = LABEL[permission] || `use "${permission}"`;
    const extra = permission === 'openExternal' && details.externalURL ? `\n\n${details.externalURL}` : '';
    const opts = {
      type: 'question',
      buttons: ['Allow', 'Block'],
      defaultId: 1,
      cancelId: 1,
      title: APP_NAME,
      message: `${hostOf(url)} wants to ${what}.${extra}`,
      checkboxLabel: 'Remember my decision for this site',
      checkboxChecked: true,
      noLink: true,
    };
    const { response, checkboxChecked } = win ? await dialog.showMessageBox(win, opts) : await dialog.showMessageBox(opts);
    const allow = response === 0;
    // External apps are asked about every time unless remembered; everything else
    // keeps its answer at least until Cove closes.
    if (checkboxChecked || permission !== 'openExternal') decide(ses, origin, permission, allow, checkboxChecked);
    callback(allow);
  });

  ses.setPermissionCheckHandler((_wc, permission, requestingOrigin) => {
    if (AUTO_GRANT.has(permission)) return true;
    if ((requestingOrigin || '').startsWith('chrome-extension://')) return true;
    // (Checks get "https://site/" with a slash; decisions are keyed by "https://site".)
    return decision(ses, originOf(requestingOrigin), permission) === true;
  });
}

const NAMES = {
  media: 'Camera and microphone', geolocation: 'Location', notifications: 'Notifications', 'clipboard-read': 'Clipboard',
  midi: 'MIDI devices', midiSysex: 'MIDI devices (full control)', openExternal: 'Open external apps', 'display-capture': 'Screen capture',
  idleDetection: 'Idle detection', 'speaker-selection': 'Audio output', 'storage-access': 'Embedded cookies', 'top-level-storage-access': 'Cookies',
};

// Decisions for one origin: [{ permission, name, allow }].
function list(ses, origin) {
  const s = stateFor(ses);
  const out = new Map();
  if (s.persist) {
    for (const [key, allow] of Object.entries(store.get('sitePermissions') || {})) {
      const [o, permission] = key.split('|');
      if (o === origin && typeof allow === 'boolean') out.set(permission, allow);
    }
  }
  for (const [key, allow] of s.decided) {
    const [o, permission] = key.split('|');
    if (o === origin) out.set(permission, allow);
  }
  return [...out].map(([permission, allow]) => ({ permission, name: NAMES[permission] || permission, allow }));
}

// Forget one site's decisions, so it asks again.
function resetOrigin(ses, origin) {
  const s = stateFor(ses);
  for (const key of [...s.decided.keys()]) if (key.startsWith(`${origin}|`)) s.decided.delete(key);
  if (s.persist) {
    const saved = { ...(store.get('sitePermissions') || {}) };
    for (const key of Object.keys(saved)) if (key.startsWith(`${origin}|`)) delete saved[key];
    store.set('sitePermissions', saved);
  }
}

module.exports = {
  init(s) { store = s; },
  attach,
  states,
  list,
  resetOrigin,
  // Forget every remembered site permission (Settings → clear all data).
  reset(ses) {
    stateFor(ses).decided.clear();
    if (stateFor(ses).persist) store.set('sitePermissions', {});
  },
};
