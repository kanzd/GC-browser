// AI test generation for Test Lab: turns a Dev-mode recording into declarative
// regression tests, and the app's own JavaScript modules into unit tests. Model
// output is never trusted as-is: it's parsed, validated against a fixed schema,
// and anything outside it is dropped with a warning the user can see.
const ai = require('../ai');

const ACTIONS = new Set([
  'goto', 'click', 'fill', 'select', 'check', 'uncheck', 'press', 'wait',
  'expectText', 'expectNotText', 'expectVisible', 'expectHidden', 'expectUrl', 'expectTitle', 'expectCount',
  'expectResponse', 'expectNoConsoleErrors', 'expectNoFailedRequests',
]);
const TARGET_KEYS = ['testId', 'id', 'role', 'name', 'label', 'placeholder', 'text', 'css', 'nth'];
const KEYS = new Set(['Enter', 'Escape', 'Tab']);

// ------------------------------------------------------------ helpers

function extractJson(text) {
  const fenced = [...String(text).matchAll(/```(?:json)?\s*([\s\S]*?)```/g)].map((m) => m[1]);
  const candidates = fenced.length ? fenced : [];
  const s = String(text);
  const first = s.indexOf('{'), last = s.lastIndexOf('}');
  if (first >= 0 && last > first) candidates.push(s.slice(first, last + 1));
  for (const c of candidates) {
    try { return JSON.parse(c); } catch { /* try the next one */ }
  }
  throw new Error('The model did not return valid JSON. Try again, or use a more capable model.');
}

const short = (s, n) => String(s ?? '').slice(0, n);

function cleanTarget(t) {
  if (!t || typeof t !== 'object') return null;
  const out = {};
  for (const k of TARGET_KEYS) if (t[k] !== undefined && t[k] !== null && t[k] !== '') out[k] = k === 'nth' ? Number(t[k]) || 0 : short(t[k], 200);
  return Object.keys(out).some((k) => k !== 'nth') ? out : null;
}

// Compact, AI-friendly view of a recording. Secret values never leave the machine:
// they appear only as {{secret:NAME}} placeholders.
function compactRecording(rec, origin) {
  const rel = (u) => { try { const x = new URL(u); return x.origin === origin ? x.pathname + x.search : u; } catch { return u; } };
  const strip = (t) => { if (!t) return undefined; const { css, tag, type, ...rest } = t; return { ...rest, ...(rest.testId || rest.role || rest.label || rest.placeholder || rest.text ? {} : { css }) }; };
  return rec.steps.slice(-160).map((s, i) => {
    const out = { i: i + 1, action: s.action, page: rel(s.url) };
    if (s.action === 'goto') out.url = rel(s.url);
    if (s.target) out.target = strip(s.target);
    if (s.action === 'fill') out.value = s.secretKey ? `{{secret:${s.secretKey}}}` : short(s.value, 200);
    if (s.action === 'select') out.value = short(s.value, 120);
    if (s.action === 'press') out.key = s.key;
    if (s.flowStart) out.newFlow = true;
    const result = {};
    if (s.navigatedTo) result.navigatedTo = rel(s.navigatedTo);
    if (s.after) {
      result.headings = s.after.headings;
      if (s.after.messages?.length) result.messages = s.after.messages;
      result.title = s.after.title;
      result.visibleText = short(s.after.text, 400);
    }
    if (s.net?.length) result.requests = s.net.slice(0, 12).map((r) => `${r.method || ''} ${rel(r.url)} → ${r.status || 'failed'}`.trim());
    if (s.errors?.length) result.consoleErrors = s.errors.slice(0, 5).map((e) => short(e, 200));
    if (Object.keys(result).length) out.result = result;
    return out;
  });
}

// ------------------------------------------------------- regression

const REGRESSION_SYSTEM = `You are a senior QA automation engineer. You turn a recorded browser session of a web application into automated end-to-end regression tests.

The recording is a JSON array of steps the developer performed, each with the page state observed afterwards (headings, messages, visible text, network requests, console errors).

Reply with ONLY a JSON object inside a single \`\`\`json code block, matching:
{
  "tests": [
    {
      "name": "short imperative title, e.g. 'Create a new order'",
      "description": "one sentence: what this test protects",
      "type": "flow" | "exploratory",
      "steps": [ step, ... ]
    }
  ]
}

Allowed steps (use exactly these shapes):
  {"action":"goto","url":"/path"}                       — every test MUST start with goto
  {"action":"click","target":TARGET}
  {"action":"fill","target":TARGET,"value":"text"}
  {"action":"select","target":TARGET,"value":"visible option text"}
  {"action":"check","target":TARGET} / {"action":"uncheck","target":TARGET}
  {"action":"press","key":"Enter"|"Escape"|"Tab"}
  {"action":"expectText","text":"text that must be visible"}
  {"action":"expectNotText","text":"text that must NOT be visible"}
  {"action":"expectVisible","target":TARGET} / {"action":"expectHidden","target":TARGET}
  {"action":"expectUrl","url":"/path or /path/* pattern"}
  {"action":"expectTitle","text":"page title text"}
  {"action":"expectCount","target":TARGET,"count":3}
  {"action":"expectResponse","method":"POST","url":"/api/path","status":201}   — status may be a number or "2xx"
  {"action":"expectNoConsoleErrors"}
  {"action":"expectNoFailedRequests"}                   — no 5xx responses and no network errors

TARGET is an object copied from the recording's "target" fields (testId, role, name, label, placeholder, text, css, nth). Never invent selectors.

Rules:
1. Split the recording into the distinct user flows it contains (search, filter, create, edit, …). Write one "flow" test per flow, replaying the recorded steps.
2. Assertions must come from what the recording actually observed (results.headings, messages, visibleText, navigatedTo, requests). Never invent UI text. Prefer stable text (headings, labels, success messages) over volatile data (timestamps, generated IDs, counts that change). Every flow test needs at least two assertions, including the outcome of the flow.
3. Use {{secret:NAME}} placeholders exactly as they appear; never replace them with real values.
4. If the recording shows failed requests (status 0 or ≥ 500) or console errors, add one test that loads the affected page and asserts expectNoFailedRequests and expectNoConsoleErrors. Name it after the page (e.g. "Dashboard loads without server errors"). It is expected to fail today — that is the point.
5. Add up to 3 "exploratory" tests: variations of recorded flows (empty or unusual input, different filter values). Use only assertions that must hold regardless of input: expectNoConsoleErrors, expectNoFailedRequests, expectVisible of controls seen in the recording, or messages the recording proves exist.
6. At most 10 tests in total. Keep tests independent: each starts with goto and sets up what it needs.`;

function validateRegression(json, origin) {
  const warnings = [];
  const tests = [];
  const list = Array.isArray(json?.tests) ? json.tests : [];
  if (!list.length) throw new Error('The model returned no regression tests.');
  list.slice(0, 12).forEach((t, ti) => {
    const steps = [];
    (Array.isArray(t.steps) ? t.steps : []).forEach((s, si) => {
      const action = s && s.action;
      const where = `test ${ti + 1}, step ${si + 1}`;
      if (!ACTIONS.has(action)) { warnings.push(`${where}: unknown action "${short(action, 30)}" removed`); return; }
      const step = { action };
      if (['click', 'fill', 'select', 'check', 'uncheck', 'expectVisible', 'expectHidden', 'expectCount'].includes(action)) {
        step.target = cleanTarget(s.target);
        if (!step.target) { warnings.push(`${where}: ${action} without a usable target removed`); return; }
      }
      if (action === 'goto' || action === 'expectUrl') {
        let url = short(s.url || '/', 2000);
        if (action === 'goto') {
          try {
            const u = new URL(url, origin);
            if (u.origin !== origin) { warnings.push(`${where}: goto to another site (${u.origin}) removed`); return; }
            url = u.pathname + u.search + u.hash;
          } catch { warnings.push(`${where}: invalid URL removed`); return; }
        }
        step.url = url;
      }
      if (['fill', 'select'].includes(action)) step.value = short(s.value ?? '', 500);
      if (['expectText', 'expectNotText', 'expectTitle'].includes(action)) {
        step.text = short(s.text, 300);
        if (!step.text) { warnings.push(`${where}: ${action} without text removed`); return; }
      }
      if (action === 'press') { if (!KEYS.has(s.key)) { warnings.push(`${where}: unsupported key "${short(s.key, 20)}" removed`); return; } step.key = s.key; }
      if (action === 'wait') step.ms = Math.min(Math.max(Number(s.ms) || 500, 50), 5000);
      if (action === 'expectCount') step.count = Math.max(0, Number(s.count) || 0);
      if (action === 'expectResponse') {
        step.url = short(s.url, 500);
        if (!step.url) { warnings.push(`${where}: expectResponse without url removed`); return; }
        if (s.method) step.method = short(String(s.method).toUpperCase(), 10);
        if (s.status !== undefined) step.status = /^[1-5]xx$/i.test(String(s.status)) ? String(s.status).toLowerCase() : Number(s.status) || undefined;
      }
      steps.push(step);
    });
    if (!steps.length) { warnings.push(`test ${ti + 1}: no valid steps, removed`); return; }
    if (steps[0].action !== 'goto') steps.unshift({ action: 'goto', url: '/' });
    if (!steps.some((s) => s.action.startsWith('expect'))) warnings.push(`"${short(t.name, 60)}": has no assertions`);
    tests.push({
      id: `r${ti + 1}-${Math.random().toString(36).slice(2, 7)}`,
      kind: 'regression',
      name: short(t.name || `Test ${ti + 1}`, 120),
      description: short(t.description, 300),
      type: t.type === 'exploratory' ? 'exploratory' : 'flow',
      steps,
    });
  });
  if (!tests.length) throw new Error('None of the generated regression tests were valid.');
  return { tests, warnings };
}

async function generateRegression({ origin, recording, onText, signal }) {
  const steps = compactRecording(recording, origin);
  if (!steps.length) throw new Error('Nothing recorded yet. Use your app with Dev mode on, then generate tests.');
  const user = `Application: ${origin}\n\nRecorded session (${steps.length} steps):\n${JSON.stringify(steps, null, 1)}`;
  const raw = await ai.stream({ system: REGRESSION_SYSTEM, messages: [{ role: 'user', content: user }], onText, signal, maxTokens: 8000 });
  return { ...validateRegression(extractJson(raw), origin), raw };
}

// -------------------------------------------------------------- unit

const UNIT_SYSTEM = `You are a senior JavaScript engineer writing unit tests for a web application's own modules.

You get the source of one or more modules, each with the exact import SPECIFIER to use and whether it is an ES module ("esm") or a classic script whose top-level functions are globals ("classic").

Reply with ONLY a JSON object inside a single \`\`\`json code block, matching:
{ "files": [ { "source": "/path/of/module.js", "name": "module.test.js", "code": "…test file source…" } ] }

Test file rules:
- Plain modern JavaScript (no TypeScript, no JSX).
- For "esm" modules import what you test with the exact specifier given, e.g.  import { formatPrice } from 'http://localhost:3000/src/utils/money.js';
  For "classic" scripts do not import; call the global functions directly.
- Use the Jest/Vitest API as globals: describe, it/test (also .each, .skip, .todo), expect, beforeEach, afterEach, beforeAll, afterAll, vi.fn, vi.spyOn.
  Matchers available: toBe, toEqual, toStrictEqual, toBeTruthy, toBeFalsy, toBeNull, toBeUndefined, toBeDefined, toBeNaN, toBeGreaterThan(OrEqual), toBeLessThan(OrEqual), toBeCloseTo, toBeInstanceOf, toBeTypeOf, toContain, toContainEqual, toHaveLength, toMatch, toMatchObject, toHaveProperty, toThrow, toHaveBeenCalled(Times/With), toHaveBeenLastCalledWith, toHaveReturnedWith, plus .not, .resolves, .rejects, and expect.any/anything/stringContaining/stringMatching/objectContaining/arrayContaining.
- Test exported functions and pure logic only. No DOM rendering, no network, no real timers, no randomness without mocking.
- Cover the normal case and edge cases: empty and boundary values, null/undefined, invalid input, rounding, ordering.
- Assert the behaviour each function is clearly meant to have (from its name, comments and how it's used). Where the code contradicts that, still write the test — it will fail and flag a likely bug — and put a comment directly above it starting with "// Possible bug:".
- 3–8 focused tests per function, descriptive names. One file per module.`;

function validateUnit(json, sources) {
  const warnings = [];
  const known = new Map(sources.map((s) => [s.path, s]));
  const files = [];
  (Array.isArray(json?.files) ? json.files : []).slice(0, 12).forEach((f, i) => {
    const code = String(f?.code || '');
    if (!code.trim()) { warnings.push(`unit file ${i + 1}: empty, removed`); return; }
    if (!/\b(it|test)\s*(\.each\s*\(|\()/.test(code)) { warnings.push(`unit file ${i + 1}: contains no tests, removed`); return; }
    const src = known.get(f.source) || sources.find((s) => s.url === f.source) || sources[i] || sources[0];
    files.push({
      id: `u${i + 1}-${Math.random().toString(36).slice(2, 7)}`,
      kind: 'unit',
      name: short(f.name || `${src.path.split('/').pop().replace(/\.\w+$/, '')}.test.js`, 120).replace(/[^\w.-]+/g, '-'),
      source: src.path,
      sourceUrl: src.url,
      module: src.kind,
      code: code.slice(0, 60000),
    });
  });
  if (!files.length) throw new Error('The model returned no usable unit test files.');
  return { files, warnings };
}

async function generateUnit({ origin, sources, onText, signal }) {
  if (!sources.length) throw new Error('Choose at least one source file for unit tests.');
  const body = sources.map((s) => `### ${s.path}\nSPECIFIER: ${s.kind === 'esm' ? s.url : '(classic script — functions are globals)'}\nKIND: ${s.kind}\n\`\`\`js\n${s.code}\n\`\`\``).join('\n\n');
  const user = `Application: ${origin}\n\nModules to test:\n\n${body}`;
  const raw = await ai.stream({ system: UNIT_SYSTEM, messages: [{ role: 'user', content: user }], onText, signal, maxTokens: 12000 });
  return { ...validateUnit(extractJson(raw), sources), raw };
}

// ---------------------------------------------------- run summary

const SUMMARY_SYSTEM = `You review automated test results for a web application and write the summary section of a test report for its developers.
Write 3–6 short Markdown bullet points: overall health; each regression since the previous run; the most likely cause of each failure using the evidence given (failed requests, console errors, assertion messages); what to fix first. Be specific and brief. Do not repeat the raw numbers table. No headings.`;

async function summarizeRun(run, { signal } = {}) {
  const compact = {
    app: run.origin,
    totals: run.totals,
    regressionsSincePreviousRun: run.comparison?.newFailures || [],
    fixedSincePreviousRun: run.comparison?.fixed || [],
    failedRegressionTests: run.regression.filter((t) => t.status === 'failed').map((t) => ({ name: t.name, failure: t.failure, failedRequests: t.failedRequests?.slice(0, 5), consoleErrors: t.consoleErrors?.slice(0, 3) })),
    failedUnitTests: run.unit.flatMap((f) => (f.results || []).filter((r) => r.status === 'failed').map((r) => ({ file: f.name, test: [...r.suite, r.name].join(' › '), error: short(r.error, 300) })).concat(f.error ? [{ file: f.name, error: f.error }] : [])).slice(0, 15),
    visualChanges: run.regression.filter((t) => t.visual?.changed).map((t) => ({ name: t.name, pct: t.visual.pct })),
  };
  return ai.stream({ system: SUMMARY_SYSTEM, messages: [{ role: 'user', content: JSON.stringify(compact, null, 1) }], signal, maxTokens: 1200 });
}

module.exports = { generateRegression, generateUnit, summarizeRun, extractJson, validateRegression, validateUnit, compactRecording };
