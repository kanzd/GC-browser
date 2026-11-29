// Legacy web compatibility preload, injected into every web page frame.
// Adds old browser features that Electron/modern Chromium lack:
//   window.prompt()          (Electron doesn't implement it)
//   window.showModalDialog() (removed from Chromium in 2015)
//   attachEvent/detachEvent  (IE-only API, enabled in IE 11 compatibility mode)
//   Backspace = Back         (optional, old browser behaviour)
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
