// Chrome extension support: chrome.* APIs (electron-chrome-extensions) and
// installing/updating from the Chrome Web Store (electron-chrome-web-store).
// Extensions run in the normal (default) session only, never in private windows.
const path = require('path');
const fs = require('fs');
const { dialog, BrowserWindow } = require('electron');
const { ElectronChromeExtensions } = require('electron-chrome-extensions');
const { installChromeWebStore, uninstallExtension } = require('electron-chrome-web-store');
const { APP_NAME } = require('./constants');
const compat = require('./extension-compat');
const localExt = require('./local-extensions');

const PERMISSION_TEXT = {
  tabs: 'Read your browsing history',
  history: 'Read and change your browsing history',
  bookmarks: 'Read and change your bookmarks',
  cookies: 'Read and change cookies',
  downloads: 'Manage your downloads',
  webRequest: 'Observe network requests',
  declarativeNetRequest: 'Block content on any page',
  clipboardRead: 'Read data you copy and paste',
  clipboardWrite: 'Modify data you copy and paste',
  notifications: 'Display notifications',
  geolocation: 'Detect your physical location',
  management: 'Manage your apps, extensions, and themes',
  nativeMessaging: 'Communicate with cooperating native applications',
  privacy: 'Change your privacy-related settings',
  proxy: 'Read and change proxy settings',
};

function describePermissions(manifest) {
  const lines = new Set();
  const hosts = [...(manifest.host_permissions || []), ...(manifest.permissions || []).filter((p) => p.includes('://') || p === '<all_urls>')];
  for (const cs of manifest.content_scripts || []) hosts.push(...(cs.matches || []));
  if (hosts.some((h) => h === '<all_urls>' || h.startsWith('*://*/') || h.startsWith('http://*/') || h.startsWith('https://*/'))) {
    lines.add('Read and change all your data on all websites');
  } else if (hosts.length) {
    const sites = [...new Set(hosts.map((h) => h.replace(/^\*?:?\/\//, '').replace(/^[a-z*]+:\/\//, '').split('/')[0]))].slice(0, 4);
    lines.add(`Read and change your data on ${sites.join(', ')}`);
  }
  for (const p of manifest.permissions || []) if (PERMISSION_TEXT[p]) lines.add(PERMISSION_TEXT[p]);
  return [...lines];
}

async function setupExtensions(ses, impl, compatDeps = {}) {
  // Fills in Chrome APIs Electron lacks. Must come before ElectronChromeExtensions,
  // which freezes the `chrome` object in extension contexts.
  compat.setupExtensionCompat(ses, compatDeps);
  const extensions = new ElectronChromeExtensions({ session: ses, ...impl });
  ElectronChromeExtensions.handleCRXProtocol(ses);

  try {
    await installChromeWebStore({
      session: ses,
      autoUpdate: true,
      async beforeInstall({ localizedName, manifest, browserWindow }) {
        const perms = describePermissions(manifest);
        const opts = {
          type: 'question',
          title: APP_NAME,
          buttons: ['Add extension', 'Cancel'],
          defaultId: 0,
          cancelId: 1,
          message: `Add "${localizedName}"?`,
          detail: perms.length ? `It can:\n• ${perms.join('\n• ')}` : 'This extension requires no special permissions.',
          noLink: true,
        };
        const win = browserWindow || BrowserWindow.getFocusedWindow();
        const { response } = win ? await dialog.showMessageBox(win, opts) : await dialog.showMessageBox(opts);
        return { action: response === 0 ? 'allow' : 'deny' };
      },
    });
  } catch (err) {
    console.error('Chrome Web Store support failed to initialise:', err);
  }

  const sessionExtensions = ses.extensions || ses;

  return {
    extensions,
    list() {
      return sessionExtensions.getAllExtensions().map((e) => ({
        id: e.id,
        name: e.name,
        version: e.version,
        description: e.manifest.description || '',
        hasOptions: !!(e.manifest.options_page || e.manifest.options_ui?.page),
        hasSidePanel: compat.hasSidePanel(e),
        manifestVersion: e.manifest.manifest_version,
        local: localExt.isLocal(e.path),
        optionsUrl: e.manifest.options_ui?.page || e.manifest.options_page
          ? `chrome-extension://${e.id}/${e.manifest.options_ui?.page || e.manifest.options_page}`
          : null,
      }));
    },
    icon(id) {
      const ext = id && sessionExtensions.getExtension(id);
      const icons = ext?.manifest.icons;
      if (!icons) return null;
      const size = Object.keys(icons).map(Number).sort((a, b) => b - a)[0];
      const file = path.normalize(path.join(ext.path, icons[size]));
      return file.startsWith(path.normalize(ext.path)) && fs.existsSync(file) ? file : null;
    },
    async remove(id) {
      if (!id) return;
      compat.forget(id);
      const found = sessionExtensions.getExtension(id);
      if (found && localExt.forgetPath(found.path)) { sessionExtensions.removeExtension(id); return; }
      try {
        await uninstallExtension(id, { session: ses });
      } catch {
        sessionExtensions.removeExtension(id); // unpacked / non-store extension
      }
    },
  };
}

module.exports = { setupExtensions, openSidePanel: (id) => compat.openSidePanel(id) };
