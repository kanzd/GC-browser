// Test Lab: Dev mode recording, AI test generation, test runs and reports.
//
// Per site (origin) it keeps a project on disk (userData/testlab/<site>.json):
// the current recording, the generated suite, encrypted secrets, visual
// baselines and run history. Full run results and screenshots live in
// userData/testlab/runs/<runId>/.
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const { app, ipcMain, safeStorage, session, dialog, shell } = require('electron');
const ai = require('../ai');
const gen = require('./generate');
const { runRegressionTest, stepLabel } = require('./runner');
const { runUnitFiles } = require('./unit-runner');
const exporters = require('./exporters');
const { describeTarget } = require('./selectors');

const PRELOAD = path.join(__dirname, 'recorder-preload.js');
const PAGES_DIR = path.join(__dirname, '..', '..', 'pages');
const MAX_STEPS = 400;
const MAX_RUNS = 15;
const NOISE = /favicon\.ico|__webpack_hmr|\/@vite\/client|hot-update|sockjs-node|\/__(cove|convertium)_live/i;
const VENDOR = /node_modules|\/@vite\/|\/@react-refresh|\/\.vite\/|\/@id\/|\/@fs\/|vendor|chunk-|\.min\.|hot-update|polyfill|webpack|runtime~|framework|react(-dom)?\.(development|production)|jquery|bootstrap|analytics|gtag|gtm\.js/i;

const events = new EventEmitter();
let store = null;
let deps = { getTabs: () => [], isTab: () => false, onDevModeChanged: () => {}, openUrl: () => {} };
let devOrigins = new Set();
const projects = new Map();
const saveTimers = new Map();
const busy = new Map(); // origin -> { kind: 'generate'|'run', ctrl }
const sourceCache = new Map(); // url -> { at, info }

const root = () => path.join(app.getPath('userData'), 'testlab');
const originOf = (url) => { try { const u = new URL(url); return /^https?:$/.test(u.protocol) ? u.origin : null; } catch { return null; } };
const slug = (s) => String(s).replace(/^https?:\/\//, '').replace(/[^\w.-]+/g, '_').slice(0, 80);
const keyOf = (name) => slug(name).toLowerCase();
const newId = () => `${new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)}-${Math.random().toString(36).slice(2, 6)}`;
const emit = (origin, kind, extra = {}) => events.emit('update', { origin, kind, ...extra });

// ---------------------------------------------------------- persistence

function blankProject(origin) {
  return { origin, recording: { steps: [], sources: [], moduleHints: [], paused: false, nextFlow: true }, suite: null, runs: [], secrets: {} };
}
function project(origin) {
  if (projects.has(origin)) return projects.get(origin);
  let p = blankProject(origin);
  try { p = { ...p, ...JSON.parse(fs.readFileSync(path.join(root(), `${slug(origin)}.json`), 'utf8')) }; } catch { /* new */ }
  projects.set(origin, p);
  return p;
}
function save(p) {
  clearTimeout(saveTimers.get(p.origin));
  saveTimers.set(p.origin, setTimeout(() => {
    try {
      fs.mkdirSync(root(), { recursive: true });
      const f = path.join(root(), `${slug(p.origin)}.json`);
      fs.writeFileSync(`${f}.tmp`, JSON.stringify(p));
      fs.renameSync(`${f}.tmp`, f);
    } catch (err) { console.error('testlab: save failed', err); }
  }, 600));
}

// Secrets (passwords etc.) are stored encrypted and only ever sent to the page
// under test, never to an AI model or into exported files. Without an OS keychain
// they are kept in memory only (outside the project object, so never written to disk).
const memSecrets = new Map(); // origin -> { name: value }
function putSecret(p, name, value) {
  if (!safeStorage.isEncryptionAvailable()) {
    if (!memSecrets.has(p.origin)) memSecrets.set(p.origin, {});
    memSecrets.get(p.origin)[name] = String(value);
    return;
  }
  p.secrets[name] = safeStorage.encryptString(String(value)).toString('base64');
}
function secretsOf(p) {
  const out = { ...(memSecrets.get(p.origin) || {}) };
  for (const [k, v] of Object.entries(p.secrets || {})) { try { out[k] = safeStorage.decryptString(Buffer.from(v, 'base64')); } catch { /* unreadable */ } }
  return out;
}

// ------------------------------------------------------------ recording

function isRecording(origin) { return !!origin && devOrigins.has(origin) && !project(origin).recording.paused; }

function pushStep(p, wcId, step) {
  const rec = p.recording;
  if (rec.nextFlow) {
    rec.nextFlow = false;
    if (step.action !== 'goto') rec.steps.push({ id: newId(), t: step.t, action: 'goto', url: step.url, tab: wcId, flowStart: true });
    else step.flowStart = true;
  }
  rec.steps.push({ id: newId(), tab: wcId, ...step });
  if (rec.steps.length > MAX_STEPS) rec.steps.splice(0, rec.steps.length - MAX_STEPS);
  save(p);
}
const lastStepOn = (p, wcId) => { const s = p.recording.steps; for (let i = s.length - 1; i >= 0; i--) if (s[i].tab === wcId) return s[i]; return null; };

function onPage(p, wcId, url, t) {
  // Reloading the same page with nothing done in between: keep a single step that
  // carries the latest load's requests and errors.
  const lastAny = p.recording.steps[p.recording.steps.length - 1];
  if (lastAny && lastAny.action === 'goto' && lastAny.url === url && !p.recording.nextFlow) {
    Object.assign(lastAny, { t, tab: wcId });
    delete lastAny.errors; delete lastAny.net; delete lastAny.after;
    save(p);
    return;
  }
  const last = lastStepOn(p, wcId);
  const caused = last && ['click', 'press', 'select', 'check', 'uncheck'].includes(last.action) && t - last.t < 3000;
  if (caused) { if (last.url !== url) last.navigatedTo = url; save(p); return; }
  if (last && last.action === 'goto' && last.url === url && t - last.t < 2500) return;
  if (last && last.navigatedTo === url && t - last.t < 3000) return;
  pushStep(p, wcId, { t, action: 'goto', url });
}

let notifyTimer = null;
function notifyRecording(origin) {
  if (notifyTimer) return;
  notifyTimer = setTimeout(() => { notifyTimer = null; emit(origin, 'recording'); }, 250);
}

function ingest(p, wc, ev) {
  const rec = p.recording;
  const t = Number(ev.t) || Date.now();
  switch (ev.type) {
    case 'action': {
      const step = { t, action: ev.action, url: ev.url, target: ev.target };
      if (ev.action === 'fill') {
        const last = lastStepOn(p, wc.id);
        if (ev.secret) {
          const name = keyOf((ev.target && (ev.target.label || ev.target.name || ev.target.placeholder || ev.target.id)) || 'secret') || 'secret';
          putSecret(p, name, ev.value);
          step.secretKey = name;
        } else step.value = String(ev.value ?? '').slice(0, 500);
        // Typing into the same field twice in a row: keep the final value.
        if (last && last.action === 'fill' && last.target?.css === ev.target?.css && t - last.t < 15000) { Object.assign(last, step, { t }); save(p); break; }
      }
      if (ev.action === 'select' || ev.action === 'press') step.value = ev.value;
      if (ev.action === 'press') step.key = ev.key;
      pushStep(p, wc.id, step);
      break;
    }
    case 'pageview': onPage(p, wc.id, ev.url, t); break;
    case 'snapshot': {
      const last = lastStepOn(p, wc.id);
      if (last && ev.snapshot) { last.after = ev.snapshot; save(p); }
      break;
    }
    case 'network': {
      const last = lastStepOn(p, wc.id);
      if (!last) break;
      last.net ||= [];
      for (const r of ev.requests || []) {
        if (NOISE.test(r.url) || last.net.length >= 30) continue;
        last.net.push({ url: r.url, status: r.status, kind: r.kind, ms: r.ms });
      }
      save(p);
      break;
    }
    case 'scripts': {
      const add = (u) => { if (originOf(u) === p.origin && !VENDOR.test(u) && !rec.sources.includes(u)) rec.sources.push(u); };
      (ev.scripts || []).forEach(add);
      (ev.tags || []).forEach((tag) => { add(tag.url); if (tag.module && !rec.moduleHints.includes(tag.url)) rec.moduleHints.push(tag.url); });
      if (rec.sources.length > 80) rec.sources.splice(0, rec.sources.length - 80);
      save(p);
      break;
    }
    default: return;
  }
  notifyRecording(p.origin);
}

function broadcastRecording(origin) {
  const on = isRecording(origin);
  for (const wc of deps.getTabs()) {
    if (!wc.isDestroyed() && wc.session === session.defaultSession && originOf(wc.getURL()) === origin) wc.send('testlab:record', on);
  }
}

// --------------------------------------------------------------- sources

async function sourceInfo(url) {
  const cached = sourceCache.get(url);
  if (cached && Date.now() - cached.at < 20000) return cached.info;
  let info = { url, path: new URL(url).pathname, ok: false };
  try {
    const res = await session.defaultSession.fetch(url, { cache: 'no-store' });
    const code = await res.text();
    const lines = code.split('\n');
    const avgLine = code.length / Math.max(1, lines.length);
    const fns = (code.match(/\bexport\s+(async\s+)?function\s+\w+|\bexport\s+const\s+\w+\s*=\s*(async\s*)?(\(|function|\w+\s*=>)|\bfunction\s+\w+\s*\(/g) || []).length;
    const esm = /^\s*(import|export)\s/m.test(code);
    let score = fns * 3;
    if (/util|helper|lib|service|format|valid|calc|money|price|date|time|string|text|parse|math|convert|api/i.test(info.path)) score += 8;
    if (/(^|\/)(main|index|app|bootstrap|entry)\.\w+$/i.test(info.path)) score -= 12; // entry points: mostly wiring and DOM code
    else if (/component|page|view|router|store|\.jsx|\.tsx/i.test(info.path)) score -= 6;
    if (avgLine > 220) score -= 30; // minified
    info = { ...info, ok: res.ok && code.length > 0, size: code.length, functions: fns, kind: esm ? 'esm' : 'classic', minified: avgLine > 220, score, code };
  } catch (e) { info.error = e.message; }
  sourceCache.set(url, { at: Date.now(), info });
  return info;
}

async function listSources(url) {
  const origin = originOf(url);
  if (!origin) return [];
  const p = project(origin);
  const infos = await Promise.all(p.recording.sources.map(sourceInfo));
  const usable = infos.filter((i) => i.ok && !i.minified && i.size < 80000 && i.functions > 0).sort((a, b) => b.score - a.score);
  return usable.map((i, n) => ({ url: i.url, path: i.path, size: i.size, functions: i.functions, kind: p.recording.moduleHints.includes(i.url) ? 'esm' : i.kind, recommended: n < 3 && i.score > 0 }));
}

// ------------------------------------------------------------------ state

function stepView(s) {
  let label;
  if (s.action === 'goto') label = `Open ${new URL(s.url).pathname}`;
  else label = stepLabel({ ...s, value: s.secretKey ? `{{secret:${s.secretKey}}}` : s.value });
  const failed = (s.net || []).filter((r) => !r.status || r.status >= 500).length;
  return { id: s.id, action: s.action, label, flowStart: !!s.flowStart, navigatedTo: s.navigatedTo ? new URL(s.navigatedTo).pathname : null, errors: (s.errors || []).length, failed };
}

function runSummary(r) { return r && { id: r.id, at: r.at, ms: r.ms, totals: r.totals, newFailures: r.newFailures || 0 }; }

function state(url) {
  const origin = originOf(url);
  if (!origin) return { supported: false, aiConfigured: ai.isConfigured() };
  const p = project(origin);
  const steps = p.recording.steps;
  const b = busy.get(origin);
  return {
    supported: true,
    origin,
    devMode: devOrigins.has(origin),
    paused: p.recording.paused,
    aiConfigured: ai.isConfigured(),
    model: ai.publicConfig().model || ai.publicConfig().defaultModel,
    stepCount: steps.length,
    pages: [...new Set(steps.filter((s) => s.action === 'goto').map((s) => new URL(s.url).pathname))].length,
    flows: steps.filter((s) => s.flowStart).length,
    errorsSeen: steps.reduce((n, s) => n + (s.errors || []).length, 0),
    failedSeen: steps.reduce((n, s) => n + (s.net || []).filter((r) => !r.status || r.status >= 500).length, 0),
    steps: steps.slice(-80).map(stepView),
    secrets: Object.keys(p.secrets || {}).length + Object.keys(memSecrets.get(origin) || {}).length,
    suite: p.suite && {
      generatedAt: p.suite.generatedAt, model: p.suite.model, warnings: p.suite.warnings || [],
      regression: p.suite.regression.map((t) => ({ id: t.id, name: t.name, description: t.description, type: t.type, steps: t.steps.length })),
      unit: p.suite.unit.map((f) => {
        // Exact count once the file has run (test.each expands to several tests); an estimate before.
        const last = p.runs[0] && p.runs[0].at > p.suite.generatedAt ? p.runs[0].statuses || {} : null;
        const ran = last ? Object.keys(last).filter((k) => k.startsWith(`${f.name} › `)).length : 0;
        return { id: f.id, name: f.name, source: f.source, tests: ran || (f.code.match(/\b(it|test)(\.each\([\s\S]*?\))?\s*\(/g) || []).length };
      }),
    },
    busy: b ? b.kind : null,
    progress: b ? b.progress : null,
    lastRun: runSummary(p.runs[0]),
    lastStatuses: p.runs[0]?.statuses || {},
    runs: p.runs.slice(0, 8).map(runSummary),
  };
}

function testDetail(url, id) {
  const p = project(originOf(url));
  const t = p.suite && [...p.suite.regression, ...p.suite.unit].find((x) => x.id === id);
  if (!t) return null;
  if (t.kind === 'regression') return { ...t, steps: t.steps.map((s) => ({ ...s, label: stepLabel(s) })) };
  return t;
}

// ------------------------------------------------------------- generate

async function generate(url, { regression = true, unit = true, sources = [] } = {}) {
  const origin = originOf(url);
  if (!origin) throw new Error('Open your web app (http or https) first.');
  if (busy.has(origin)) throw new Error('Test Lab is already busy for this site.');
  if (!ai.isConfigured()) throw new Error('Connect an AI model in Settings → AI assistant first.');
  const p = project(origin);
  const ctrl = new AbortController();
  const job = { kind: 'generate', ctrl, progress: { phase: 'regression' } };
  busy.set(origin, job);
  emit(origin, 'busy');
  let pending = '';
  let flushT = null;
  const onText = (chunk) => {
    pending += chunk;
    if (!flushT) flushT = setTimeout(() => { flushT = null; emit(origin, 'gen-text', { text: pending }); pending = ''; }, 120);
  };
  const suite = { generatedAt: Date.now(), model: ai.publicConfig().model || ai.publicConfig().defaultModel, regression: p.suite?.regression || [], unit: p.suite?.unit || [], warnings: [] };
  try {
    if (regression) {
      job.progress = { phase: 'regression' }; emit(origin, 'busy');
      const r = await gen.generateRegression({ origin, recording: p.recording, onText, signal: ctrl.signal });
      suite.regression = r.tests;
      suite.warnings.push(...r.warnings);
    }
    if (unit && sources.length) {
      job.progress = { phase: 'unit' }; emit(origin, 'busy');
      const infos = (await Promise.all(sources.map(sourceInfo))).filter((i) => i.ok);
      let budget = 48000;
      const picked = infos.map((i) => {
        const code = i.code.length > 14000 ? `${i.code.slice(0, 14000)}\n// … (truncated)` : i.code;
        budget -= code.length;
        return budget >= 0 ? { url: i.url, path: i.path, kind: p.recording.moduleHints.includes(i.url) ? 'esm' : i.kind, code } : null;
      }).filter(Boolean);
      if (picked.length < infos.length) suite.warnings.push(`${infos.length - picked.length} source file(s) left out to keep the request a reasonable size`);
      const u = await gen.generateUnit({ origin, sources: picked, onText, signal: ctrl.signal });
      suite.unit = u.files;
      suite.warnings.push(...u.warnings);
    }
    p.suite = suite;
    save(p);
    return state(url).suite;
  } finally {
    clearTimeout(flushT);
    busy.delete(origin);
    emit(origin, 'suite');
  }
}

// ------------------------------------------------------------------ run

function compare(prev, current) {
  if (!prev) return null;
  const before = prev.statuses || {};
  const newFailures = [], fixed = [], newTests = [];
  for (const [k, v] of Object.entries(current)) {
    if (!(k in before)) { newTests.push(k); continue; }
    if (before[k] === 'passed' && v !== 'passed') newFailures.push(k);
    if (before[k] !== 'passed' && v === 'passed') fixed.push(k);
  }
  return { previousRunId: prev.id, previousAt: prev.at, newFailures, fixed, newTests };
}

async function run(url, { signedIn = false } = {}) {
  const origin = originOf(url);
  const p = project(origin);
  if (!p.suite || (!p.suite.regression.length && !p.suite.unit.length)) throw new Error('Generate tests first.');
  if (busy.has(origin)) throw new Error('Test Lab is already busy for this site.');
  const ctrl = new AbortController();
  const total = p.suite.regression.length + p.suite.unit.length;
  const job = { kind: 'run', ctrl, progress: { done: 0, total, current: '' } };
  busy.set(origin, job);
  const id = newId();
  const dir = path.join(root(), 'runs', id);
  fs.mkdirSync(dir, { recursive: true });
  const baseDir = path.join(root(), 'baselines', slug(origin));
  fs.mkdirSync(baseDir, { recursive: true });
  const started = Date.now();
  const secrets = secretsOf(p);
  const tick = (current) => { job.progress = { ...job.progress, current }; emit(origin, 'busy'); };
  const result = {
    id, origin, at: started, model: p.suite.model, sessionMode: signedIn ? 'signed-in' : 'clean',
    app: { version: app.getVersion(), chromium: process.versions.chrome },
    regression: [], unit: [], warnings: [...(p.suite.warnings || [])],
  };
  try {
    for (let i = 0; i < p.suite.regression.length; i++) {
      const test = p.suite.regression[i];
      tick(test.name);
      const key = keyOf(test.name);
      const basePath = path.join(baseDir, `${key}.png`);
      const ses = signedIn ? session.defaultSession : session.fromPartition(`testlab-${id}-${i}`);
      const r = await runRegressionTest(test, {
        origin, ses, secrets, signal: ctrl.signal,
        baselinePng: fs.existsSync(basePath) ? fs.readFileSync(basePath) : null,
        onStep: () => {},
      });
      if (r.shotJpeg) { fs.writeFileSync(path.join(dir, `${key}.jpg`), r.shotJpeg); r.shot = `${key}.jpg`; }
      if (r.diffJpeg) { fs.writeFileSync(path.join(dir, `${key}-diff.jpg`), r.diffJpeg); r.diff = `${key}-diff.jpg`; }
      if (r.shotPng) {
        if (!fs.existsSync(basePath)) { fs.writeFileSync(basePath, r.shotPng); r.visual = { pct: 0, changed: false, baseline: 'created' }; }
        else if (r.visual?.changed) fs.writeFileSync(path.join(dir, `${key}.png`), r.shotPng); // kept so it can become the new baseline
      }
      if (r.visual && !r.visual.baseline) r.visual.baseline = 'compared';
      delete r.shotJpeg; delete r.diffJpeg; delete r.shotPng;
      if (!signedIn) ses.clearStorageData().catch(() => {});
      result.regression.push(r);
      job.progress.done++;
      emit(origin, 'busy');
    }
    if (p.suite.unit.length && !ctrl.signal.aborted) {
      tick('Unit tests');
      const firstPage = p.recording.steps.find((s) => s.action === 'goto' && originOf(s.url) === origin);
      result.unit = await runUnitFiles(p.suite.unit, {
        origin, pageUrl: firstPage ? firstPage.url : `${origin}/`, runId: id, signal: ctrl.signal,
        onFile: (f) => { job.progress.done++; tick(f.name); },
      });
    }
  } finally {
    busy.delete(origin);
  }

  // Totals, comparison with the previous run, and aggregated issues.
  const statuses = {};
  const reg = { total: 0, passed: 0, failed: 0 }, unitT = { total: 0, passed: 0, failed: 0 };
  let skipped = 0, errors = 0;
  for (const r of result.regression) {
    reg.total++; statuses[r.name] = r.status;
    if (r.status === 'passed') reg.passed++; else if (r.status === 'cancelled') skipped++; else reg.failed++;
  }
  for (const f of result.unit) {
    if (f.status === 'error') { errors++; statuses[`${f.name} (file)`] = 'error'; continue; }
    for (const t of f.results) {
      const k = `${f.name} › ${[...t.suite, t.name].join(' › ')}`;
      statuses[k] = t.status;
      if (t.status === 'skipped' || t.status === 'todo') { skipped++; continue; }
      unitT.total++;
      if (t.status === 'passed') unitT.passed++; else unitT.failed++;
    }
  }
  result.ms = Date.now() - started;
  result.totals = {
    tests: reg.total + unitT.total + skipped + errors, passed: reg.passed + unitT.passed, failed: reg.failed + unitT.failed, errors, skipped,
    visualChanges: result.regression.filter((r) => r.visual?.changed).length, regression: reg, unit: unitT,
  };
  result.comparison = compare(p.runs[0], statuses);
  const fr = new Map(), ce = new Map();
  for (const r of result.regression) {
    for (const f of r.failedRequests || []) { const u = f.url.replace(origin, ''); const k = `${f.method} ${u} ${f.status}`; fr.set(k, { method: f.method, url: u, status: f.status, error: f.error, count: (fr.get(k)?.count || 0) + 1 }); }
    for (const e of r.consoleErrors || []) ce.set(e, { message: e, count: (ce.get(e)?.count || 0) + 1 });
  }
  result.issues = { failedRequests: [...fr.values()], consoleErrors: [...ce.values()] };
  result.summaryPending = ai.isConfigured();
  fs.writeFileSync(path.join(dir, 'run.json'), JSON.stringify(result));

  p.runs.unshift({ id, at: result.at, ms: result.ms, totals: result.totals, statuses, newFailures: result.comparison?.newFailures.length || 0 });
  for (const old of p.runs.splice(MAX_RUNS)) fs.rmSync(path.join(root(), 'runs', old.id), { recursive: true, force: true });
  save(p);
  emit(origin, 'run-done', { runId: id });

  // AI summary, written after the results are already available.
  if (result.summaryPending) {
    gen.summarizeRun(result).then((md) => { result.summary = md.trim(); }).catch((e) => { result.warnings.push(`AI summary unavailable: ${e.message}`); })
      .finally(() => { result.summaryPending = false; fs.writeFileSync(path.join(dir, 'run.json'), JSON.stringify(result)); emit(origin, 'summary', { runId: id }); });
  }
  return runSummary(p.runs[0]);
}

// ------------------------------------------------------------------ misc

function readRun(id) {
  if (!/^[\w-]+$/.test(String(id))) return null;
  try { return JSON.parse(fs.readFileSync(path.join(root(), 'runs', id, 'run.json'), 'utf8')); } catch { return null; }
}
function runFile(id, f) {
  if (!/^[\w-]+$/.test(String(id)) || !/^[\w.-]+\.(jpg|png)$/.test(String(f))) return null;
  const file = path.join(root(), 'runs', id, f);
  return fs.existsSync(file) ? file : null;
}
function acceptBaseline(runId, testName) {
  const r = readRun(runId);
  if (!r) return false;
  const key = keyOf(testName);
  const src = path.join(root(), 'runs', runId, `${key}.png`);
  if (!fs.existsSync(src)) return false;
  const dst = path.join(root(), 'baselines', slug(r.origin), `${key}.png`);
  fs.copyFileSync(src, dst);
  return true;
}
async function downloadReport(runId, parentWin) {
  const r = readRun(runId);
  if (!r) throw new Error('Report not found');
  const html = exporters.standaloneReport(r, path.join(root(), 'runs', runId), PAGES_DIR);
  const { canceled, filePath } = await dialog.showSaveDialog(parentWin || undefined, {
    title: 'Save test report', defaultPath: path.join(app.getPath('downloads'), `test-report-${slug(r.origin)}-${runId}.html`),
    filters: [{ name: 'HTML report', extensions: ['html'] }],
  });
  if (canceled || !filePath) return null;
  fs.writeFileSync(filePath, html);
  shell.showItemInFolder(filePath);
  return filePath;
}
async function exportSuite(url, { dir, parentWin } = {}) {
  const p = project(originOf(url));
  if (!p.suite) throw new Error('Generate tests first.');
  let target = dir;
  if (!target) {
    const r = await dialog.showOpenDialog(parentWin || undefined, { title: 'Export tests to your project folder', properties: ['openDirectory', 'createDirectory'] });
    if (r.canceled || !r.filePaths[0]) return null;
    target = r.filePaths[0];
  }
  return exporters.writeExport(target, { origin: p.origin, suite: p.suite });
}

// --------------------------------------------------------------- public

module.exports = {
  events,
  init(s, d) {
    store = s;
    deps = { ...deps, ...d };
    devOrigins = new Set(store.get('devModeOrigins') || []);
    ipcMain.on('testlab:hello', (e, url) => {
      e.returnValue = deps.isTab(e.sender) && e.sender.session === session.defaultSession && isRecording(originOf(url));
    });
    ipcMain.on('testlab:event', (e, ev) => {
      if (!ev || !deps.isTab(e.sender) || e.sender.session !== session.defaultSession) return;
      const origin = originOf(e.senderFrame?.url || ev.url);
      if (!isRecording(origin)) return;
      ingest(project(origin), e.sender, ev);
    });
  },
  attachSession(ses) { ses.registerPreloadScript({ id: 'cove-testlab', type: 'frame', filePath: PRELOAD }); },
  isDevUrl: (url) => devOrigins.has(originOf(url)),
  setDevMode(url, on) {
    const origin = originOf(url);
    if (!origin) throw new Error('Dev mode works on http and https sites.');
    if (on) { devOrigins.add(origin); const p = project(origin); p.recording.paused = false; p.recording.nextFlow = true; save(p); } else devOrigins.delete(origin);
    store.set('devModeOrigins', [...devOrigins]);
    broadcastRecording(origin);
    deps.onDevModeChanged();
    emit(origin, 'devmode');
    return state(url);
  },
  setPaused(url, paused) {
    const p = project(originOf(url));
    p.recording.paused = !!paused;
    if (!paused) p.recording.nextFlow = true;
    save(p);
    broadcastRecording(p.origin);
    emit(p.origin, 'recording');
    return state(url);
  },
  newFlow(url) { const p = project(originOf(url)); p.recording.nextFlow = true; save(p); emit(p.origin, 'recording'); return state(url); },
  clearRecording(url) { const p = project(originOf(url)); p.recording.steps = []; p.recording.nextFlow = true; save(p); emit(p.origin, 'recording'); return state(url); },
  removeTest(url, id) {
    const p = project(originOf(url));
    if (p.suite) { p.suite.regression = p.suite.regression.filter((t) => t.id !== id); p.suite.unit = p.suite.unit.filter((t) => t.id !== id); save(p); }
    emit(p.origin, 'suite');
    return state(url);
  },
  cancel(url) { busy.get(originOf(url))?.ctrl.abort(); },
  // Hooks from the tab (main.js): console errors and in-page (SPA) navigations.
  onConsole(wc, ...args) {
    const origin = originOf(wc.getURL());
    if (!isRecording(origin)) return;
    const e = args[0];
    const level = typeof args[1] === 'number' ? (args[1] >= 3 ? 'error' : 'other') : e?.level;
    const message = typeof args[1] === 'number' ? args[2] : e?.message;
    if (level !== 'error' || !message || NOISE.test(message)) return;
    const p = project(origin);
    const last = lastStepOn(p, wc.id);
    if (!last) return;
    (last.errors ||= []).length < 10 && last.errors.push(String(message).split('\n')[0].slice(0, 300));
    save(p);
    notifyRecording(origin);
  },
  onInPageNav(wc, url) {
    const origin = originOf(url);
    if (!isRecording(origin)) return;
    onPage(project(origin), wc.id, url, Date.now());
    notifyRecording(origin);
  },
  state, testDetail, listSources, generate, run, readRun, runFile, acceptBaseline, downloadReport, exportSuite,
  abortAll() { for (const b of busy.values()) b.ctrl.abort(); },
  describeTarget,
};
