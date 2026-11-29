// Extensions that don't come from the Chrome Web Store: .crx / .zip files and
// unpacked folders. This is how older extensions (including Manifest V2 ones the
// Web Store no longer offers) are installed. They're remembered and reloaded at startup.
const fs = require('fs');
const path = require('path');
const { app, dialog } = require('electron');
const AdmZip = require('adm-zip');

let store = null;
const dir = () => path.join(app.getPath('userData'), 'LocalExtensions');

const list = () => store.get('localExtensions') || [];
const save = (l) => store.set('localExtensions', l);

// .crx = "Cr24" header + zip. Supports CRX2 and CRX3.
function crxZip(buf) {
  if (buf.subarray(0, 4).toString() !== 'Cr24') return buf; // plain zip
  const version = buf.readUInt32LE(4);
  if (version === 3) return buf.subarray(12 + buf.readUInt32LE(8));
  if (version === 2) return buf.subarray(16 + buf.readUInt32LE(8) + buf.readUInt32LE(12));
  throw new Error(`Unsupported CRX version ${version}`);
}

// Some zips wrap everything in one top-level folder: find the manifest.
function manifestRoot(root) {
  if (fs.existsSync(path.join(root, 'manifest.json'))) return root;
  const subs = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory());
  for (const d of subs) if (fs.existsSync(path.join(root, d.name, 'manifest.json'))) return path.join(root, d.name);
  throw new Error('No manifest.json found in this extension');
}

async function load(ses, extPath) {
  const exts = ses.extensions || ses;
  return exts.loadExtension(extPath, { allowFileAccess: true });
}

module.exports = {
  init(s) { store = s; },

  async loadAll(ses) {
    const keep = [];
    for (const item of list()) {
      if (!fs.existsSync(path.join(item.path, 'manifest.json'))) continue; // folder removed
      try { await load(ses, item.path); keep.push(item); } catch (err) { console.error(`Failed to load extension ${item.path}:`, err.message); keep.push(item); }
    }
    if (keep.length !== list().length) save(keep);
  },

  async installFromFile(ses, win) {
    const r = await dialog.showOpenDialog(win || undefined, {
      title: 'Install extension from file',
      properties: ['openFile'],
      filters: [{ name: 'Chrome extension', extensions: ['crx', 'zip'] }],
    });
    if (r.canceled || !r.filePaths[0]) return null;
    const buf = fs.readFileSync(r.filePaths[0]);
    const base = path.basename(r.filePaths[0]).replace(/\.(crx|zip)$/i, '').replace(/[^\w.-]+/g, '_').slice(0, 60);
    const target = path.join(dir(), `${base}-${Date.now().toString(36)}`);
    fs.mkdirSync(target, { recursive: true });
    try {
      new AdmZip(crxZip(buf)).extractAllTo(target, true);
      const root = manifestRoot(target);
      const ext = await load(ses, root);
      save([...list(), { path: root, source: 'file', id: ext.id }]);
      return { id: ext.id, name: ext.name, version: ext.version, manifestVersion: ext.manifest.manifest_version };
    } catch (err) {
      fs.rmSync(target, { recursive: true, force: true });
      throw new Error(`Could not install: ${err.message}`);
    }
  },

  async loadUnpacked(ses, win) {
    const r = await dialog.showOpenDialog(win || undefined, { title: 'Load unpacked extension (folder with manifest.json)', properties: ['openDirectory'] });
    if (r.canceled || !r.filePaths[0]) return null;
    const root = manifestRoot(r.filePaths[0]);
    const ext = await load(ses, root);
    save([...list().filter((x) => x.path !== root), { path: root, source: 'unpacked', id: ext.id }]);
    return { id: ext.id, name: ext.name, version: ext.version, manifestVersion: ext.manifest.manifest_version };
  },

  // Called when an extension is removed: forget it, and delete files we extracted.
  forgetPath(extPath) {
    const item = list().find((x) => x.path === extPath);
    if (!item) return false;
    save(list().filter((x) => x !== item));
    if (item.source === 'file' && item.path.startsWith(dir())) {
      const top = path.join(dir(), path.relative(dir(), item.path).split(path.sep)[0]);
      fs.rmSync(top, { recursive: true, force: true });
    }
    return true;
  },

  isLocal: (extPath) => list().some((x) => x.path === extPath),
  crxZip, // exported for tests
};
