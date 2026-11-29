(() => {
  const p = new URLSearchParams(location.search);
  const url = p.get('url') || '';
  const code = Number(p.get('code'));
  const desc = p.get('desc') || 'ERR_FAILED';
  let host = url;
  try { host = new URL(url).host || url; } catch { /* keep raw */ }

  const KNOWN = {
    '-105': ["This site can't be reached", `${host}'s server IP address could not be found.`, ['Check the spelling of the address', 'Check your network connection', 'Try a different DNS server']],
    '-106': ["You're offline", 'Your device is not connected to the internet.', ['Check your Wi-Fi or network cable', 'Reconnect and try again']],
    '-102': ["This site can't be reached", `${host} refused to connect.`, ['The site may be down', 'Check any proxy or firewall settings']],
    '-118': ["This site can't be reached", `${host} took too long to respond.`, ['Check your connection', 'Try again in a moment']],
    '-109': ["This site can't be reached", `${host} is unreachable.`, ['Check your connection']],
    '-200': ['Your connection is not private', `The security certificate for ${host} is not valid. Attackers might be trying to steal your information.`, ['Go back to safety', 'Contact the site owner if the problem persists']],
    '-201': ['Your connection is not private', `The certificate for ${host} has the wrong date. Check your device's clock.`, []],
    '-202': ['Your connection is not private', `The certificate for ${host} is not trusted.`, ['Go back to safety']],
  };
  const isCert = code <= -200 && code > -300;
  const [title, detail, tips] = KNOWN[String(code)] || [
    isCert ? 'Your connection is not private' : "This page isn't working",
    isCert ? `There is a problem with ${host}'s security certificate.` : `${host} could not be loaded.`,
    ['Try reloading the page'],
  ];
  if (isCert) {
    const b = document.getElementById('badge');
    b.classList.add('warn');
    b.innerHTML = '<svg class="i" viewBox="0 0 20 20"><path d="M10 2.8 16 5v4.6c0 3.7-2.6 6.4-6 7.6-3.4-1.2-6-3.9-6-7.6V5z"/><path d="M10 7v3.6M10 13v.2"/></svg>';
  }
  document.title = title;
  document.getElementById('title').textContent = title;
  document.getElementById('detail').textContent = detail;
  const ul = document.getElementById('tips');
  for (const t of tips) { const li = document.createElement('li'); li.textContent = t; ul.append(li); }
  document.getElementById('code').textContent = desc;

  document.getElementById('retry').addEventListener('click', () => { if (url) location.href = url; });
  if (isCert && url) {
    document.getElementById('unsafe-wrap').hidden = false;
    document.getElementById('unsafe').addEventListener('click', async (e) => {
      e.preventDefault();
      await fetch(`/api/cert-allow?url=${encodeURIComponent(url)}`, { method: 'POST' });
      location.href = url;
    });
  }
  document.getElementById('back').addEventListener('click', () => history.back());
  if (code === -106) window.addEventListener('online', () => { location.href = url; });
})();
