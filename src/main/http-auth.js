// "Sign in" dialog for sites and proxies that use HTTP authentication (intranets,
// routers, staging servers). Electron cancels these unless the app asks, so the page
// just fails; Cove asks the way Chrome does. One dialog per server and realm: a page
// loading many protected files at once gets a single prompt.
const path = require('path');
const { app, BrowserWindow } = require('electron');

const pending = new Map(); // `${proxy}|${host}:${port}|${realm}` -> Promise<{username, password} | null>

function ask(parent, authInfo, url) {
  return new Promise((resolve) => {
    const win = new BrowserWindow({
      parent: parent || undefined, modal: !!parent, width: 440, height: 300, resizable: false,
      minimizable: false, maximizable: false, autoHideMenuBar: true, show: false, title: 'Sign in',
      webPreferences: { preload: path.join(__dirname, 'prompt-preload.js'), sandbox: true, contextIsolation: true },
    });
    let done = false;
    const finish = (v) => {
      if (done) return;
      done = true;
      let cred = null;
      try { const o = v ? JSON.parse(v) : null; if (o && typeof o.username === 'string') cred = { username: o.username, password: String(o.password || '') }; } catch { /* cancelled */ }
      resolve(cred);
      if (!win.isDestroyed()) win.destroy();
    };
    win.__promptFinish = finish; // shared with prompt() (legacy.js 'prompt:done')
    let origin = `${authInfo.host}${authInfo.port && ![80, 443].includes(authInfo.port) ? `:${authInfo.port}` : ''}`;
    let secure = true;
    try { const u = new URL(url); if (!authInfo.isProxy) { origin = u.origin; secure = u.protocol === 'https:'; } } catch { /* keep host */ }
    win.loadFile(path.join(__dirname, '..', 'ui', 'login.html'), {
      query: { origin, proxy: authInfo.isProxy ? '1' : '', secure: secure ? '1' : '', realm: String(authInfo.realm || '').slice(0, 200) },
    });
    win.once('ready-to-show', () => win.show());
    win.on('closed', () => finish(null));
  });
}

function setup({ windowFor }) {
  app.on('login', (event, wc, details, authInfo, callback) => {
    event.preventDefault();
    const key = `${authInfo.isProxy ? 'proxy' : 'site'}|${authInfo.host}:${authInfo.port}|${authInfo.realm}`;
    if (!pending.has(key)) {
      const parent = (wc && !wc.isDestroyed() && windowFor(wc)) || BrowserWindow.getFocusedWindow();
      pending.set(key, ask(parent, authInfo, details.url).finally(() => pending.delete(key)));
    }
    pending.get(key).then((cred) => (cred ? callback(cred.username, cred.password) : callback()));
  });
}

module.exports = { setup };
