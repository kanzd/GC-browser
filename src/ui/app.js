(async () => {
  const $ = (id) => document.getElementById(id);
  document.body.classList.add(new URLSearchParams(location.search).get('platform') || 'linux');

  const info = await appwin.info();
  if (info) {
    document.title = `${info.name} — GetConvertor`;
    $('app-name').textContent = info.name;
    const tile = $('app-icon');
    tile.style.background = `linear-gradient(135deg, ${info.color[0]}, ${info.color[1]})`;
    tile.innerHTML = `<svg viewBox="0 0 20 20">${info.icon}</svg>`;
    document.body.style.setProperty('--app-color', info.color[0]);
    renderTaskbarIcon(info);
  }

  // Draw the app tile at 64px and hand it to main as the window icon.
  function renderTaskbarIcon(app) {
    const size = 64;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 64 64">
      <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${app.color[0]}"/><stop offset="1" stop-color="${app.color[1]}"/></linearGradient></defs>
      <rect x="2" y="2" width="60" height="60" rx="16" fill="url(#g)"/>
      <g transform="translate(14 14) scale(1.8)" fill="none" stroke="#fff" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" color="#fff">${app.icon}</g>
    </svg>`;
    const img = new Image();
    img.onload = () => {
      const c = document.createElement('canvas');
      c.width = c.height = size;
      c.getContext('2d').drawImage(img, 0, 0);
      appwin.send('appwin:icon', c.toDataURL('image/png'));
    };
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  }

  const progress = $('progress');
  let wasLoading = false;
  appwin.onState((s) => {
    $('back').disabled = !s.canGoBack;
    $('forward').disabled = !s.canGoForward;
    $('reload').classList.toggle('loading', s.loading);
    $('reload').title = s.loading ? 'Stop' : 'Reload';
    if (s.loading && !wasLoading) { progress.className = ''; void progress.offsetWidth; progress.className = 'on'; }
    if (!s.loading && wasLoading) progress.className = 'done';
    wasLoading = s.loading;
  });

  $('back').addEventListener('click', () => appwin.send('appwin:back'));
  $('forward').addEventListener('click', () => appwin.send('appwin:forward'));
  $('reload').addEventListener('click', () => appwin.send('appwin:reload'));
  $('home').addEventListener('click', () => appwin.send('appwin:home'));
  $('open-browser').addEventListener('click', () => appwin.send('appwin:open-in-browser'));
})();
