// Per-page behaviour shared by tabs and pop-ups: which browser identity a page sees,
// and the "Leave site?" question.
const { app, dialog } = require('electron');

// Per-site identity (compatibility mode, Google sign-in). userAgentFor(url) gives the
// override for a URL, or null for Cove's normal identity.
//
// The identity is set on the page before each load starts, so the request headers
// and navigator.userAgent agree. (Cove deliberately doesn't rewrite headers with
// session.webRequest: any listener there turns off chrome.webRequest for every
// extension, which breaks ad blockers.) Chromium reads the identity when a load
// begins, so a load that needs a different one is restarted with it:
//   - loads Cove starts (address bar, bookmarks, back/forward, reload, restored tabs):
//     set first;
//   - links and scripts heading into an override site: stopped and reloaded;
//   - redirects crossing the boundary in either direction: stopped and reloaded
//     (Chromium aborts if the identity changes mid-redirect).
// Links and form posts leaving such a site are never stopped (a form post can't be
// replayed); at worst that first request still carries the old identity, and the
// page that loads sees the right one.
function trackSiteIdentity(wc, userAgentFor) {
  let current = null; // the page's identity override, or null for Cove's normal one
  const set = (ua) => { if (ua !== current) { wc.setUserAgent(ua || app.userAgentFallback); current = ua; } };
  const restart = (url) => {
    const referrer = wc.getURL();
    setImmediate(() => {
      if (wc.isDestroyed()) return;
      set(userAgentFor(url));
      wc.loadURL(url, /^https?:/.test(referrer) ? { httpReferrer: referrer } : {}).catch(() => {});
    });
  };

  const loadURL = wc.loadURL.bind(wc);
  wc.loadURL = (url, options) => {
    try { set(userAgentFor(String(url))); } catch { /* keep loading */ }
    return loadURL(url, options);
  };

  // (Electron reports a link click as started before asking whether it may go ahead,
  // so compare with the identity the request was sent with, recorded at the start.)
  let sentWith = null;
  // Reloads (Cove's button, or after changing a site's Compatibility Mode).
  for (const name of ['reload', 'reloadIgnoringCache']) {
    const original = wc[name].bind(wc);
    wc[name] = (...args) => {
      try { set(userAgentFor(wc.getURL())); } catch { /* keep going */ }
      return original(...args);
    };
  }

  // Back and forward from Cove's buttons and menus: set the identity for the entry first.
  const history = wc.navigationHistory;
  for (const [name, target] of [
    ['goBack', () => history.getActiveIndex() - 1],
    ['goForward', () => history.getActiveIndex() + 1],
    ['goToIndex', (i) => i],
    ['goToOffset', (n) => history.getActiveIndex() + n],
  ]) {
    const original = history[name].bind(history);
    history[name] = (...args) => {
      try { const e = history.getEntryAtIndex(target(...args)); if (e) set(userAgentFor(e.url)); } catch { /* keep going */ }
      return original(...args);
    };
  }

  wc.on('will-frame-navigate', (details) => {
    if (!details.isMainFrame || details.isSameDocument) return;
    const ua = userAgentFor(details.url);
    if (ua && ua !== sentWith) { details.preventDefault(); restart(details.url); }
  });
  wc.on('will-redirect', (details) => {
    if (!details.isMainFrame || details.isSameDocument) return;
    if (userAgentFor(details.url) === current) return;
    details.preventDefault();
    restart(details.url);
  });
  // Anything else (back/forward, a page opened by another page) gets the right
  // identity for the page itself here; its first request may have had the old one.
  wc.on('did-start-navigation', (details) => {
    if (!details.isMainFrame || details.isSameDocument) return;
    sentWith = current;
    set(userAgentFor(details.url));
  });
  // A page opened by another page (pop-up, new tab) starts without any override, so
  // its first page can show Cove's normal identity even when it needs another. Load
  // it once more if so. (Checked from an isolated world: the page is untouched.)
  let retried = null;
  wc.on('did-navigate', (_e, url) => {
    if (!current || retried === url) return;
    const expected = current;
    wc.executeJavaScriptInIsolatedWorld(1999, [{ code: 'navigator.userAgent' }]).then((seen) => {
      if (wc.isDestroyed() || wc.getURL() !== url || current !== expected || seen === expected) return;
      retried = url;
      loadURL(url).catch(() => {});
    }, () => {});
  });
}

// A page with unsaved work asked to confirm leaving it (reload, a link, the address
// bar). Electron would silently stay on the page, so ask the way Chrome does.
function confirmLeave(wc, windowFor) {
  wc.on('will-prevent-unload', (event) => {
    const win = windowFor(wc);
    const opts = {
      type: 'question', buttons: ['Leave', 'Cancel'], defaultId: 0, cancelId: 1, noLink: true,
      title: 'Leave site?', message: 'Leave site?', detail: 'Changes you made may not be saved.',
    };
    if ((win ? dialog.showMessageBoxSync(win, opts) : dialog.showMessageBoxSync(opts)) === 0) event.preventDefault();
  });
}

module.exports = { trackSiteIdentity, confirmLeave };
