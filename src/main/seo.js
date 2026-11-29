// SEO analyser for the page in the current tab. Combines what the browser
// rendered (live DOM), what the server sent (raw HTML and headers), robots.txt,
// the sitemap, an internal link check and page-load metrics into scored checks.
const ai = require('./ai');

const UA_NOTE = 'Checked in this browser; search engines may see the page differently.';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const withTimeout = (p, ms) => Promise.race([p, sleep(ms).then(() => { throw new Error('timed out'); })]);

// ----------------------------------------------------------- live DOM facts
const EXTRACT = `(() => {
  const q = (s) => document.querySelector(s);
  const qa = (s) => [...document.querySelectorAll(s)];
  const meta = (n) => { const el = q('meta[name="' + n + '" i]') || q('meta[property="' + n + '" i]'); return el ? (el.getAttribute('content') || '').trim() : null; };
  const clean = (s) => String(s || '').replace(/\\s+/g, ' ').trim();
  const og = {}; qa('meta[property^="og:" i]').forEach((m) => { og[m.getAttribute('property').toLowerCase()] = (m.getAttribute('content') || '').trim(); });
  const tw = {}; qa('meta[name^="twitter:" i]').forEach((m) => { tw[m.getAttribute('name').toLowerCase()] = (m.getAttribute('content') || '').trim(); });
  const headings = qa('h1,h2,h3,h4,h5,h6').map((h) => ({ level: +h.tagName[1], text: clean(h.innerText || h.textContent).slice(0, 120) })).slice(0, 80);
  const imgs = qa('img').map((i) => ({ src: (i.currentSrc || i.src || '').slice(0, 300), alt: i.hasAttribute('alt') ? i.getAttribute('alt') : null, w: i.getAttribute('width'), h: i.getAttribute('height'), shown: Math.round(i.getBoundingClientRect().width), natural: i.naturalWidth, loading: i.getAttribute('loading') })).slice(0, 300);
  const links = qa('a').map((a) => ({ href: a.getAttribute('href'), abs: a.href, text: clean(a.innerText || a.getAttribute('aria-label') || (a.querySelector('img[alt]') || {}).alt || '').slice(0, 80), rel: (a.getAttribute('rel') || '').toLowerCase() })).slice(0, 600);
  const ld = qa('script[type="application/ld+json" i]').map((s) => s.textContent.slice(0, 20000));
  const main = q('main') || document.body;
  const text = clean(document.body ? document.body.innerText : '');
  let lcp = null, cls = 0;
  try { for (const e of performance.getEntriesByType('largest-contentful-paint')) lcp = e.startTime; } catch (e) {}
  const nav = performance.getEntriesByType('navigation')[0];
  const res = performance.getEntriesByType('resource');
  return {
    url: location.href, title: document.title, titleCount: qa('head title').length,
    description: meta('description'), descriptionCount: qa('meta[name="description" i]').length,
    robots: meta('robots'), googlebot: meta('googlebot'),
    canonical: (q('link[rel="canonical" i]') || {}).href || null, canonicalCount: qa('link[rel="canonical" i]').length,
    lang: document.documentElement.getAttribute('lang'), viewport: meta('viewport'), charset: !!q('meta[charset]') || !!q('meta[http-equiv="content-type" i]'),
    hreflang: qa('link[rel="alternate" i][hreflang]').map((l) => ({ lang: l.getAttribute('hreflang'), href: l.href })).slice(0, 40),
    favicon: !!q('link[rel~="icon" i]'),
    og, twitter: tw, headings, images: imgs, links, ld,
    microdata: qa('[itemscope][itemtype]').map((e) => e.getAttribute('itemtype')).slice(0, 20),
    words: text ? text.split(' ').length : 0, mainWords: clean(main.innerText).split(' ').filter(Boolean).length,
    textSample: clean(main.innerText).slice(0, 1500),
    timing: nav ? { ttfb: Math.round(nav.responseStart - nav.startTime), dcl: Math.round(nav.domContentLoadedEventEnd), load: Math.round(nav.loadEventEnd), transfer: nav.transferSize } : null,
    resources: { count: res.length, bytes: res.reduce((s, r) => s + (r.transferSize || 0), 0), insecure: location.protocol === 'https:' ? res.filter((r) => r.name.startsWith('http:')).map((r) => r.name).slice(0, 10) : [], large: res.filter((r) => r.initiatorType === 'img' && r.transferSize > 300000).map((r) => ({ url: r.name, kb: Math.round(r.transferSize / 1024) })).slice(0, 8) },
    lcpEarly: lcp,
  };
})()`;
// Layout shift and LCP via buffered observers (they need a moment to report).
const VITALS = `new Promise((resolve) => {
  let cls = 0, lcp = null;
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) cls += e.value; }).observe({ type: 'layout-shift', buffered: true }); } catch (e) {}
  try { new PerformanceObserver((l) => { const es = l.getEntries(); if (es.length) lcp = es[es.length - 1].startTime; }).observe({ type: 'largest-contentful-paint', buffered: true }); } catch (e) {}
  setTimeout(() => resolve({ cls: Math.round(cls * 1000) / 1000, lcp: lcp == null ? null : Math.round(lcp) }), 80);
})`;

// ------------------------------------------------------------- server side
async function fetchRaw(ses, url) {
  const chain = [];
  let current = url;
  const t0 = Date.now();
  for (let i = 0; i < 6; i++) {
    const res = await withTimeout(ses.fetch(current, { redirect: 'manual', cache: 'no-store', headers: { accept: 'text/html,application/xhtml+xml' } }), 12000);
    const loc = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && loc) {
      chain.push({ url: current, status: res.status });
      current = new URL(loc, current).href;
      continue;
    }
    const html = await res.text();
    return { status: res.status, url: current, chain, headers: Object.fromEntries(res.headers.entries()), html, ms: Date.now() - t0 };
  }
  return { status: 0, url: current, chain, headers: {}, html: '', ms: Date.now() - t0, error: 'Too many redirects' };
}

function rawFacts(html) {
  const strip = (s) => s.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ');
  const body = (/<body[^>]*>([\s\S]*)<\/body>/i.exec(html) || [, html])[1];
  const text = strip(body).replace(/<[^>]+>/g, ' ').replace(/&\w+;|&#\d+;/g, ' ').replace(/\s+/g, ' ').trim();
  return {
    title: (/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html) || [])[1]?.trim() || null,
    description: (/<meta[^>]+name=["']description["'][^>]*>/i.exec(html) || [])[0] || null,
    h1: (html.match(/<h1[\s>]/gi) || []).length,
    words: text ? text.split(' ').length : 0,
    bytes: Buffer.byteLength(html),
  };
}

// robots.txt: the rules for our user agent group (or *), and Sitemap lines.
function robotsAllows(txt, path) {
  const groups = [];
  let cur = null;
  for (const raw of txt.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim();
    const m = /^([\w-]+)\s*:\s*(.*)$/.exec(line);
    if (!m) continue;
    const key = m[1].toLowerCase(), val = m[2].trim();
    if (key === 'user-agent') { if (!cur || cur.rules.length) { cur = { agents: [], rules: [] }; groups.push(cur); } cur.agents.push(val.toLowerCase()); }
    else if ((key === 'allow' || key === 'disallow') && cur) cur.rules.push({ allow: key === 'allow', path: val });
  }
  const group = groups.find((g) => g.agents.includes('googlebot')) || groups.find((g) => g.agents.includes('*'));
  if (!group) return { allowed: true, rule: null };
  let best = null;
  for (const r of group.rules) {
    if (!r.path) continue;
    const re = new RegExp(`^${r.path.split('*').map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*').replace(/\\\$$/, '$')}`);
    if (re.test(path) && (!best || r.path.length > best.path.length || (r.path.length === best.path.length && r.allow))) best = r;
  }
  return { allowed: !best || best.allow, rule: best ? `${best.allow ? 'Allow' : 'Disallow'}: ${best.path}` : null };
}

async function checkLinks(ses, urls) {
  const results = [];
  const queue = [...urls];
  await Promise.all(Array.from({ length: 6 }, async () => {
    while (queue.length) {
      const u = queue.shift();
      let status = 0, error = null;
      try {
        let res = await withTimeout(ses.fetch(u, { method: 'HEAD', redirect: 'follow', cache: 'no-store' }), 7000);
        if (res.status === 405 || res.status === 501) res = await withTimeout(ses.fetch(u, { method: 'GET', redirect: 'follow', cache: 'no-store' }), 7000);
        status = res.status;
      } catch (e) { error = e.message; }
      results.push({ url: u, status, error });
    }
  }));
  return results;
}

// ------------------------------------------------------------------- checks
const CAT = { content: 'Content', technical: 'Crawling & indexing', social: 'Social sharing', structured: 'Structured data', performance: 'Speed & mobile' };

function buildChecks(dom, raw, robots, sitemap, links, vitals) {
  const checks = [];
  const add = (cat, status, title, detail = '', fix = '', items = []) => checks.push({ cat, status, title, detail, fix, items: items.slice(0, 12) });
  const u = new URL(dom.url);
  const local = /^(localhost|127\.|\[::1\]|0\.0\.0\.0)/.test(u.hostname);

  // Content
  const t = (dom.title || '').trim();
  if (!t) add('content', 'fail', 'Missing page title', 'Search results show the <title> as the link text.', 'Add a unique, descriptive <title> of 30–60 characters.');
  else if (t.length < 30) add('content', 'warn', `Title is short (${t.length} characters)`, `“${t}”`, 'Describe the page in 30–60 characters, with the main keyword first.');
  else if (t.length > 60) add('content', 'warn', `Title may be cut off (${t.length} characters)`, `“${t}”`, 'Keep titles under about 60 characters.');
  else add('content', 'pass', 'Title length is good', `“${t}” (${t.length} characters)`);
  if (dom.titleCount > 1) add('content', 'warn', `${dom.titleCount} <title> tags`, 'Only the first one is used.', 'Keep a single <title>.');
  const d = (dom.description || '').trim();
  if (!d) add('content', 'fail', 'Missing meta description', 'Search engines will pick a snippet from the page text instead.', 'Add <meta name="description" content="…"> of 70–160 characters.');
  else if (d.length < 70) add('content', 'warn', `Meta description is short (${d.length} characters)`, `“${d}”`, 'Aim for 70–160 characters that sell the click.');
  else if (d.length > 160) add('content', 'warn', `Meta description may be cut off (${d.length} characters)`, `“${d.slice(0, 120)}…”`, 'Keep it under about 160 characters.');
  else add('content', 'pass', 'Meta description length is good', `${d.length} characters`);
  const h1s = dom.headings.filter((h) => h.level === 1);
  if (!h1s.length) add('content', 'fail', 'No H1 heading', 'The H1 tells readers and search engines what the page is about.', 'Add one H1 that matches the page topic.');
  else if (h1s.length > 1) add('content', 'warn', `${h1s.length} H1 headings`, '', 'Use one H1 per page, and H2–H3 for sections.', h1s.map((h) => h.text));
  else add('content', 'pass', 'One H1 heading', `“${h1s[0].text}”`);
  const skips = [];
  for (let i = 1; i < dom.headings.length; i++) if (dom.headings[i].level > dom.headings[i - 1].level + 1) skips.push(`H${dom.headings[i - 1].level} → H${dom.headings[i].level}: “${dom.headings[i].text}”`);
  if (skips.length) add('content', 'warn', 'Heading levels skip', 'Headings jump a level, which breaks the outline.', 'Go down one level at a time (H2 → H3).', skips);
  else if (dom.headings.length) add('content', 'pass', 'Heading outline is in order');
  if (dom.mainWords < 250) add('content', 'warn', `Thin content (${dom.mainWords} words)`, 'Pages with little text rarely rank for anything.', 'Add useful, specific copy for the people you want to reach.');
  else add('content', 'pass', `${dom.mainWords} words of content`);
  const noAlt = dom.images.filter((i) => i.alt === null && i.src && !/^data:image\/(svg|gif)/.test(i.src));
  if (noAlt.length) add('content', 'warn', `${noAlt.length} image${noAlt.length > 1 ? 's' : ''} without alt text`, 'Alt text describes images to search engines and screen readers.', 'Add alt="" for decorative images and a short description for the rest.', noAlt.map((i) => i.src.split('/').pop().slice(0, 80)));
  else if (dom.images.length) add('content', 'pass', 'Images have alt text');
  const deadHrefs = dom.links.filter((l) => !l.href || l.href === '#' || /^javascript:/i.test(l.href));
  if (deadHrefs.length) add('content', 'warn', `${deadHrefs.length} link${deadHrefs.length > 1 ? 's go' : ' goes'} nowhere`, 'href="#" and javascript: links can\'t be crawled.', 'Use real URLs for navigation, or <button> for actions.', deadHrefs.map((l) => l.text || '(no text)'));
  const vague = dom.links.filter((l) => /^(click here|here|read more|more|learn more|link)$/i.test(l.text));
  if (vague.length) add('content', 'info', `${vague.length} link${vague.length > 1 ? 's have' : ' has'} vague text`, '', 'Describe the destination: “Pricing plans” instead of “Click here”.', vague.map((l) => l.text));

  // Crawling & indexing
  if (raw.error || !raw.status) add('technical', 'fail', 'The server response could not be read', raw.error || '');
  else if (raw.status >= 400) add('technical', 'fail', `The server answers ${raw.status}`, 'Pages that return errors are dropped from search results.');
  else add('technical', 'pass', `Server answers ${raw.status}`, `in ${raw.ms} ms`);
  if (raw.chain.length) add('technical', raw.chain.length > 1 ? 'warn' : 'info', `${raw.chain.length} redirect${raw.chain.length > 1 ? 's' : ''} before the page`, '', 'Link straight to the final URL.', raw.chain.map((c) => `${c.status} ${c.url}`));
  if (u.protocol !== 'https:') add('technical', local ? 'info' : 'fail', 'Not served over HTTPS', local ? 'Fine for local development; use HTTPS in production.' : 'Browsers mark HTTP pages as not secure, and HTTPS is a ranking signal.');
  else add('technical', 'pass', 'Served over HTTPS');
  const noindex = /noindex/i.test(`${dom.robots || ''} ${dom.googlebot || ''} ${raw.headers['x-robots-tag'] || ''}`);
  if (noindex) add('technical', 'fail', 'The page asks not to be indexed', `robots: ${dom.robots || raw.headers['x-robots-tag']}`, 'Remove noindex if this page should appear in search.');
  if (robots.status === 200 && robots.allowed === false) add('technical', 'fail', 'robots.txt blocks this page', robots.rule, 'Allow the path in robots.txt if it should be crawled.');
  else if (robots.status === 200) add('technical', 'pass', 'robots.txt allows this page', robots.rule || '');
  else add('technical', 'info', 'No robots.txt', `${u.origin}/robots.txt returned ${robots.status || 'no response'}.`, 'Add a robots.txt with a Sitemap: line.');
  if (sitemap.found) add('technical', 'pass', 'Sitemap found', `${sitemap.url} · ${sitemap.count} URL${sitemap.count === 1 ? '' : 's'}${sitemap.listed === false ? ' · this page is not listed' : ''}`);
  else add('technical', 'warn', 'No sitemap found', `Looked in robots.txt and at ${u.origin}/sitemap.xml.`, 'Publish sitemap.xml and reference it from robots.txt.');
  if (!dom.canonical) add('technical', 'warn', 'No canonical URL', 'Without it, duplicate URLs (tracking parameters, trailing slashes) compete with each other.', 'Add <link rel="canonical" href="…"> pointing to the preferred URL.');
  else {
    const c = new URL(dom.canonical);
    if (c.origin !== u.origin) add('technical', 'warn', 'Canonical points to another site', dom.canonical, 'Point the canonical to this site unless the content really lives elsewhere.');
    else if (c.pathname !== u.pathname) add('technical', 'info', 'Canonical points to a different page', dom.canonical);
    else add('technical', 'pass', 'Canonical URL set', dom.canonical);
  }
  if (!dom.lang) add('technical', 'warn', 'No language declared', '', 'Add lang="en" (or your language) to <html>.');
  else add('technical', 'pass', `Language: ${dom.lang}`);
  const broken = links.filter((l) => l.error || l.status >= 400);
  if (broken.length) add('technical', 'fail', `${broken.length} broken internal link${broken.length > 1 ? 's' : ''}`, `Checked ${links.length} internal link${links.length === 1 ? '' : 's'}.`, 'Fix or remove links that return errors.', broken.map((l) => `${l.status || l.error} ${l.url}`));
  else if (links.length) add('technical', 'pass', `${links.length} internal link${links.length === 1 ? '' : 's'} work`);
  const rawW = raw.facts.words, domW = dom.words;
  if (domW > 150 && rawW < domW * 0.3) add('technical', 'warn', 'Most content is rendered by JavaScript', `The server sends ${rawW} words; the finished page has ${domW}.`, 'Render important content on the server (SSR or pre-rendering) so it is indexed reliably.');
  if (dom.title && !raw.facts.title) add('technical', 'warn', 'The title is only set by JavaScript', 'The HTML the server sends has no <title>.', 'Put the title in the server HTML.');

  // Social sharing
  const ogNeed = ['og:title', 'og:description', 'og:image'];
  const ogMissing = ogNeed.filter((k) => !dom.og[k]);
  if (!ogMissing.length) add('social', 'pass', 'Open Graph tags are complete');
  else add('social', ogMissing.includes('og:image') ? 'fail' : 'warn', `Missing ${ogMissing.join(', ')}`, 'Links shared on LinkedIn, Slack, iMessage and Facebook use these for the preview card.', 'Add the missing <meta property="og:…"> tags; use a 1200×630 image.');
  if (dom.og['og:image'] && !/^https?:\/\//.test(dom.og['og:image'])) add('social', 'warn', 'og:image is not an absolute URL', dom.og['og:image'], 'Use a full https:// URL.');
  if (!dom.twitter['twitter:card']) add('social', 'info', 'No twitter:card tag', 'X falls back to Open Graph tags.', 'Add <meta name="twitter:card" content="summary_large_image">.');
  else add('social', 'pass', `twitter:card is ${dom.twitter['twitter:card']}`);

  // Structured data
  const types = [];
  const ldErrors = [];
  for (const block of dom.ld) {
    try {
      const j = JSON.parse(block);
      const walk = (x) => { if (Array.isArray(x)) x.forEach(walk); else if (x && typeof x === 'object') { if (x['@type']) types.push([].concat(x['@type']).join('/')); if (x['@graph']) walk(x['@graph']); } };
      walk(j);
    } catch (e) { ldErrors.push(e.message.slice(0, 140)); }
  }
  if (ldErrors.length) add('structured', 'fail', `${ldErrors.length} JSON-LD block${ldErrors.length > 1 ? 's' : ''} can't be parsed`, 'Search engines ignore structured data with syntax errors.', 'Fix the JSON (often a trailing comma or an unescaped quote).', ldErrors);
  if (types.length) add('structured', 'pass', `Structured data: ${[...new Set(types)].join(', ')}`);
  else if (dom.microdata.length) add('structured', 'pass', `Microdata: ${dom.microdata.map((t) => t.split('/').pop()).join(', ')}`);
  else if (!ldErrors.length) add('structured', 'info', 'No structured data', 'Schema.org markup can earn rich results (ratings, prices, FAQs, breadcrumbs).', 'Add JSON-LD for your Organization, Product or Article.');

  // Speed & mobile
  if (!dom.viewport) add('performance', 'fail', 'No viewport meta tag', 'The page is not mobile-friendly; Google indexes the mobile version first.', 'Add <meta name="viewport" content="width=device-width, initial-scale=1">.');
  else add('performance', 'pass', 'Mobile viewport set');
  const ttfb = dom.timing?.ttfb ?? raw.ms;
  if (ttfb > 1800) add('performance', 'fail', `Slow server response (${ttfb} ms)`, '', 'Cache pages or speed up the backend; aim for under 800 ms.');
  else if (ttfb > 800) add('performance', 'warn', `Server response could be faster (${ttfb} ms)`);
  else add('performance', 'pass', `Fast server response (${ttfb} ms)`);
  if (vitals.lcp != null) {
    if (vitals.lcp > 4000) add('performance', 'fail', `Main content appears late (LCP ${(vitals.lcp / 1000).toFixed(1)} s)`, UA_NOTE, 'Optimize the hero image and render-blocking CSS/JS.');
    else if (vitals.lcp > 2500) add('performance', 'warn', `LCP ${(vitals.lcp / 1000).toFixed(1)} s`, UA_NOTE, 'Aim for under 2.5 s.');
    else add('performance', 'pass', `LCP ${(vitals.lcp / 1000).toFixed(1)} s`, UA_NOTE);
  }
  if (vitals.cls > 0.25) add('performance', 'fail', `Layout shifts a lot (CLS ${vitals.cls})`, '', 'Set width and height on images and reserve space for late content.');
  else if (vitals.cls > 0.1) add('performance', 'warn', `Layout shifts (CLS ${vitals.cls})`, '', 'Reserve space for images and embeds.');
  else add('performance', 'pass', `Stable layout (CLS ${vitals.cls})`);
  const mb = dom.resources.bytes / 1048576;
  if (mb > 4) add('performance', 'warn', `Heavy page (${mb.toFixed(1)} MB)`, `${dom.resources.count} requests.`, 'Compress images and split large scripts.');
  else if (dom.resources.bytes) add('performance', 'pass', `Page weight ${mb < 1 ? `${Math.round(dom.resources.bytes / 1024)} kB` : `${mb.toFixed(1)} MB`}`, `${dom.resources.count} requests`);
  if (dom.resources.large.length) add('performance', 'warn', `${dom.resources.large.length} large image${dom.resources.large.length > 1 ? 's' : ''}`, '', 'Serve WebP/AVIF at the size they are shown.', dom.resources.large.map((r) => `${r.kb} kB ${r.url.split('/').pop()}`));
  if (raw.facts.bytes > 2048 && !raw.headers['content-encoding']) add('performance', 'warn', 'HTML is not compressed', `${Math.round(raw.facts.bytes / 1024)} kB sent uncompressed.`, 'Enable gzip or Brotli on the server.');
  if (dom.resources.insecure.length) add('performance', 'fail', 'Mixed content', 'An HTTPS page loads HTTP resources.', 'Load everything over HTTPS.', dom.resources.insecure);
  const noSize = dom.images.filter((i) => i.src && (!i.w || !i.h) && i.shown > 0).length;
  if (noSize > 2) add('performance', 'info', `${noSize} images have no width/height`, 'Space can\'t be reserved before they load.', 'Set width and height attributes (or CSS aspect-ratio).');
  return checks;
}

function score(checks) {
  const value = { pass: 1, warn: 0.5, fail: 0 };
  const cats = {};
  for (const c of checks) {
    if (c.status === 'info') continue;
    (cats[c.cat] ||= { n: 0, v: 0 });
    cats[c.cat].n++; cats[c.cat].v += value[c.status];
  }
  const out = {};
  let n = 0, v = 0;
  for (const [k, x] of Object.entries(cats)) { out[k] = Math.round((x.v / x.n) * 100); n += x.n; v += x.v; }
  return { overall: n ? Math.round((v / n) * 100) : 0, categories: out };
}

// ------------------------------------------------------------------- public
async function analyze(wc) {
  const url = wc.getURL();
  if (!/^https?:/.test(url)) throw new Error('Open a web page (http or https) to analyse it.');
  const ses = wc.session;
  const started = Date.now();
  const [dom, vitals] = await Promise.all([
    wc.executeJavaScriptInIsolatedWorld(1773, [{ code: EXTRACT }]),
    wc.executeJavaScriptInIsolatedWorld(1773, [{ code: VITALS }]).catch(() => ({ cls: 0, lcp: null })),
  ]);
  const u = new URL(dom.url);
  const [raw, robotsRes] = await Promise.all([
    fetchRaw(ses, dom.url).catch((e) => ({ status: 0, chain: [], headers: {}, html: '', ms: 0, error: e.message })),
    withTimeout(ses.fetch(`${u.origin}/robots.txt`, { cache: 'no-store' }), 8000).then(async (r) => ({ status: r.status, text: r.ok ? await r.text() : '' })).catch(() => ({ status: 0, text: '' })),
  ]);
  raw.facts = rawFacts(raw.html || '');
  delete raw.html;
  const robots = { status: robotsRes.status };
  let sitemapUrls = [];
  if (robotsRes.status === 200 && /^\s*(user-agent|disallow|allow|sitemap)\s*:/im.test(robotsRes.text)) {
    Object.assign(robots, robotsAllows(robotsRes.text, u.pathname + u.search));
    sitemapUrls = [...robotsRes.text.matchAll(/^\s*sitemap\s*:\s*(\S+)/gim)].map((m) => m[1]);
  } else if (robotsRes.status === 200) robots.status = 0; // an HTML fallback page, not a robots.txt
  const sitemap = { found: false };
  for (const sm of [...sitemapUrls, `${u.origin}/sitemap.xml`].slice(0, 3)) {
    try {
      const r = await withTimeout(ses.fetch(sm, { cache: 'no-store' }), 8000);
      const text = r.ok ? await r.text() : '';
      if (r.ok && /<(urlset|sitemapindex)[\s>]/i.test(text)) {
        const locs = [...text.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)].map((m) => m[1]);
        Object.assign(sitemap, { found: true, url: sm, count: locs.length, listed: /<urlset/i.test(text) ? locs.some((l) => l.replace(/\/$/, '') === dom.url.replace(/[?#].*$/, '').replace(/\/$/, '')) : undefined });
        break;
      }
    } catch { /* try the next */ }
  }
  const internal = [...new Set(dom.links.filter((l) => l.abs && /^https?:/.test(l.abs) && new URL(l.abs).origin === u.origin && l.href && !l.href.startsWith('#'))
    .map((l) => l.abs.replace(/#.*$/, '')))].filter((x) => x !== dom.url.replace(/#.*$/, '')).slice(0, 25);
  const links = await checkLinks(ses, internal);
  const checks = buildChecks(dom, raw, robots, sitemap, links, vitals);
  const s = score(checks);
  return {
    url: dom.url, at: Date.now(), ms: Date.now() - started, score: s.overall, categories: Object.entries(s.categories).map(([id, v]) => ({ id, name: CAT[id], score: v })),
    checks: checks.map((c) => ({ ...c, catName: CAT[c.cat] })),
    preview: {
      title: dom.title || dom.og['og:title'] || u.hostname, description: dom.description || dom.og['og:description'] || dom.textSample.slice(0, 155),
      host: u.hostname, origin: u.origin, path: u.pathname, favicon: dom.favicon,
      og: { title: dom.og['og:title'] || dom.title, description: dom.og['og:description'] || dom.description, image: dom.og['og:image'] || null, site: dom.og['og:site_name'] || u.hostname },
    },
    facts: { words: dom.mainWords, headings: dom.headings.slice(0, 20), lang: dom.lang, textSample: dom.textSample },
  };
}

const SYSTEM = `You are an SEO specialist reviewing one web page for its developer. You get the automated check results (failures and warnings), the current title, description and headings, and a sample of the page text.
Reply in Markdown:
## Fix first
3–5 bullets, highest impact first, each with the concrete change (exact tag or code where useful).
## Suggested title and description
A better <title> (max 60 characters) and meta description (max 155 characters) written from the page content, in code blocks.
## Also worth doing
2–4 short bullets (structured data type to add, content gaps, internal linking).
Be specific to this page. Do not repeat passing checks.`;

function aiContext(r) {
  const issues = r.checks.filter((c) => c.status === 'fail' || c.status === 'warn').map((c) => ({ status: c.status, area: c.catName, check: c.title, detail: c.detail || undefined, examples: c.items?.length ? c.items.slice(0, 5) : undefined }));
  return `Page: ${r.url}\nSEO score: ${r.score}/100 (${r.categories.map((c) => `${c.name} ${c.score}`).join(', ')})\n\nCurrent title: ${r.preview.title}\nCurrent description: ${r.preview.description || '(none)'}\nHeadings: ${r.facts.headings.map((h) => `H${h.level} ${h.text}`).join(' | ')}\n\nProblems found:\n${JSON.stringify(issues, null, 1)}\n\nPage text sample:\n${r.facts.textSample.slice(0, 1200)}`;
}

module.exports = { analyze, aiContext, SYSTEM, robotsAllows, rawFacts };
