// Legacy web compatibility preload, injected into every web page frame.
// Adds old browser features that Electron/modern Chromium lack:
//   window.prompt()          (Electron doesn't implement it)
//   window.showModalDialog() (removed from Chromium in 2015)
//   attachEvent/detachEvent  (IE-only API, enabled in IE 11 compatibility mode)
//   Backspace = Back         (optional, old browser behaviour)
// and fills two gaps Electron leaves for modern sites:
//   permission states        "ask" (not "denied") for anything you haven't decided
//   passkey requests         a window with Cancel, instead of waiting forever
const { contextBridge, ipcRenderer } = require('electron');

const proto = typeof location !== 'undefined' ? location.protocol : '';
if (proto === 'http:' || proto === 'https:' || proto === 'file:') {
  let info = {};
  try { info = ipcRenderer.sendSync('legacy:site-info', location.href) || {}; } catch { /* ignore */ }

  if (!info.off) install(info);
}

function install(info) {
  contextBridge.exposeInMainWorld('__cvLegacy', {
    prompt: (message, def) => ipcRenderer.sendSync('legacy:prompt', String(message), String(def)),
    modal: (url, args, features) => ipcRenderer.sendSync('legacy:modal', url, args, features),
    setReturn: (value) => ipcRenderer.send('legacy:dialog-return', value),
    permState: (name) => ipcRenderer.invoke('legacy:perm-state', String(name)),
    passkeyStart: (ticket, kind) => ipcRenderer.invoke('legacy:passkey-start', Number(ticket), String(kind)),
    passkeyEnd: (ticket) => ipcRenderer.send('legacy:passkey-end', Number(ticket)),
  });

  contextBridge.executeInMainWorld({
    args: [info],
    func: (info) => {
      const bridge = window.__cvLegacy;
      try { delete window.__cvLegacy; } catch { /* non-configurable */ }

      window.prompt = function prompt(message = '', defaultValue = '') {
        const v = bridge.prompt(message === undefined ? '' : message, defaultValue === undefined ? '' : defaultValue);
        return v === undefined ? null : v;
      };

      if (typeof window.showModalDialog !== 'function') {
        window.showModalDialog = function showModalDialog(url, args, features) {
          let safeArgs = null;
          try { safeArgs = JSON.parse(JSON.stringify(args === undefined ? null : args)); } catch { /* not cloneable */ }
          const v = bridge.modal(new URL(String(url), location.href).href, safeArgs, String(features || ''));
          return v === null ? undefined : v;
        };
      }

      // Permissions. Electron can only answer "granted" or "denied", so a site would
      // read "denied" for anything you haven't been asked about yet and never ask
      // (Meet: "camera blocked", Gmail: no notification offer). Report "ask" for
      // those; Cove does show a prompt when the site requests it.
      const perms = info.perms || {};
      const NAMES = { camera: 'media', microphone: 'media', notifications: 'notifications', push: 'notifications', geolocation: 'geolocation', 'clipboard-read': 'clipboard-read', midi: 'midi' };
      if (window.Permissions && Permissions.prototype.query) {
        const query = Permissions.prototype.query;
        Permissions.prototype.query = function (descriptor) {
          return query.call(this, descriptor).then(async (status) => {
            const key = NAMES[descriptor && descriptor.name];
            if (key && status.state === 'denied' && (await bridge.permState(key).catch(() => null)) === 'prompt') {
              try { Object.defineProperty(status, 'state', { configurable: true, get: () => 'prompt' }); } catch { /* keep */ }
            }
            return status;
          });
        };
      }
      if (window.Notification) {
        const N = window.Notification;
        const real = Object.getOwnPropertyDescriptor(N, 'permission');
        let undecided = perms.notifications === 'prompt';
        if (real && real.get) {
          Object.defineProperty(N, 'permission', {
            configurable: true, enumerable: true,
            get() { const v = real.get.call(N); return undecided && v === 'denied' ? 'default' : v; },
          });
          const request = N.requestPermission;
          N.requestPermission = function (callback) {
            const p = request.call(N).then((v) => { undecided = false; return v; });
            if (typeof callback === 'function') p.then(callback);
            return p;
          };
        }
      }

      // Passkeys and security keys. Electron has no window for these, so a request
      // would never finish; show one (with Cancel) and honour the site's timeout.
      if (info.passkeyUi && window.CredentialsContainer && window.PublicKeyCredential) {
        const notAllowed = () => new DOMException('The operation either timed out or was not allowed.', 'NotAllowedError');
        for (const kind of ['create', 'get']) {
          const original = CredentialsContainer.prototype[kind];
          CredentialsContainer.prototype[kind] = function (options) {
            if (!options || !options.publicKey || options.mediation === 'conditional') return original.call(this, options);
            const outer = options.signal;
            if (outer && outer.aborted) return original.call(this, options);
            const controller = new AbortController();
            let ours = false; // aborted by Cancel or timeout (not by the page)
            const stop = () => { if (!controller.signal.aborted) { ours = true; controller.abort(); } };
            if (outer) outer.addEventListener('abort', () => controller.abort(outer.reason), { once: true });
            const ticket = Math.floor(Math.random() * 2 ** 31); // unique across this page's frames
            const ms = Number(options.publicKey.timeout) > 0 ? Math.min(Number(options.publicKey.timeout), 600000) : 300000;
            const timer = setTimeout(stop, ms);
            bridge.passkeyStart(ticket, kind).then((r) => { if (r === 'cancel') stop(); }, () => {});
            return original.call(this, { ...options, signal: controller.signal }).then(
              (v) => v,
              (e) => { throw ours ? notAllowed() : e; },
            ).finally(() => { clearTimeout(timer); bridge.passkeyEnd(ticket); });
          };
        }
        // Passkey suggestions in sign-in fields need browser UI Cove doesn't have yet.
        PublicKeyCredential.isConditionalMediationAvailable = () => Promise.resolve(false);
      }

      if (info.isDialog) {
        // showModalDialog() page: report window.returnValue whenever it is set.
        window.dialogArguments = info.dialogArguments;
        let rv;
        Object.defineProperty(window, 'returnValue', {
          configurable: true,
          get: () => rv,
          set: (v) => {
            rv = v;
            let clone = null;
            try { clone = JSON.parse(JSON.stringify(v === undefined ? null : v)); } catch { /* not cloneable */ }
            bridge.setReturn(clone);
          },
        });
      }

      if (info.ie) {
        // IE-only event API used by very old sites.
        const map = new WeakMap();
        const wrap = (fn) => {
          if (!map.has(fn)) map.set(fn, function (e) { window.event = e; return fn.call(this, e); });
          return map.get(fn);
        };
        const P = EventTarget.prototype;
        if (!P.attachEvent) {
          P.attachEvent = function (name, fn) { this.addEventListener(String(name).replace(/^on/, ''), wrap(fn)); return true; };
          P.detachEvent = function (name, fn) { this.removeEventListener(String(name).replace(/^on/, ''), wrap(fn)); };
        }
        if (!window.ActiveXObject) {
          window.ActiveXObject = function (name) {
            if (/xmlhttp/i.test(name)) return new XMLHttpRequest();
            throw new Error(`ActiveX control "${name}" is not supported`);
          };
        }
      }
    },
  });

  if (info.backspace && window.top === window) {
    window.addEventListener('keydown', (e) => {
      if (e.key !== 'Backspace' || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
      const el = document.activeElement;
      const editable = el && (el.isContentEditable || /^(input|textarea|select)$/i.test(el.tagName));
      if (editable) return;
      e.preventDefault();
      ipcRenderer.send('legacy:backspace', e.shiftKey ? 'forward' : 'back');
    }, true);
  }
}
