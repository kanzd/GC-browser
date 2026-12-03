// The real number of downloads, counted by downloads.php on the server.
// Elements with data-count stay hidden until there is a number to show.
{
  let total = 0;
  const show = (n) => {
    total = n;
    for (const el of document.querySelectorAll('[data-count]')) {
      el.hidden = !(n > 0);
      el.textContent = `${n.toLocaleString('en-US')} ${n === 1 ? 'download' : 'downloads'} so far`;
    }
  };
  if (location.protocol !== 'file:') {
    fetch('downloads.php').then((r) => r.json()).then((d) => { if (Number.isInteger(d.downloads)) show(d.downloads); }).catch(() => {});
    document.addEventListener('click', (e) => {
      if (e.target.closest('a[download]') && navigator.sendBeacon('downloads.php')) show(total + 1);
    });
  }
}
