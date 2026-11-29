// Export a Test Lab suite as files that run in CI, and a run as a standalone
// HTML report. Playwright code is generated here from the validated steps
// (not written by the model), so it is always well-formed.
const fs = require('fs');
const path = require('path');

const q = (s) => JSON.stringify(String(s));
const reEscape = (s) => String(s).replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
const secretEnv = (name) => `COVE_SECRET_${String(name).toUpperCase().replace(/[^A-Z0-9]+/g, '_')}`;

function valueExpr(v) {
  const s = String(v ?? '');
  if (!/\{\{secret:/.test(s)) return q(s);
  const parts = s.split(/(\{\{secret:[\w.-]+\}\})/).filter(Boolean).map((p) => {
    const m = /^\{\{secret:([\w.-]+)\}\}$/.exec(p);
    return m ? `process.env.${secretEnv(m[1])} ?? ''` : q(p);
  });
  return parts.join(' + ');
}

function locator(t, { first = true } = {}) {
  let l;
  if (t.testId) l = `page.getByTestId(${q(t.testId)})`;
  else if (t.id) l = `page.locator(${q(`#${t.id}`)})`;
  else if (t.role && t.name) l = `page.getByRole(${q(t.role)}, { name: ${q(t.name)} })`;
  else if (t.label) l = `page.getByLabel(${q(t.label)})`;
  else if (t.placeholder) l = `page.getByPlaceholder(${q(t.placeholder)})`;
  else if (t.text) l = `page.getByText(${q(t.text)}, { exact: true })`;
  else if (t.role) l = `page.getByRole(${q(t.role)})`;
  else l = `page.locator(${q(t.css)})`;
  if (t.nth) return `${l}.nth(${Number(t.nth)})`;
  return first ? `${l}.first()` : l;
}

function urlRegex(pattern) {
  const p = String(pattern);
  if (p.includes('*')) return `new RegExp(${q(`${p.split('*').map(reEscape).join('.*')}(\\?.*)?$`)})`;
  return `new RegExp(${q(`${reEscape(p)}(\\?.*)?$`)})`;
}
function statusExpr(s) {
  if (s === undefined) return 'r.status() < 400';
  if (typeof s === 'string') return `String(r.status())[0] === ${q(s[0])}`;
  return `r.status() === ${Number(s)}`;
}

function toPlaywright(tests, origin) {
  const body = tests.map((t) => {
    const needs = new Set(t.steps.map((s) => s.action));
    const lines = [];
    if (needs.has('expectResponse')) lines.push("const responses = [];", "page.on('response', (r) => responses.push(r));");
    if (needs.has('expectNoConsoleErrors')) {
      lines.push('const consoleErrors = [];', "page.on('pageerror', (e) => consoleErrors.push(e.message));",
        "page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) consoleErrors.push(m.text()); });");
    }
    if (needs.has('expectNoFailedRequests')) {
      lines.push('const failedRequests = [];', "page.on('response', (r) => { if (r.status() >= 500) failedRequests.push(`${r.request().method()} ${r.url()} → ${r.status()}`); });",
        "page.on('requestfailed', (r) => { if (!/favicon/.test(r.url())) failedRequests.push(`${r.method()} ${r.url()} → ${r.failure()?.errorText}`); });");
    }
    for (const s of t.steps) {
      switch (s.action) {
        case 'goto': lines.push(`await page.goto(BASE_URL + ${q(s.url)});`); break;
        case 'click': lines.push(`await ${locator(s.target)}.click();`); break;
        case 'fill': lines.push(`await ${locator(s.target)}.fill(${valueExpr(s.value)});`); break;
        case 'select': lines.push(`await ${locator(s.target)}.selectOption({ label: ${q(s.value)} });`); break;
        case 'check': lines.push(`await ${locator(s.target)}.check();`); break;
        case 'uncheck': lines.push(`await ${locator(s.target)}.uncheck();`); break;
        case 'press': lines.push(`await page.keyboard.press(${q(s.key)});`); break;
        case 'wait': lines.push(`await page.waitForTimeout(${Number(s.ms) || 500});`); break;
        case 'expectText': lines.push(`await expect(page.getByText(${q(s.text)}).first()).toBeVisible();`); break;
        case 'expectNotText': lines.push(`await expect(page.getByText(${q(s.text)})).toHaveCount(0);`); break;
        case 'expectVisible': lines.push(`await expect(${locator(s.target)}).toBeVisible();`); break;
        case 'expectHidden': lines.push(`await expect(${locator(s.target, { first: false })}).toHaveCount(0);`); break;
        case 'expectUrl': lines.push(`await expect(page).toHaveURL(${urlRegex(s.url)});`); break;
        case 'expectTitle': lines.push(`await expect(page).toHaveTitle(new RegExp(${q(reEscape(s.text))}, 'i'));`); break;
        case 'expectCount': lines.push(`await expect(${locator(s.target, { first: false })}).toHaveCount(${Number(s.count)});`); break;
        case 'expectResponse':
          lines.push(`await expect.poll(() => responses.some((r) => ${s.method ? `r.request().method() === ${q(s.method)} && ` : ''}${urlRegex(s.url)}.test(new URL(r.url()).pathname + new URL(r.url()).search) && ${statusExpr(s.status)})).toBe(true);`);
          break;
        case 'expectNoConsoleErrors': lines.push('expect(consoleErrors).toEqual([]);'); break;
        case 'expectNoFailedRequests': lines.push('expect(failedRequests).toEqual([]);'); break;
        default: lines.push(`// unsupported step: ${s.action}`);
      }
    }
    const doc = t.description ? `  // ${t.description.replace(/\n/g, ' ')}\n` : '';
    return `${doc}  test(${q(t.name)}, async ({ page }) => {\n${lines.map((l) => `    ${l}`).join('\n')}\n  });`;
  }).join('\n\n');
  return `// Regression tests for ${origin}, generated by Cove Test Lab.
// Run:  BASE_URL=${origin} npx playwright test ${'tests/cove/regression.spec.js'}
// Secrets recorded in Test Lab are read from environment variables (COVE_SECRET_*).
import { test, expect } from '@playwright/test';

const BASE_URL = process.env.BASE_URL || ${q(origin)};

test.describe(${q(`Regression — ${origin.replace(/^https?:\/\//, '')}`)}, () => {
${body}
});
`;
}

// Vitest file: framework imports added, module URLs mapped to project paths
// (correct for Vite dev servers and static sites, where URL path = file path).
function toVitest(file, origin) {
  let code = String(file.code)
    .replace(/^\s*import\s+[\s\S]*?\s+from\s+(['"])(vitest|@jest\/globals|jest)\1\s*;?\n?/gm, '')
    .replace(/(from\s+|import\s*\(\s*|import\s+)(['"])([^'"]+)\2/g, (m, pre, quote, spec) => {
      let p = spec;
      if (spec.startsWith(origin)) p = spec.slice(origin.length);
      if (p.startsWith('/')) p = `../../..${p}`;
      return `${pre}${quote}${p}${quote}`;
    });
  const header = `// Unit tests for ${file.source}, generated by Cove Test Lab.
// Run:  npx vitest run tests/cove/unit
${file.module === 'classic' ? '// Note: this module is a classic script. Load it into the global scope in your Vitest setup file before running.\n' : ''}import { describe, it, test, expect, vi, beforeEach, afterEach, beforeAll, afterAll } from 'vitest';
`;
  return `${header}\n${code.trim()}\n`;
}

function writeExport(dir, { origin, suite }) {
  const base = path.join(dir, 'tests', 'cove');
  const written = [];
  fs.mkdirSync(base, { recursive: true });
  const put = (rel, text) => { const f = path.join(base, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); written.push(path.relative(dir, f)); };
  if (suite.regression?.length) put('regression.spec.js', toPlaywright(suite.regression, origin));
  for (const f of suite.unit || []) put(path.join('unit', f.name.endsWith('.test.js') ? f.name : `${f.name.replace(/\.\w+$/, '')}.test.js`), toVitest(f, origin));
  put('cove-suite.json', JSON.stringify({ origin, generatedAt: suite.generatedAt, model: suite.model, regression: suite.regression, unit: suite.unit }, null, 2));
  put('README.md', `# Cove Test Lab suite

Generated for ${origin} on ${new Date(suite.generatedAt || Date.now()).toLocaleString()}${suite.model ? ` with ${suite.model}` : ''}.

- \`regression.spec.js\` — end-to-end regression tests for Playwright:
  \`npm i -D @playwright/test && npx playwright install chromium\`, then \`BASE_URL=${origin} npx playwright test tests/cove/regression.spec.js\`
- \`unit/*.test.js\` — unit tests for Vitest: \`npm i -D vitest\`, then \`npx vitest run tests/cove/unit\`
- \`cove-suite.json\` — the suite in Test Lab's own format.

Secrets recorded in Test Lab (passwords and similar) are never written to these files. Provide them as \`COVE_SECRET_<NAME>\` environment variables.
`);
  return { dir: base, files: written };
}

// Self-contained HTML report: the report page's CSS and JS inlined, run data and
// screenshots embedded, so it can be emailed or attached to a ticket.
function standaloneReport(run, runDir, pagesDir) {
  const css = fs.readFileSync(path.join(pagesDir, 'tests', 'report.css'), 'utf8');
  const base = fs.readFileSync(path.join(pagesDir, 'shared', 'base.css'), 'utf8');
  const js = fs.readFileSync(path.join(pagesDir, 'tests', 'report.js'), 'utf8');
  const logo = fs.readFileSync(path.join(pagesDir, 'shared', 'logo.svg'), 'utf8');
  const images = {};
  const embed = (f) => {
    if (!f || images[f]) return;
    const file = path.join(runDir, path.basename(f));
    if (fs.existsSync(file)) images[f] = `data:image/jpeg;base64,${fs.readFileSync(file).toString('base64')}`;
  };
  for (const t of run.regression || []) { embed(t.shot); embed(t.diff); }
  const logoUrl = `data:image/svg+xml;base64,${Buffer.from(logo).toString('base64')}`;
  const data = JSON.stringify({ run, images, logo: logoUrl }).replace(/</g, '\\u003c');
  const html = fs.readFileSync(path.join(pagesDir, 'tests', 'index.html'), 'utf8')
    .replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, '')
    .replace(/<link rel="icon"[^>]*>/, `<link rel="icon" href="${logoUrl}" />`)
    .replace('src="cove://shared/logo.svg"', `src="${logoUrl}"`)
    .replace(/<link rel="stylesheet" href="cove:\/\/shared\/base.css" \/>/, `<style>${base}</style>`)
    .replace(/<link rel="stylesheet" href="report.css" \/>/, `<style>${css}</style>`)
    .replace(/<script src="report.js"><\/script>/, `<script>window.__REPORT__ = ${data};</script>\n<script>${js}</script>`);
  return html;
}

module.exports = { toPlaywright, toVitest, writeExport, standaloneReport, secretEnv };
