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

  const { settings, engines, about, isPrivate, performance, compat, ai } = await (await fetch('/api/settings')).json();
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

  // Performance
  const restart = () => { $('restart-row').hidden = false; };
  $('perf-device').textContent = `Lighter rendering, shared processes and smaller caches. This device: ${performance.memGB} GB RAM, ${performance.cores} CPU cores${performance.lowEnd ? ' (low-end)' : ''} — efficiency mode is ${performance.efficient ? 'on' : 'off'}.`;
  for (const key of ['efficiencyMode', 'sleepAfter']) {
    $(key).value = settings[key];
    $(key).addEventListener('change', async (e) => { await save(key, e.target.value); toast('Saved'); if (key === 'efficiencyMode') restart(); });
  }
  for (const key of ['hardwareAcceleration', 'reduceMotion', 'backspaceBack']) {
    $(key).checked = !!settings[key];
    $(key).addEventListener('change', async (e) => { await save(key, e.target.checked); toast('Saved'); if (key === 'hardwareAcceleration') restart(); });
  }
  $('relaunch').addEventListener('click', () => post('/api/relaunch'));

  // Compatibility: per-site browser identity overrides
  function renderSites(c) {
    const root = $('compat-sites');
    root.textContent = '';
    for (const [host, id] of Object.entries(c.sites)) {
      const row = document.createElement('div');
      row.className = 'site-row';
      const h = document.createElement('span'); h.className = 'host'; h.textContent = host;
      const m = document.createElement('span'); m.className = 'mode'; m.textContent = c.profiles[id] || id;
      const b = document.createElement('button'); b.className = 'btn secondary'; b.textContent = 'Remove';
      b.addEventListener('click', async () => renderSites(await post(`/api/site-compat?host=${encodeURIComponent(host)}&id=`)));
      row.append(h, m, b);
      root.append(row);
    }
  }
  renderSites(compat);

  // AI assistant
  let aiCfg = ai;
  const prov = $('ai-provider');
  for (const [id, p] of Object.entries(ai.providers)) prov.append(new Option(p.name, id));
  function renderAi() {
    const p = aiCfg.providers[aiCfg.provider];
    prov.value = aiCfg.provider;
    $('ai-url').value = aiCfg.baseUrl;
    $('ai-url').placeholder = p.baseUrl || (aiCfg.provider === 'anthropic' ? 'Default (api.anthropic.com)' : 'https://your-server/v1');
    $('ai-url-hint').textContent = p.local ? 'Runs on your computer — nothing leaves this device.' : aiCfg.provider === 'custom' ? 'Any OpenAI-compatible server (vLLM, llama.cpp, LocalAI…).' : 'Leave empty to use the default.';
    $('ai-key-row').hidden = !p.needsKey && aiCfg.provider !== 'custom';
    $('ai-key').value = '';
    $('ai-key').placeholder = aiCfg.hasKey ? '•••••••• (saved)' : p.needsKey ? 'Paste your API key' : 'Optional';
    $('ai-key-clear').hidden = !aiCfg.hasKey;
    $('ai-key-hint').textContent = `Stored encrypted in your ${aiCfg.keyStorage}. Only sent to the provider.`;
    $('ai-model').value = aiCfg.model;
    $('ai-model').placeholder = p.model || 'e.g. model name';
  }
  renderAi();
  const saveAi = async (extra = {}) => {
    aiCfg = await (await fetch('/api/ai-config', { method: 'POST', body: JSON.stringify({ provider: prov.value, baseUrl: $('ai-url').value, model: $('ai-model').value, apiKey: $('ai-key').value, ...extra }) })).json();
    renderAi();
  };
  prov.addEventListener('change', async () => { aiCfg = await (await fetch('/api/ai-config', { method: 'POST', body: JSON.stringify({ provider: prov.value }) })).json(); renderAi(); $('ai-status').textContent = 'Not tested yet.'; $('ai-status').className = ''; });
  $('ai-save').addEventListener('click', async () => { await saveAi(); toast('AI settings saved'); });
  $('ai-key-clear').addEventListener('click', async () => { await saveAi({ clearKey: true, apiKey: '' }); toast('API key removed'); });
  $('ai-load-models').addEventListener('click', async () => {
    await saveAi();
    $('ai-status').textContent = 'Loading models…'; $('ai-status').className = '';
    const r = await post('/api/ai-models');
    if (!r.ok) { $('ai-status').textContent = r.error; $('ai-status').className = 'bad'; return; }
    $('ai-models').replaceChildren(...r.models.map((m) => new Option(m, m)));
    $('ai-status').textContent = `${r.models.length} models available — click the Model field to choose.`;
    $('ai-model').focus();
  });
  $('ai-test').addEventListener('click', async () => {
    await saveAi();
    $('ai-status').textContent = 'Testing…'; $('ai-status').className = '';
    const r = await post('/api/ai-test');
    if (r.ok) { $('ai-status').textContent = `Connected to ${r.model} — replied in ${(r.ms / 1000).toFixed(1)} s.`; $('ai-status').className = 'ok'; }
    else { $('ai-status').textContent = r.error; $('ai-status').className = 'bad'; }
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
  if (location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView();
})();
