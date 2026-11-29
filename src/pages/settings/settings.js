(async () => {
  const $ = (id) => document.getElementById(id);
  const post = (path) => fetch(path, { method: 'POST' }).then((r) => r.json());
  const save = (key, value) => post(`/api/settings?key=${encodeURIComponent(key)}&value=${encodeURIComponent(value)}`);
  let toastTimer;
  const toast = (msg) => {
    const t = $('toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), 2200);
  };

  const { settings, engines, about, isPrivate } = await (await fetch('/api/settings')).json();
  if (isPrivate) document.body.classList.add('private');

  // Theme
  const seg = $('theme');
  const markTheme = (v) => seg.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.value === v));
  markTheme(settings.theme);
  seg.addEventListener('click', async (e) => {
    const v = e.target.dataset?.value;
    if (!v) return;
    markTheme(v);
    await save('theme', v);
  });

  // Bookmarks bar
  $('showBookmarksBar').checked = settings.showBookmarksBar;
  $('showBookmarksBar').addEventListener('change', (e) => save('showBookmarksBar', e.target.checked));

  // Selects
  for (const [k, name] of Object.entries(engines)) $('searchEngine').append(new Option(name, k));
  const home = $('homepage');
  if (![...home.options].some((o) => o.value === settings.homepage)) home.append(new Option(settings.homepage, settings.homepage));
  for (const key of ['searchEngine', 'startup', 'homepage']) {
    $(key).value = settings[key];
    $(key).addEventListener('change', async (e) => { await save(key, e.target.value); toast('Saved'); });
  }

  // Privacy
  document.querySelectorAll('[data-clear]').forEach((btn) => btn.addEventListener('click', async () => {
    const all = btn.dataset.clear === 'all';
    if (!confirm(all ? 'Clear all browsing data? You will be signed out of most sites.' : 'Clear all browsing history?')) return;
    await post(`/api/clear-data?scope=${all ? 'all' : 'history'}`);
    toast(all ? 'Browsing data cleared' : 'History cleared');
  }));

  $('default-browser').addEventListener('click', async () => {
    const { ok } = await post('/api/default-browser');
    toast(ok ? 'Requested — confirm in your system settings if asked' : 'Your system did not allow this. Use your OS settings instead.');
  });

  // About
  $('version').textContent = `Version ${about.version}`;
  const facts = [
    ['Chromium', about.chromium],
    ['Electron', about.electron],
    ['Protected media (DRM)', about.drm.text, about.drm.available],
    ['Platform', about.platform],
  ];
  for (const [k, v, ok] of facts) {
    const dt = document.createElement('dt');
    dt.textContent = k;
    const dd = document.createElement('dd');
    const span = document.createElement('span');
    span.textContent = v;
    if (ok) span.className = 'ok';
    dd.append(span);
    $('facts').append(dt, dd);
  }
  if (location.hash === '#about') $('about').scrollIntoView();
})();
