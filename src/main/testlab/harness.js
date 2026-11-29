// In-page unit test harness: a Jest/Vitest-compatible subset injected into the
// sandboxed test window. Defines describe/it/test/expect/vi globals, collects a
// file's tests, runs them, and returns plain-JSON results.

const HARNESS = String.raw`
(() => {
  if (window.__cvUnit) return;
  const fmt = (v, depth = 0, seen = new WeakSet()) => {
    if (typeof v === 'string') return JSON.stringify(v.length > 300 ? v.slice(0, 300) + '…' : v);
    if (typeof v === 'number') return Object.is(v, -0) ? '-0' : String(v);
    if (typeof v === 'bigint') return v + 'n';
    if (typeof v === 'boolean') return String(v);
    if (v === undefined) return 'undefined';
    if (v === null) return 'null';
    if (typeof v === 'function') return '[Function ' + (v.name || 'anonymous') + ']';
    if (typeof v === 'symbol') return v.toString();
    if (v instanceof Error) return v.name + ': ' + v.message;
    if (v instanceof Date) return 'Date(' + (isNaN(v) ? 'Invalid' : v.toISOString()) + ')';
    if (v instanceof RegExp) return String(v);
    if (v && v.$$asym) return v.toString();
    if (seen.has(v)) return '[Circular]';
    if (depth > 3) return Array.isArray(v) ? '[…]' : '{…}';
    seen.add(v);
    if (Array.isArray(v)) return '[' + v.slice(0, 20).map((x) => fmt(x, depth + 1, seen)).join(', ') + (v.length > 20 ? ', …' : '') + ']';
    if (v instanceof Map) return 'Map {' + [...v].slice(0, 10).map(([k, x]) => fmt(k, depth + 1, seen) + ' => ' + fmt(x, depth + 1, seen)).join(', ') + '}';
    if (v instanceof Set) return 'Set {' + [...v].slice(0, 10).map((x) => fmt(x, depth + 1, seen)).join(', ') + '}';
    const keys = Object.keys(v);
    return '{' + keys.slice(0, 15).map((k) => k + ': ' + fmt(v[k], depth + 1, seen)).join(', ') + (keys.length > 15 ? ', …' : '') + '}';
  };

  // ------------------------------------------------------------ equality
  const isAsym = (x) => x && typeof x === 'object' && x.$$asym;
  function equals(a, b, strict, seen = []) {
    if (isAsym(b)) return b.match(a);
    if (isAsym(a)) return a.match(b);
    if (Object.is(a, b)) return true;
    if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
    if (seen.some(([x, y]) => x === a && y === b)) return true;
    seen = seen.concat([[a, b]]);
    if (a instanceof Date || b instanceof Date) return a instanceof Date && b instanceof Date && a.getTime() === b.getTime();
    if (a instanceof RegExp || b instanceof RegExp) return String(a) === String(b);
    if (a instanceof Error && b instanceof Error) return a.message === b.message && a.name === b.name;
    if (Array.isArray(a) !== Array.isArray(b)) return false;
    if (strict && Object.getPrototypeOf(a) !== Object.getPrototypeOf(b)) return false;
    if (a instanceof Map) { if (!(b instanceof Map) || a.size !== b.size) return false; for (const [k, v] of a) if (!b.has(k) || !equals(v, b.get(k), strict, seen)) return false; return true; }
    if (a instanceof Set) { if (!(b instanceof Set) || a.size !== b.size) return false; for (const v of a) if (![...b].some((w) => equals(v, w, strict, seen))) return false; return true; }
    if (Array.isArray(a)) { if (a.length !== b.length) return false; return a.every((v, i) => equals(v, b[i], strict, seen)); }
    const ka = Object.keys(a).filter((k) => strict || a[k] !== undefined);
    const kb = Object.keys(b).filter((k) => strict || b[k] !== undefined);
    if (ka.length !== kb.length) return false;
    return ka.every((k) => Object.prototype.hasOwnProperty.call(b, k) && equals(a[k], b[k], strict, seen));
  }
  function matchesObject(actual, expected) {
    if (isAsym(expected)) return expected.match(actual);
    if (typeof expected !== 'object' || expected === null) return equals(actual, expected);
    if (typeof actual !== 'object' || actual === null) return false;
    if (Array.isArray(expected)) return Array.isArray(actual) && actual.length === expected.length && expected.every((v, i) => matchesObject(actual[i], v));
    return Object.keys(expected).every((k) => k in actual && matchesObject(actual[k], expected[k]));
  }
  const asym = (name, match, desc) => ({ $$asym: true, match, toString: () => name + (desc !== undefined ? '(' + desc + ')' : '') });

  // ---------------------------------------------------------- matchers
  class AssertionError extends Error { constructor(m) { super(m); this.name = 'AssertionError'; } }
  const getPath = (obj, path) => {
    const parts = Array.isArray(path) ? path : String(path).replace(/\[(\w+)\]/g, '.$1').split('.').filter(Boolean);
    let cur = obj;
    for (const p of parts) { if (cur == null || !(p in Object(cur))) return { found: false }; cur = cur[p]; }
    return { found: true, value: cur };
  };
  const mockCheck = (fn) => { if (!fn || !fn.mock) throw new AssertionError('expected a mock function created with vi.fn() or vi.spyOn()'); };
  const M = {
    toBe: (a, b) => [Object.is(a, b), 'expected ' + fmt(a) + ' to be ' + fmt(b), 'expected ' + fmt(a) + ' not to be ' + fmt(b)],
    toEqual: (a, b) => [equals(a, b, false), 'expected ' + fmt(a) + ' to equal ' + fmt(b), 'expected ' + fmt(a) + ' not to equal ' + fmt(b)],
    toStrictEqual: (a, b) => [equals(a, b, true), 'expected ' + fmt(a) + ' to strictly equal ' + fmt(b), 'expected ' + fmt(a) + ' not to strictly equal ' + fmt(b)],
    toBeTruthy: (a) => [!!a, 'expected ' + fmt(a) + ' to be truthy', 'expected ' + fmt(a) + ' not to be truthy'],
    toBeFalsy: (a) => [!a, 'expected ' + fmt(a) + ' to be falsy', 'expected ' + fmt(a) + ' not to be falsy'],
    toBeNull: (a) => [a === null, 'expected ' + fmt(a) + ' to be null', 'expected value not to be null'],
    toBeUndefined: (a) => [a === undefined, 'expected ' + fmt(a) + ' to be undefined', 'expected value not to be undefined'],
    toBeDefined: (a) => [a !== undefined, 'expected value to be defined', 'expected ' + fmt(a) + ' to be undefined'],
    toBeNaN: (a) => [Number.isNaN(a), 'expected ' + fmt(a) + ' to be NaN', 'expected value not to be NaN'],
    toBeGreaterThan: (a, b) => [a > b, 'expected ' + fmt(a) + ' to be greater than ' + fmt(b), 'expected ' + fmt(a) + ' not to be greater than ' + fmt(b)],
    toBeGreaterThanOrEqual: (a, b) => [a >= b, 'expected ' + fmt(a) + ' to be ≥ ' + fmt(b), 'expected ' + fmt(a) + ' not to be ≥ ' + fmt(b)],
    toBeLessThan: (a, b) => [a < b, 'expected ' + fmt(a) + ' to be less than ' + fmt(b), 'expected ' + fmt(a) + ' not to be less than ' + fmt(b)],
    toBeLessThanOrEqual: (a, b) => [a <= b, 'expected ' + fmt(a) + ' to be ≤ ' + fmt(b), 'expected ' + fmt(a) + ' not to be ≤ ' + fmt(b)],
    toBeCloseTo: (a, b, digits = 2) => [Math.abs(a - b) < Math.pow(10, -digits) / 2, 'expected ' + fmt(a) + ' to be close to ' + fmt(b), 'expected ' + fmt(a) + ' not to be close to ' + fmt(b)],
    toBeInstanceOf: (a, C) => [a instanceof C, 'expected ' + fmt(a) + ' to be an instance of ' + (C && C.name), 'expected value not to be an instance of ' + (C && C.name)],
    toBeTypeOf: (a, t) => [typeof a === t, 'expected ' + fmt(a) + ' to be of type ' + t, 'expected value not to be of type ' + t],
    toContain: (a, b) => [(typeof a === 'string' ? a.includes(b) : Array.from(a || []).some((x) => Object.is(x, b))), 'expected ' + fmt(a) + ' to contain ' + fmt(b), 'expected ' + fmt(a) + ' not to contain ' + fmt(b)],
    toContainEqual: (a, b) => [Array.from(a || []).some((x) => equals(x, b)), 'expected ' + fmt(a) + ' to contain an item equal to ' + fmt(b), 'expected ' + fmt(a) + ' not to contain ' + fmt(b)],
    toHaveLength: (a, n) => [a != null && a.length === n, 'expected length ' + (a == null ? 'of ' + fmt(a) : a.length) + ' to be ' + n, 'expected length not to be ' + n],
    toMatch: (a, re) => [typeof a === 'string' && (re instanceof RegExp ? re.test(a) : a.includes(re)), 'expected ' + fmt(a) + ' to match ' + fmt(re), 'expected ' + fmt(a) + ' not to match ' + fmt(re)],
    toMatchObject: (a, b) => [matchesObject(a, b), 'expected ' + fmt(a) + ' to match object ' + fmt(b), 'expected ' + fmt(a) + ' not to match object ' + fmt(b)],
    toHaveProperty: (a, p, ...v) => {
      const r = getPath(a, p);
      const ok = r.found && (v.length === 0 || equals(r.value, v[0]));
      return [ok, 'expected ' + fmt(a) + ' to have property ' + fmt(p) + (v.length ? ' = ' + fmt(v[0]) + (r.found ? ' (got ' + fmt(r.value) + ')' : '') : ''), 'expected ' + fmt(a) + ' not to have property ' + fmt(p)];
    },
    toThrow: (fn, expected) => {
      if (typeof fn !== 'function') return [false, 'expected a function to call, got ' + fmt(fn), ''];
      let err = null, threw = false;
      try { fn(); } catch (e) { threw = true; err = e; }
      if (!threw) return [false, 'expected function to throw', 'expected function not to throw'];
      const msg = err && err.message !== undefined ? err.message : String(err);
      let ok = true;
      if (typeof expected === 'string') ok = msg.includes(expected);
      else if (expected instanceof RegExp) ok = expected.test(msg);
      else if (typeof expected === 'function') ok = err instanceof expected;
      else if (expected && typeof expected === 'object') ok = msg === expected.message;
      return [ok, 'expected function to throw ' + fmt(expected) + ', but it threw ' + fmt(err), 'expected function not to throw ' + fmt(expected) + ', but it threw ' + fmt(err)];
    },
    toHaveBeenCalled: (f) => { mockCheck(f); return [f.mock.calls.length > 0, 'expected mock to have been called', 'expected mock not to have been called, but it was called ' + f.mock.calls.length + ' times']; },
    toHaveBeenCalledTimes: (f, n) => { mockCheck(f); return [f.mock.calls.length === n, 'expected mock to have been called ' + n + ' times, but it was called ' + f.mock.calls.length + ' times', 'expected mock not to have been called ' + n + ' times']; },
    toHaveBeenCalledWith: (f, ...args) => { mockCheck(f); return [f.mock.calls.some((c) => equals(c, args)), 'expected mock to have been called with ' + fmt(args) + ' (calls: ' + fmt(f.mock.calls) + ')', 'expected mock not to have been called with ' + fmt(args)]; },
    toHaveBeenLastCalledWith: (f, ...args) => { mockCheck(f); const last = f.mock.calls[f.mock.calls.length - 1]; return [!!last && equals(last, args), 'expected last call to be ' + fmt(args) + ' (got ' + fmt(last) + ')', 'expected last call not to be ' + fmt(args)]; },
    toHaveReturnedWith: (f, v) => { mockCheck(f); return [f.mock.results.some((r) => r.type === 'return' && equals(r.value, v)), 'expected mock to have returned ' + fmt(v), 'expected mock not to have returned ' + fmt(v)]; },
  };
  M.toThrowError = M.toThrow;
  M.toBeCalled = M.toHaveBeenCalled; M.toBeCalledTimes = M.toHaveBeenCalledTimes; M.toBeCalledWith = M.toHaveBeenCalledWith;
  M.lastCalledWith = M.toHaveBeenLastCalledWith;

  function expect(actual) {
    const build = (negate, mode) => {
      const api = {};
      for (const [name, fn] of Object.entries(M)) {
        api[name] = (...args) => {
          const check = (value) => {
            const [pass, msg, notMsg] = fn(value, ...args);
            if (pass === negate) throw new AssertionError(negate ? notMsg : msg);
          };
          if (!mode) return check(actual);
          return Promise.resolve(actual).then(
            (v) => { if (mode === 'rejects') throw new AssertionError('expected promise to reject, but it resolved with ' + fmt(v)); return check(v); },
            (e) => { if (mode === 'resolves') throw new AssertionError('expected promise to resolve, but it rejected with ' + fmt(e)); return name === 'toThrow' || name === 'toThrowError' ? check(() => { throw e; }) : check(e); },
          );
        };
      }
      return api;
    };
    const api = build(false, null);
    api.not = build(true, null);
    api.resolves = build(false, 'resolves'); api.resolves.not = build(true, 'resolves');
    api.rejects = build(false, 'rejects'); api.rejects.not = build(true, 'rejects');
    return api;
  }
  expect.any = (C) => asym('Any', (v) => v != null && (Object(v) instanceof C || (C === Number && typeof v === 'number') || (C === String && typeof v === 'string') || (C === Boolean && typeof v === 'boolean')), C && C.name);
  expect.anything = () => asym('Anything', (v) => v != null);
  expect.stringContaining = (s) => asym('StringContaining', (v) => typeof v === 'string' && v.includes(s), fmt(s));
  expect.stringMatching = (re) => asym('StringMatching', (v) => typeof v === 'string' && new RegExp(re).test(v), fmt(re));
  expect.objectContaining = (o) => asym('ObjectContaining', (v) => matchesObject(v, o), fmt(o));
  expect.arrayContaining = (arr) => asym('ArrayContaining', (v) => Array.isArray(v) && arr.every((x) => v.some((y) => equals(y, x))), fmt(arr));
  expect.assertions = () => {}; expect.hasAssertions = () => {};

  // -------------------------------------------------------------- mocks
  function fn(impl) {
    let implementation = impl;
    const onces = [];
    const mock = function (...args) {
      mock.mock.calls.push(args);
      mock.mock.lastCall = args;
      try {
        const f = onces.length ? onces.shift() : implementation;
        const value = f ? f.apply(this, args) : undefined;
        mock.mock.results.push({ type: 'return', value });
        return value;
      } catch (e) { mock.mock.results.push({ type: 'throw', value: e }); throw e; }
    };
    mock.mock = { calls: [], results: [], lastCall: undefined };
    mock._isMockFunction = true;
    mock.mockImplementation = (f) => { implementation = f; return mock; };
    mock.mockImplementationOnce = (f) => { onces.push(f); return mock; };
    mock.mockReturnValue = (v) => mock.mockImplementation(() => v);
    mock.mockReturnValueOnce = (v) => mock.mockImplementationOnce(() => v);
    mock.mockResolvedValue = (v) => mock.mockImplementation(() => Promise.resolve(v));
    mock.mockResolvedValueOnce = (v) => mock.mockImplementationOnce(() => Promise.resolve(v));
    mock.mockRejectedValue = (v) => mock.mockImplementation(() => Promise.reject(v));
    mock.mockRejectedValueOnce = (v) => mock.mockImplementationOnce(() => Promise.reject(v));
    mock.mockClear = () => { mock.mock.calls = []; mock.mock.results = []; mock.mock.lastCall = undefined; return mock; };
    mock.mockReset = () => { mock.mockClear(); implementation = undefined; onces.length = 0; return mock; };
    mock.mockName = () => mock;
    return mock;
  }
  const spies = [];
  const vi = {
    fn,
    spyOn(obj, key) {
      const original = obj[key];
      const spy = fn(function (...a) { return original.apply(this, a); });
      spy.mockRestore = () => { obj[key] = original; };
      obj[key] = spy;
      spies.push(spy);
      return spy;
    },
    restoreAllMocks() { spies.splice(0).forEach((s) => s.mockRestore()); },
    clearAllMocks() { spies.forEach((s) => s.mockClear()); },
    resetAllMocks() { spies.forEach((s) => s.mockReset()); },
    isMockFunction: (f) => !!(f && f._isMockFunction),
  };

  // -------------------------------------------------------- collection
  let root, current;
  const newSuite = (name, parent, skip) => ({ name, parent, skip, tests: [], suites: [], hooks: { beforeAll: [], afterAll: [], beforeEach: [], afterEach: [] } });
  function reset() { root = newSuite('', null, false); current = root; vi.restoreAllMocks(); }
  const interpolate = (name, row, i) => {
    const args = Array.isArray(row) ? row.slice() : [row];
    let out = String(name).replace(/%([sdipfjo#%])/g, (m, c) => {
      if (c === '%') return '%';
      if (c === '#') return String(i);
      const v = args.shift();
      return c === 'd' || c === 'i' ? String(parseInt(v, 10)) : c === 'f' ? String(Number(v)) : (c === 's' && typeof v === 'string') ? v : fmt(v);
    });
    if (row && typeof row === 'object' && !Array.isArray(row)) out = out.replace(/\$(\w+)/g, (m, k) => (k in row ? (typeof row[k] === 'string' ? row[k] : fmt(row[k])) : m));
    return out;
  };
  function describe(name, body) { const s = newSuite(String(name), current, current.skip); current.suites.push(s); const prev = current; current = s; try { body && body(); } finally { current = prev; } }
  describe.skip = (name, body) => { const s = newSuite(String(name), current, true); current.suites.push(s); const prev = current; current = s; try { body && body(); } finally { current = prev; } };
  describe.only = describe;
  describe.each = (table) => (name, body) => table.forEach((row, i) => describe(interpolate(name, row, i), () => body(...(Array.isArray(row) ? row : [row]))));
  function test(name, body, timeout) { current.tests.push({ name: String(name), fn: body, timeout: typeof timeout === 'number' ? timeout : 5000, skip: current.skip }); }
  test.skip = (name) => current.tests.push({ name: String(name), skip: true });
  test.only = test;
  test.todo = (name) => current.tests.push({ name: String(name), todo: true });
  test.each = (table) => (name, body, timeout) => table.forEach((row, i) => test(interpolate(name, row, i), () => body(...(Array.isArray(row) ? row : [row])), timeout));
  test.skip.each = () => (name) => test.skip(name);
  describe.skip.each = () => (name) => describe.skip(name, () => {});
  const hook = (k) => (f) => current.hooks[k].push(f);

  // -------------------------------------------------------------- runner
  const timed = (f, ms) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Test timed out after ' + ms + ' ms')), ms);
    Promise.resolve().then(f).then((v) => { clearTimeout(timer); resolve(v); }, (e) => { clearTimeout(timer); reject(e); });
  });
  async function run() {
    const results = [];
    const chain = (s) => { const out = []; for (let n = s; n; n = n.parent) out.unshift(n); return out; };
    async function runSuite(s) {
      const path = chain(s).map((n) => n.name).filter(Boolean);
      try { for (const h of s.hooks.beforeAll) await timed(h, 10000); } catch (e) {
        results.push({ suite: path, name: '(beforeAll)', status: 'failed', ms: 0, error: (e && e.message) || String(e) }); return;
      }
      for (const t of s.tests) {
        if (t.todo) { results.push({ suite: path, name: t.name, status: 'todo', ms: 0 }); continue; }
        if (t.skip) { results.push({ suite: path, name: t.name, status: 'skipped', ms: 0 }); continue; }
        const started = performance.now();
        let error = null;
        try {
          for (const n of chain(s)) for (const h of n.hooks.beforeEach) await timed(h, 10000);
          await timed(t.fn, t.timeout);
        } catch (e) { error = e; }
        try { for (const n of chain(s).reverse()) for (const h of n.hooks.afterEach) await timed(h, 10000); } catch (e) { error = error || e; }
        results.push({
          suite: path, name: t.name, status: error ? 'failed' : 'passed', ms: Math.round(performance.now() - started),
          error: error ? ((error.name && error.name !== 'Error' && error.name !== 'AssertionError' ? error.name + ': ' : '') + (error.message || String(error))).slice(0, 800) : undefined,
        });
      }
      for (const c of s.suites) await runSuite(c);
      try { for (const h of s.hooks.afterAll) await timed(h, 10000); } catch { /* ignore */ }
    }
    await runSuite(root);
    vi.restoreAllMocks();
    return results;
  }

  reset();
  Object.assign(window, {
    describe, it: test, test, expect, vi, jest: vi, suite: describe,
    beforeAll: hook('beforeAll'), afterAll: hook('afterAll'), beforeEach: hook('beforeEach'), afterEach: hook('afterEach'),
  });
  window.__cvUnit = { reset, run };
})();
`;

// Prepare a generated test file for the browser: drop imports of the test framework
// (its API is global here) and make every module specifier an absolute URL.
function prepareForBrowser(code, { origin, sourceUrl }) {
  const resolveSpec = (spec) => {
    if (/^(vitest|@jest\/globals|jest|@vitest\/[\w-]+|node:test)$/.test(spec)) return null;
    if (/^https?:\/\//.test(spec)) return spec;
    if (spec.startsWith('/')) return origin + spec;
    if (spec.startsWith('./') || spec.startsWith('../')) return new URL(spec, sourceUrl || `${origin}/`).href;
    return spec; // bare specifier: left as-is; it fails with a clear message
  };
  const bare = [];
  let out = String(code).replace(/^\s*import\s+([\s\S]*?)\s+from\s+(['"])([^'"]+)\2\s*;?/gm, (m, what, q, spec) => {
    const r = resolveSpec(spec);
    if (r === null) return '';
    if (!/^https?:\/\//.test(r)) bare.push(spec);
    return `import ${what} from ${JSON.stringify(r)};`;
  });
  out = out.replace(/^\s*import\s+(['"])([^'"]+)\1\s*;?/gm, (m, q, spec) => {
    const r = resolveSpec(spec);
    return r === null ? '' : `import ${JSON.stringify(r)};`;
  });
  out = out.replace(/\bimport\(\s*(['"])([^'"]+)\1\s*\)/g, (m, q, spec) => `import(${JSON.stringify(resolveSpec(spec) || spec)})`);
  return { code: out, bare };
}

module.exports = { HARNESS, prepareForBrowser };
