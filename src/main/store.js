// Tiny JSON-backed persistent store (settings, bookmarks, history, session).
const fs = require('fs');
const path = require('path');
const { app } = require('electron');
const { DATA_FILE, LEGACY } = require('./constants');

const DEFAULTS = {
  searchEngine: 'google',
  homepage: 'cove://newtab/',
  theme: 'system', // system | light | dark
  startup: 'newtab', // newtab | restore
  showBookmarksBar: true,
  bookmarks: [],
  history: [],
  session: [], // [[url, url, ...], ...] one array per window
  // Performance
  efficiencyMode: 'auto', // auto (on for low-end devices) | on | off
  sleepAfter: 'auto', // minutes of inactivity before a background tab sleeps: auto | 5 | 15 | 30 | 60 | never
  hardwareAcceleration: true,
  reduceMotion: false,
  // Compatibility
  backspaceBack: false, // legacy: Backspace navigates back
  siteCompat: {}, // host -> user-agent profile id (see legacy.js)
  sitePermissions: {}, // `${origin}|${permission}` -> true (allow) / false (block), see permissions.js
  localExtensions: [], // [{ path, source: 'unpacked' | 'file' }] extensions not from the Web Store
  // AI assistant (API key is stored encrypted, see ai.js)
  ai: { provider: 'anthropic', baseUrl: '', model: '', apiKeyEnc: '' },
};

const SETTING_KEYS = new Set([
  'searchEngine', 'homepage', 'theme', 'startup', 'showBookmarksBar',
  'efficiencyMode', 'sleepAfter', 'hardwareAcceleration', 'reduceMotion', 'backspaceBack',
]);
const MAX_HISTORY = 5000;

class Store {
  constructor() {
    this.file = path.join(app.getPath('userData'), DATA_FILE);
    this.data = { ...DEFAULTS };
    // Data saved before the rename: take over the old file and its convertium:// addresses.
    const legacyFile = path.join(app.getPath('userData'), LEGACY.dataFile);
    try { if (!fs.existsSync(this.file) && fs.existsSync(legacyFile)) fs.renameSync(legacyFile, this.file); } catch { /* read-only profile */ }
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8').replace(/convertium:\/\//g, 'cove://'));
      this.data = { ...DEFAULTS, ...raw };
    } catch {
      /* first run or corrupt file: use defaults */
    }
    if (this.data.homepage === 'cove://newtab') this.data.homepage = DEFAULTS.homepage; // pre-1.1 value
    this.timer = null;
    this.listeners = new Set();
  }

  get(key) {
    return this.data[key];
  }

  set(key, value) {
    this.data[key] = value;
    this.changed(key);
  }

  settings() {
    const out = {};
    for (const k of SETTING_KEYS) out[k] = this.data[k];
    return out;
  }

  setSetting(key, value) {
    if (!SETTING_KEYS.has(key)) return false;
    if (typeof DEFAULTS[key] === 'boolean') value = value === true || value === 'true';
    else value = String(value);
    this.set(key, value);
    return true;
  }

  onChange(fn) {
    this.listeners.add(fn);
  }

  changed(key) {
    for (const fn of this.listeners) fn(key);
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), 400);
  }

  flush() {
    clearTimeout(this.timer);
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = this.file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(this.data));
      fs.renameSync(tmp, this.file);
    } catch (err) {
      console.error('Failed to save data:', err);
    }
  }

  // ---- bookmarks ----
  isBookmarked(url) {
    return this.data.bookmarks.some((b) => b.url === url);
  }

  toggleBookmark(url, title, favicon) {
    if (!url || url.startsWith('cove://')) return false;
    if (this.isBookmarked(url)) {
      this.removeBookmark(url);
      return false;
    }
    this.set('bookmarks', [...this.data.bookmarks, { url, title: title || url, favicon: favicon || null, added: Date.now() }]);
    return true;
  }

  removeBookmark(url) {
    this.set('bookmarks', this.data.bookmarks.filter((b) => b.url !== url));
  }

  // ---- history ----
  addHistory(url, title) {
    if (!/^https?:/i.test(url)) return;
    const h = this.data.history;
    const last = h[h.length - 1];
    if (last && last.url === url) {
      last.title = title || last.title;
      last.time = Date.now();
    } else {
      h.push({ url, title: title || url, time: Date.now() });
      if (h.length > MAX_HISTORY) h.splice(0, h.length - MAX_HISTORY);
    }
    this.changed('history');
  }

  updateHistoryTitle(url, title) {
    const h = this.data.history;
    for (let i = h.length - 1; i >= Math.max(0, h.length - 20); i--) {
      if (h[i].url === url) {
        h[i].title = title;
        this.changed('history');
        return;
      }
    }
  }

  clearHistory() {
    this.set('history', []);
  }
}

module.exports = { Store };
