// Local development workspace for the Developer Hub: serve a folder on
// 127.0.0.1 with live reload, browse/edit its files, and run its package.json
// scripts. One workspace per Developer Hub (browser window).
const fs = require('fs');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const { dialog, BrowserWindow } = require('electron');

const IGNORE = new Set(['node_modules', '.git', '.next', '.nuxt', 'dist', 'build', '.cache', '.svelte-kit', 'coverage', '__pycache__', '.venv']);
const MIME = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2',
  '.ttf': 'font/ttf', '.txt': 'text/plain; charset=utf-8', '.md': 'text/markdown; charset=utf-8', '.wasm': 'application/wasm', '.map': 'application/json',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.mp3': 'audio/mpeg', '.xml': 'application/xml', '.pdf': 'application/pdf',
};
const LIVE_PATH = '/__convertium_live';
const LIVE_SNIPPET = `<script>(()=>{try{const es=new EventSource('${LIVE_PATH}');es.onmessage=(e)=>{if(e.data==='reload')location.reload()}}catch(e){}})()</script>`;

let store = null;
const spaces = new Map(); // hub -> workspace

function inside(root, rel) {
  const p = path.resolve(root, `.${path.sep}${rel || ''}`);
  if (p !== root && !p.startsWith(root + path.sep)) throw new Error('Path is outside the workspace');
  return p;
}

function tree(root) {
  const out = [];
  const walk = (dir, depth) => {
    if (out.length > 3000 || depth > 12) return;
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    entries.sort((a, b) => (b.isDirectory() - a.isDirectory()) || a.name.localeCompare(b.name));
    for (const e of entries) {
      if (e.name.startsWith('.') && e.name !== '.env.example') continue;
      if (IGNORE.has(e.name)) continue;
      const full = path.join(dir, e.name);
      const rel = path.relative(root, full).split(path.sep).join('/');
      out.push({ path: rel, name: e.name, dir: e.isDirectory(), depth });
      if (e.isDirectory()) walk(full, depth + 1);
    }
  };
  walk(root, 0);
  return out;
}

function scripts(root) {
  try { return JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).scripts || {}; } catch { return {}; }
}

function startServer(ws) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const url = new URL(req.url, 'http://localhost');
      if (url.pathname === LIVE_PATH) {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
        res.write('retry: 1000\n\n');
        ws.clients.add(res);
        req.on('close', () => ws.clients.delete(res));
        return;
      }
      let file;
      try { file = inside(ws.root, decodeURIComponent(url.pathname)); } catch { res.writeHead(403).end('Forbidden'); return; }
      fs.stat(file, (err, st) => {
        if (!err && st.isDirectory()) { file = path.join(file, 'index.html'); }
        fs.readFile(file, (err2, buf) => {
          if (err2) {
            res.writeHead(404, { 'content-type': 'text/html; charset=utf-8' });
            res.end(`<h1>404</h1><p>${url.pathname} not found in workspace.</p>${LIVE_SNIPPET}`);
            return;
          }
          const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
          let body = buf;
          if (type.startsWith('text/html')) {
            const html = buf.toString('utf8');
            body = Buffer.from(/<\/body>/i.test(html) ? html.replace(/<\/body>/i, `${LIVE_SNIPPET}</body>`) : html + LIVE_SNIPPET);
          }
          res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store', 'access-control-allow-origin': '*' });
          res.end(body);
        });
      });
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

function notifyChange(ws, file) {
  clearTimeout(ws.reloadTimer);
  ws.reloadTimer = setTimeout(() => {
    for (const c of ws.clients) c.write('data: reload\n\n');
    ws.hub.send('hub:ws', { type: 'changed', file });
  }, 150);
}

module.exports = {
  init(s) { store = s; },

  async open(hub, dir) {
    if (!dir) {
      const parent = BrowserWindow.fromWebContents(hub.view.webContents) || undefined;
      const r = await dialog.showOpenDialog(parent, { title: 'Open workspace folder', properties: ['openDirectory'] });
      if (r.canceled || !r.filePaths[0]) return null;
      dir = r.filePaths[0];
    }
    if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw new Error('Folder not found');
    this.close(hub);
    const ws = { hub, root: path.resolve(dir), clients: new Set(), procs: new Map(), reloadTimer: null };
    ws.server = await startServer(ws);
    ws.port = ws.server.address().port;
    try {
      ws.watcher = fs.watch(ws.root, { recursive: true }, (_evt, file) => {
        if (!file) return;
        const top = String(file).split(/[\\/]/)[0];
        if (IGNORE.has(top) || top.startsWith('.')) return;
        notifyChange(ws, String(file));
      });
    } catch { /* recursive watch unsupported: live reload off */ }
    spaces.set(hub, ws);
    const recent = [ws.root, ...(store.get('recentWorkspaces') || []).filter((p) => p !== ws.root)].slice(0, 8);
    store.set('recentWorkspaces', recent);
    return this.state(hub);
  },

  state(hub) {
    const ws = spaces.get(hub);
    if (!ws) return { open: false, recent: (store.get('recentWorkspaces') || []).filter((p) => fs.existsSync(p)) };
    return {
      open: true, root: ws.root, name: path.basename(ws.root), url: `http://127.0.0.1:${ws.port}/`,
      liveReload: !!ws.watcher, files: tree(ws.root), scripts: scripts(ws.root), running: [...ws.procs.keys()],
    };
  },

  close(hub) {
    const ws = spaces.get(hub);
    if (!ws) return { open: false };
    for (const name of ws.procs.keys()) this.stop(hub, name);
    for (const c of ws.clients) c.end();
    ws.watcher?.close();
    ws.server.close();
    spaces.delete(hub);
    return this.state(hub);
  },

  read(hub, rel) {
    const ws = spaces.get(hub);
    if (!ws) throw new Error('No workspace open');
    const file = inside(ws.root, rel);
    const st = fs.statSync(file);
    if (st.size > 2 * 1024 * 1024) throw new Error('File is larger than 2 MB');
    const buf = fs.readFileSync(file);
    if (buf.includes(0)) throw new Error('Binary file');
    return buf.toString('utf8');
  },

  write(hub, rel, text) {
    const ws = spaces.get(hub);
    if (!ws) throw new Error('No workspace open');
    fs.writeFileSync(inside(ws.root, rel), String(text));
    return true;
  },

  // Run a package.json script; output streams to the hub as 'hub:ws' events.
  run(hub, name) {
    const ws = spaces.get(hub);
    if (!ws) throw new Error('No workspace open');
    if (!scripts(ws.root)[name]) throw new Error(`No script "${name}" in package.json`);
    if (ws.procs.has(name)) return true;
    const env = { ...process.env, FORCE_COLOR: '0' };
    delete env.ELECTRON_RUN_AS_NODE;
    const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    const child = spawn(npm, ['run', name], { cwd: ws.root, env, shell: process.platform === 'win32', detached: process.platform !== 'win32' });
    ws.procs.set(name, child);
    const out = (data) => {
      const text = data.toString();
      hub.send('hub:ws', { type: 'output', name, text });
      const m = /(https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]):\d+[^\s'"]*)/.exec(text.replace(/\x1b\[[0-9;]*m/g, ''));
      if (m) hub.send('hub:ws', { type: 'url', name, url: m[1].replace('0.0.0.0', 'localhost') });
    };
    child.stdout.on('data', out);
    child.stderr.on('data', out);
    child.on('error', (err) => hub.send('hub:ws', { type: 'output', name, text: `\n[failed to start: ${err.message}]\n` }));
    child.on('exit', (code) => {
      ws.procs.delete(name);
      hub.send('hub:ws', { type: 'exit', name, code });
    });
    hub.send('hub:ws', { type: 'output', name, text: `$ npm run ${name}\n` });
    return true;
  },

  stop(hub, name) {
    const ws = spaces.get(hub);
    const child = ws?.procs.get(name);
    if (!child) return false;
    if (process.platform === 'win32') spawn('taskkill', ['/pid', String(child.pid), '/T', '/F']);
    else { try { process.kill(-child.pid, 'SIGTERM'); } catch { child.kill('SIGTERM'); } }
    return true;
  },

  closeAll() { for (const hub of [...spaces.keys()]) this.close(hub); },
};
