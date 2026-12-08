// UI harness: feed synthetic snapshots through the real displayStatus / barHtml /
// isRedZone / window-header logic and assert the manual + login_required chrome.
// Run: node tests/ui_auth_states.js   (stub DOM; no browser)
const fs = require('fs');
const html = fs.readFileSync(__dirname + '/../static/index.html', 'utf8');

// Extract the <script> body
const m = html.match(/<script>([\s\S]*?)<\/script>/);
if (!m) { console.error('no <script> found'); process.exit(2); }
let js = m[1];

// Minimal DOM stubs so top-level code doesn't throw
const stubEl = () => ({ style: {}, classList: { add(){}, remove(){}, toggle(){} }, innerHTML: '',
  textContent: '', appendChild(){}, querySelectorAll(){ return []; }, querySelector(){ return null; },
  addEventListener(){}, setAttribute(){}, getContext(){ return { canvas: {} }; }, width: 0, height: 0,
  offsetTop: 0, scrollHeight: 0, dataset: {} });
global.document = {
  getElementById: () => stubEl(), querySelector: () => stubEl(), querySelectorAll: () => [],
  addEventListener(){}, createElement: () => stubEl(), body: stubEl(), hidden: false,
};
global.window = { addEventListener(){}, requestAnimationFrame: (f) => f(), innerWidth: 1400, location: { search: '' } };
global.localStorage = { getItem: () => null, setItem(){}, removeItem(){} };
global.fetch = async () => ({ ok: false, json: async () => ({}), text: async () => '' });
global.history = {};
global.setInterval = () => 0; global.setTimeout = (f) => 0;

// Expose the functions we test by appending exports to the script body
js += `
;globalThis.__t = { displayStatus, barHtml, isRedZone, paceSegments, clampPct };
`;

// Kill auto-boot at the end (render loop etc.) — we only want the function defs
vm: {
  const vm = require('vm');
  const sandbox = {};
  for (const k of Object.getOwnPropertyNames(global)) {
    if (k === 'globalThis' || k === 'global') continue;
    try { sandbox[k] = global[k]; } catch {}
  }
  Object.assign(sandbox, {
    location: { search: '', href: 'http://x/' },
    navigator: { userAgent: 'node' },
    requestAnimationFrame: (f) => f(),
  });
  const ctx = vm.createContext(sandbox);
  try { vm.runInContext(js, ctx, { filename: 'index.html<script>' }); }
  catch (e) { console.error('script threw:', e.message); process.exit(2); }
  const t = ctx.__t;
  let pass = 0, fail = 0;
  const ok = (c, msg) => { if (c) { pass++; } else { fail++; console.log('  FAIL', msg); } };

  // --- login_required: amber key, reason from notes
  let ds = t.displayStatus({ status: 'login_required', collected_at: new Date().toISOString(), notes: 'WorkosCursorSessionToken has expired — log in' });
  ok(ds.key === 'login_required', 'login_required key');
  ok(/expired/.test(ds.reason), 'login_required reason carries notes');

  // --- manual: judged before age, never 'stale', never 'ok'
  ds = t.displayStatus({ status: 'manual', collected_at: new Date(Date.now() - 40 * 60000).toISOString(), notes: 'API failed; showing manual_overrides (NOT live)' });
  ok(ds.key === 'manual', 'manual key even when collected_at is 40m old (age-stale must not mask it)');
  ok(/NOT live/.test(ds.reason), 'manual reason says NOT live');

  // --- manual window bar: single grey seg, no pace/warn marks
  const bar = t.barHtml({ pct_used: 11, pct_time_elapsed: null, pace: 'manual', manual: true });
  ok(/bar-seg m/.test(bar), 'manual bar uses grey .m segment');
  ok(!/bar-mark/.test(bar), 'manual bar has no pace/warn marks');
  ok(!/bar-seg [gyr]/.test(bar), 'manual bar has no green/yellow/red segments');
  ok(/width:11%/.test(bar), 'manual bar fills to pct');

  // --- manual never triggers red zone, even at 99%
  ok(t.isRedZone({ pct_used: 99, pct_time_elapsed: null, pace: 'manual', manual: true }) === false, 'manual 99% is not red zone');

  // --- live window bar unchanged: still segmented with marks
  const liveBar = t.barHtml({ pct_used: 30, pct_time_elapsed: 40, pace: 'on_pace' });
  ok(/bar-seg g/.test(liveBar), 'live bar still has green segment');
  ok(/bar-mark pace/.test(liveBar), 'live bar still has pace mark');
  ok(t.isRedZone({ pct_used: 30, pct_time_elapsed: 40 }) === false, 'live on-pace not red');
  ok(t.isRedZone({ pct_used: 55, pct_time_elapsed: 40 }) === true, 'live +15pp IS red');

  // --- window header renders the manual tag + 'not live' pace label
  const hdr = html.match(/manual-tag[\s\S]*?manual<\/span>/);
  ok(!!hdr, 'window header includes MANUAL tag template');
  ok(/pace === 'manual' \? 'not live'/.test(html), "pace label shows 'not live' for manual");

  // --- CSS classes exist
  for (const cls of ['.card.manual', '.badge.manual', '.pace.manual', '.bar-seg.m', '.manual-tag']) {
    ok(html.includes(cls), `CSS ${cls} present`);
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}
