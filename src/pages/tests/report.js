/* Test Lab report page. Works in two modes:
   - inside Cove (cove://tests/?run=ID): data from /api/test-run
   - standalone download: data embedded as window.__REPORT__ */
(async () => {
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const ms = (n) => (n == null ? '' : n < 1000 ? `${Math.round(n)} ms` : `${(n / 1000).toFixed(1)} s`);
  const embedded = window.__REPORT__;
  const runId = new URLSearchParams(location.search).get('run');

  async function load() {
    if (embedded) return embedded.run;
    const r = await fetch(`/api/test-run?id=${encodeURIComponent(runId || '')}`);
    if (!r.ok) throw new Error('Report not found');
    return r.json();
  }
  const img = (run, f) => (embedded ? embedded.images[f] : `/api/test-file?run=${encodeURIComponent(run.id)}&f=${encodeURIComponent(f)}`);
  if (embedded) $('logo').src = embedded.logo;

  function md(src) {
    const blocks = [];
    let s = String(src).replace(/```[\w-]*\n?([\s\S]*?)(```|$)/g, (_, c) => { blocks.push(c); return `\u0000${blocks.length - 1}\u0000`; });
    s = esc(s).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/`([^`\n]+)`/g, '<code>$1</code>')
      .replace(/^(?:[-*] .+\n?)+/gm, (m) => `<ul>${m.trim().split('\n').map((l) => `<li>${l.replace(/^[-*] /, '')}</li>`).join('')}</ul>`)
      .split(/\n{2,}/).map((p) => (/^<ul>|^\u0000/.test(p.trim()) ? p : `<p>${p.replace(/\n/g, '<br>')}</p>`)).join('');
    return s.replace(/\u0000(\d+)\u0000/g, (_, i) => `<pre><code>${esc(blocks[Number(i)])}</code></pre>`);
  }
  const icon = (status) => `<span class="icon ${esc(status)}">${status === 'passed' ? '✓' : status === 'failed' || status === 'error' ? '✕' : '–'}</span>`;

  function render(run) {
    const t = run.totals;
    const verdict = t.failed + t.errors > 0 ? ['Failing', 'bad'] : t.visualChanges > 0 ? ['Passing, with visual changes', 'warn'] : ['Passing', 'ok'];
    const rate = t.tests ? (t.passed / Math.max(1, t.tests - t.skipped)) : 0;
    document.title = `Test report — ${run.origin.replace(/^https?:\/\//, '')}`;
    $('meta').textContent = `${run.origin} · ${new Date(run.at).toLocaleString()} · ${ms(run.ms)}${run.model ? ` · tests written by ${run.model}` : ''} · ${run.sessionMode === 'signed-in' ? 'signed-in session' : 'clean session'}`;

    const c = run.comparison;
    const parts = [];
    parts.push(`<section class="card verdict">
      <div class="ring" style="--p:${rate.toFixed(3)}" data-label="${Math.round(rate * 100)}%"></div>
      <div><span class="pill ${verdict[1]}">${verdict[0]}</span>
        <h3>${t.passed} of ${t.tests - t.skipped} tests passed</h3>
        <p>${t.regression.total} regression ${t.regression.total === 1 ? 'test' : 'tests'} in the browser and ${t.unit.total} unit ${t.unit.total === 1 ? 'test' : 'tests'} against the app's own modules${c && c.newFailures.length ? ` · <strong style="color:var(--danger)">${c.newFailures.length} new ${c.newFailures.length === 1 ? 'regression' : 'regressions'} since the last run</strong>` : ''}.</p>
      </div></section>`);
    parts.push(`<section class="kpis">
      <div class="card kpi"><div class="n">${t.tests}</div><div class="l">Tests</div></div>
      <div class="card kpi pass"><div class="n">${t.passed}</div><div class="l">Passed</div></div>
      <div class="card kpi ${t.failed + t.errors ? 'fail' : ''}"><div class="n">${t.failed + t.errors}</div><div class="l">Failed</div></div>
      <div class="card kpi"><div class="n">${t.visualChanges}</div><div class="l">Visual changes</div></div>
      <div class="card kpi"><div class="n">${ms(run.ms)}</div><div class="l">Duration</div></div></section>`);

    // Since the previous run
    parts.push('<h2>Since the previous run</h2>');
    if (!c) parts.push('<div class="card summary"><p class="muted">This is the first run of this suite. Its results and screenshots are now the baseline that later runs are compared against.</p></div>');
    else {
      const list = (arr, empty) => (arr.length ? `<ul>${arr.map((n) => `<li>${esc(n)}</li>`).join('')}</ul>` : `<div class="none">${empty}</div>`);
      parts.push(`<section class="compare">
        <div class="card"><h4><span class="pill bad">${c.newFailures.length}</span> New regression${c.newFailures.length === 1 ? '' : 's'}</h4>${list(c.newFailures, 'Nothing that passed last time is failing now.')}</div>
        <div class="card"><h4><span class="pill ok">${c.fixed.length}</span> Fixed</h4>${list(c.fixed, 'No previously failing tests started passing.')}</div>
      </section><p class="muted" style="font-size:12.5px;margin:8px 2px 0">Compared with the run on ${esc(new Date(c.previousAt).toLocaleString())}${c.newTests.length ? ` · ${c.newTests.length} tests are new in this run` : ''}.</p>`);
    }

    // AI summary
    if (run.summary || run.summaryPending) {
      parts.push('<h2>Summary</h2>');
      parts.push(`<section class="card summary"><div class="ai-h">AI analysis${run.model ? ` · ${esc(run.model)}` : ''}</div>${run.summary ? md(run.summary) : '<p class="muted">Writing the summary…</p>'}</section>`);
    }

    // Issues found
    const iss = run.issues;
    if (iss.failedRequests.length || iss.consoleErrors.length) {
      parts.push('<h2>Issues found during the run</h2><section class="issues">');
      if (iss.failedRequests.length) {
        parts.push(`<div class="card" style="margin-bottom:12px"><table><tr><th>Request</th><th>Result</th><th>Seen in</th></tr>${iss.failedRequests.map((r) => `<tr><td class="mono">${esc(r.method)} ${esc(r.url)}</td><td><span class="pill bad">${esc(r.status || r.error || 'failed')}</span></td><td>${r.count} ${r.count === 1 ? 'test' : 'tests'}</td></tr>`).join('')}</table></div>`);
      }
      if (iss.consoleErrors.length) parts.push(`<div class="card"><ul class="errlist">${iss.consoleErrors.map((e) => `<li>${esc(e.message)}<span class="count">× ${e.count}</span></li>`).join('')}</ul></div>`);
      parts.push('</section>');
    }

    // Regression tests
    if (run.regression.length) {
      parts.push(`<h2>Regression tests · ${t.regression.passed}/${t.regression.total} passed</h2>`);
      for (const r of run.regression) {
        const open = r.status !== 'passed' || (r.visual && r.visual.changed);
        const vis = r.visual ? (r.visual.changed ? `<span class="pill warn">${r.visual.pct}% visual change</span>` : r.visual.baseline === 'created' ? '<span class="pill neutral">baseline saved</span>' : '<span class="pill neutral">matches baseline</span>') : '';
        parts.push(`<details class="card test"${open ? ' open' : ''}><summary>${icon(r.status)}<div><div class="name">${esc(r.name)}</div>${r.description ? `<div class="desc">${esc(r.description)}</div>` : ''}</div>
          <div class="right">${r.type === 'exploratory' ? '<span class="pill neutral">exploratory</span>' : ''}${vis}<span>${ms(r.ms)}</span></div></summary>
          <div class="body">
            ${r.failure ? `<div class="failure"><strong>${esc(r.failure.label)}</strong> — ${esc(r.failure.message)}</div>` : ''}
            <ol class="steps">${r.steps.map((s) => `<li class="${esc(s.status)}"><span class="st ${esc(s.status)}">${s.status === 'passed' ? '✓' : s.status === 'failed' ? '✕' : '·'}</span><span class="lbl">${esc(s.label)}${s.message ? ` — ${esc(s.message)}` : ''}</span><span class="ms">${s.status === 'skipped' ? 'skipped' : ms(s.ms)}</span></li>`).join('')}</ol>
            ${r.failedRequests && r.failedRequests.length ? `<div class="extra">Failed requests: ${r.failedRequests.slice(0, 4).map((f) => `<span class="mono">${esc(f.method)} ${esc(f.url)} → ${esc(f.status || f.error)}</span>`).join(', ')}</div>` : ''}
            ${r.consoleErrors && r.consoleErrors.length ? `<div class="extra">Console: ${r.consoleErrors.slice(0, 3).map((e) => `<span class="mono">${esc(e)}</span>`).join('<br>')}</div>` : ''}
            ${r.shot || r.diff ? `<div class="shots">${r.shot ? `<figure><figcaption>${r.status === 'passed' ? 'Final state' : 'At failure'}</figcaption><img loading="lazy" src="${img(run, r.shot)}" alt=""></figure>` : ''}${r.diff ? `<figure><figcaption>Difference from baseline (red)</figcaption><img loading="lazy" src="${img(run, r.diff)}" alt=""></figure>` : ''}</div>` : ''}
            ${r.visual && r.visual.changed && !embedded ? `<div class="baseline"><button class="btn secondary" data-accept="${esc(r.name)}">Accept as new baseline</button></div>` : ''}
          </div></details>`);
      }
    }

    // Unit tests
    if (run.unit.length) {
      parts.push(`<h2>Unit tests · ${t.unit.passed}/${t.unit.total} passed</h2>`);
      for (const f of run.unit) {
        const counts = (f.results || []).reduce((a, r) => { a[r.status] = (a[r.status] || 0) + 1; return a; }, {});
        parts.push(`<details class="card test unit"${f.status !== 'passed' ? ' open' : ''}><summary>${icon(f.status === 'passed' ? 'passed' : 'failed')}<div><div class="name">${esc(f.name)}</div><div class="desc mono">${esc(f.source)}</div></div>
          <div class="right">${counts.failed ? `<span class="pill bad">${counts.failed} failed</span>` : ''}<span class="pill ok">${counts.passed || 0} passed</span><span>${ms(f.ms)}</span></div></summary>
          <div class="body">${f.error ? `<div class="failure">${esc(f.error)}</div>` : ''}
          ${(f.results || []).length ? `<table>${f.results.map((r) => `<tr><td>${icon(r.status)}</td><td><span class="suite">${esc(r.suite.join(' › '))}${r.suite.length ? ' › ' : ''}</span>${esc(r.name)}${r.error ? `<div class="err">${esc(r.error)}</div>` : ''}</td><td class="ms" style="text-align:right;color:var(--text-3)">${ms(r.ms)}</td></tr>`).join('')}</table>` : ''}
          </div></details>`);
      }
    }
    if (run.warnings && run.warnings.length) parts.push(`<h2>Notes</h2><div class="card summary"><ul>${run.warnings.map((w) => `<li>${esc(w)}</li>`).join('')}</ul></div>`);

    $('main').innerHTML = parts.join('');
    $('foot').textContent = `Generated by Cove Test Lab${run.app ? ` · Cove ${run.app.version} · Chromium ${run.app.chromium}` : ''} · run ${run.id}`;
    document.querySelectorAll('[data-accept]').forEach((b) => b.addEventListener('click', async () => {
      const r = await fetch(`/api/test-baseline?run=${encodeURIComponent(run.id)}&test=${encodeURIComponent(b.dataset.accept)}`, { method: 'POST' });
      const j = r.ok ? await r.json().catch(() => ({})) : {};
      b.textContent = j.ok ? 'Baseline updated' : 'Could not update baseline';
      b.disabled = true;
    }));
  }

  try {
    let run = await load();
    render(run);
    if (!embedded) {
      $('download').hidden = false;
      $('download').addEventListener('click', () => fetch(`/api/test-download?id=${encodeURIComponent(run.id)}`, { method: 'POST' }));
      // The AI summary is written after the run; refresh until it arrives.
      for (let i = 0; i < 40 && run.summaryPending; i++) {
        await new Promise((r) => setTimeout(r, 1500));
        run = await load();
        if (!run.summaryPending) render(run);
      }
    }
  } catch (e) {
    $('main').innerHTML = `<p class="muted">${esc(e.message)}</p>`;
  }
})();
