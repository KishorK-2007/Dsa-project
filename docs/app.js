'use strict';

/* =====================================================================
   DNA Sequence Aligner - front end. All computation is done by the C++
   engine through the local server (ui/server.py).
   ===================================================================== */

// ------------------------------------------------------------------ guard
if (location.protocol === 'file:') {
  document.getElementById('file-guard').hidden = false;
  throw new Error('Open the app through ./start.sh, not as a file.');
}

// ------------------------------------------------------------------ helpers
const $ = (id) => document.getElementById(id);
const p3 = (v) => String(Number(Number(v).toPrecision(3)));
const fmtInt = (n) => Number(n).toLocaleString('en-US');
const fmtPct = (v, d = 2) => (v * 100).toFixed(d) + '%';
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function fmtBytes(b) {
  const u = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  let i = 0;
  while (b >= 1024 && i < u.length - 1) { b /= 1024; i++; }
  return (i === 0 ? Math.round(b) : p3(b)) + ' ' + u[i];
}
function fmtMs(ms) {
  if (!(ms > 0)) return '< 1 ns';
  if (ms < 1e-3) return p3(ms * 1e6) + ' ns';
  if (ms < 1) return p3(ms * 1e3) + ' µs';
  if (ms < 1000) return p3(ms) + ' ms';
  return p3(ms / 1000) + ' s';
}
function fmtCompact(n) {
  if (n >= 1e6) return p3(n / 1e6) + 'M';
  if (n >= 1e3) return p3(n / 1e3) + 'K';
  return String(n);
}
const ratio = (a, b) => (b > 0 ? a / b : 0);
const fmtRatio = (v) => (v >= 1000 ? fmtInt(Math.round(v)) : p3(v)) + '×';

function analyzeSeq(text) {
  const lines = text.split(/\r?\n/);
  const fasta = lines.some((l) => /^[>;]/.test(l));
  const seq = lines.filter((l) => !/^[>;]/.test(l)).join('').replace(/\s+/g, '');
  const bad = new Set();
  for (let i = 0; i < seq.length && bad.size < 6; i++) if (!'ACGTNacgtn'.includes(seq[i])) bad.add(seq[i]);
  return { length: seq.length, fasta, invalid: [...bad] };
}

function download(name, content, type = 'text/plain') {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
const csvCell = (v) => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
const toCsv = (rows) => rows.map((r) => r.map(csvCell).join(',')).join('\n') + '\n';

// ------------------------------------------------------------------ toasts
function toast(message, type = 'info', title = '') {
  const el = document.createElement('div');
  el.className = 'toast ' + type;
  el.innerHTML = `<div>${title ? `<strong>${esc(title)}</strong>` : ''}${esc(message)}</div>`;
  $('toasts').appendChild(el);
  setTimeout(() => el.remove(), type === 'error' ? 8000 : 3500);
}

// ------------------------------------------------------------------ API
/* Two interchangeable back ends run the same C++ code:
   - "server": ./start.sh runs ui/server.py, which executes build/dna_align natively;
   - "wasm":   on a static host (GitHub Pages) the engine is compiled to WebAssembly
               (make web) and runs in a background worker inside the browser.
   The back end is detected once: if api/health answers with JSON, use the server. */
let backendPromise = null;
const backend = () => (backendPromise ||= detectBackend());
async function detectBackend() {
  try {
    const r = await fetch('api/health', { cache: 'no-store' });
    if (r.ok && (r.headers.get('content-type') || '').includes('application/json')) return { kind: 'server', health: await r.json() };
  } catch { /* no server: fall through */ }
  return { kind: 'wasm' };
}

async function api(path, body) {
  const b = await backend();
  if (b.kind === 'wasm') return wasmApi(path.replace(/^\//, ''), body);
  let res;
  try {
    res = await fetch(path.replace(/^\//, ''), body === undefined ? {} : {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
  } catch {
    setEngine(false, 'Server not running');
    throw new Error('Cannot reach the local server. Start the app with ./start.sh and reload this page.');
  }
  let data;
  try { data = await res.json(); } catch { throw new Error(`The server returned an unexpected response (${res.status}).`); }
  if (!res.ok || data.error) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

// ------------------------------------------------------------------ WebAssembly back end
const MAX_SEQ = 1000000;
let worker = null, workerReady = null, nextId = 1;
const pending = new Map();

function startWorker() {
  worker = new Worker('engine-worker.js');
  workerReady = new Promise((resolve, reject) => {
    worker.onmessage = (ev) => {
      const m = ev.data;
      if (m.type === 'ready') return resolve();
      if (m.type === 'fatal') return reject(new Error(m.error));
      const p = pending.get(m.id);
      if (!p) return;
      pending.delete(m.id);
      if (m.fatal) restartWorker();
      if (m.ok) p.resolve(m); else p.reject(new Error(m.fatal ? `The engine stopped: ${m.error}. It has been restarted.` : m.error));
    };
    worker.onerror = (ev) => {
      ev.preventDefault();
      const err = new Error('The WebAssembly engine could not be loaded.');
      reject(err);
      pending.forEach((p) => p.reject(err));
      pending.clear();
    };
  });
  return workerReady;
}
function restartWorker() {
  try { worker.terminate(); } catch {}
  pending.forEach((p) => p.reject(new Error('The engine was restarted.')));
  pending.clear();
  startWorker().catch(() => {});
}
async function runEngine(args, files = {}, read = []) {
  if (!worker) startWorker();
  await workerReady;
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    worker.postMessage({ id, args, files, read });
  });
}
async function runJson(args, files) {
  const r = await runEngine(args, files);
  let data;
  try { data = JSON.parse(r.stdout.trim().split('\n').pop() || '{}'); }
  catch { throw new Error(r.stderr || 'The engine returned unexpected output.'); }
  if (data.error) throw new Error(data.error);
  return data;
}

// Same validation as ui/server.py.
function cleanSequence(raw, name) {
  if (typeof raw !== 'string') throw new Error(`${name} must be text`);
  const seq = raw.split(/\r?\n/).filter((l) => !/^[>;]/.test(l)).join('').replace(/\s+/g, '');
  const bad = [...new Set(seq.replace(/[ACGTNacgtn]/g, ''))].slice(0, 5);
  if (bad.length) throw new Error(`${name} contains invalid characters: ${bad.join(' ')} (allowed: A C G T N)`);
  if (seq.length > MAX_SEQ) throw new Error(`${name} is ${fmtInt(seq.length)} bases; the limit is ${fmtInt(MAX_SEQ)}`);
  return seq;
}
function intParam(body, key, def, lo, hi) {
  const v = body[key] === undefined || body[key] === '' ? def : Number(body[key]);
  if (!Number.isInteger(v)) throw new Error(`${key} must be an integer`);
  if (v < lo || v > hi) throw new Error(`${key} must be between ${lo} and ${hi}`);
  return v;
}

async function wasmApi(path, body = {}) {
  const [route, query = ''] = path.split('?');
  switch (route) {
    case 'api/align': {
      const a = cleanSequence(body.a ?? '', 'Sequence A'), b = cleanSequence(body.b ?? '', 'Sequence B');
      if (!a || !b) throw new Error('Both sequences are required');
      const band = intParam(body, 'band', 32, 1, 4096);
      const maxBand = intParam(body, 'maxBand', 1024, band, 4096);
      const k = intParam(body, 'k', 12, 1, 31);
      return runJson(['json', 'align', '/a.txt', '/b.txt', '--band', String(band), '--max-band', String(maxBand), '--k', String(k)],
        { '/a.txt': a, '/b.txt': b });
    }
    case 'api/kmers': {
      const seq = cleanSequence(body.seq ?? '', 'Sequence');
      if (!seq) throw new Error('A sequence is required');
      const k = intParam(body, 'k', 8, 1, 31), top = intParam(body, 'top', 20, 1, 200);
      return runJson(['json', 'kmers', '/s.txt', String(k), String(top)], { '/s.txt': seq });
    }
    case 'api/ops': {
      const seq = cleanSequence(body.seq ?? '', 'Sequence');
      const script = body.script;
      if (typeof script !== 'string' || !script.trim()) throw new Error('Add at least one operation');
      if (script.split('\n').length > 501) throw new Error('At most 500 operations per run');
      return runJson(['json', 'ops', '/s.txt', '/ops.txt'], { '/s.txt': seq, '/ops.txt': script });
    }
    case 'api/generate': {
      const n = intParam(body, 'n', 10000, 1, MAX_SEQ), seed = intParam(body, 'seed', 42, 0, Number.MAX_SAFE_INTEGER);
      const rate = Number(body.rate ?? 0.03);
      if (!(rate >= 0 && rate <= 1)) throw new Error('rate must be between 0 and 1');
      const r = await runEngine(['generate', String(n), String(rate), '/a.fa', '/b.fa', String(seed)], {}, ['/a.fa', '/b.fa']);
      if (r.code !== 0) throw new Error(r.stderr || 'generate failed');
      const strip = (t) => t.split('\n').filter((l) => !l.startsWith('>')).join('').trim();
      return { a: strip(r.files['/a.fa']), b: strip(r.files['/b.fa']) };
    }
    case 'api/bench':
      return runJson(['json', 'bench', ...(/quick=0/.test(query) ? [] : ['quick'])]);
    default:
      throw new Error('Unknown request ' + route);
  }
}

// Runs fn with the button in a loading state and an elapsed-time counter.
async function runBusy(btn, label, fn) {
  if (btn.classList.contains('loading')) return;
  const html = btn.innerHTML, t0 = performance.now();
  btn.classList.add('loading');
  btn.disabled = true;
  const tick = () => {
    const s = (performance.now() - t0) / 1000;
    btn.innerHTML = `<span class="spinner"></span>${label}${s >= 0.5 ? ` ${s.toFixed(1)} s` : ''}`;
  };
  tick();
  const timer = setInterval(tick, 100);
  try { await fn(); }
  catch (e) { toast(e.message, 'error', 'Something went wrong'); }
  finally { clearInterval(timer); btn.classList.remove('loading'); btn.disabled = false; btn.innerHTML = html; }
}

// ------------------------------------------------------------------ engine status
function setEngine(ok, text) {
  const e = $('engine');
  e.classList.toggle('ok', ok);
  e.classList.toggle('bad', !ok);
  e.querySelector('.engine-text').textContent = text;
}
async function checkHealth() {
  const b = await backend();
  if (b.kind === 'wasm') {
    if (typeof WebAssembly !== 'object' || typeof Worker !== 'function') {
      setEngine(false, 'Browser not supported');
      toast('This browser cannot run WebAssembly. Use a current version of Chrome, Edge, Firefox or Safari.', 'error', 'Engine unavailable');
      return;
    }
    setEngine(false, 'Loading engine…');
    $('engine').classList.remove('bad');
    try {
      if (!worker) startWorker();
      await workerReady;
      setEngine(true, 'C++ engine ready (WebAssembly)');
      document.body.classList.add('wasm');
    } catch (e) {
      setEngine(false, 'Engine failed to load');
      toast(e.message, 'error', 'Engine unavailable');
    }
    return;
  }
  try {
    const r = await fetch('api/health', { cache: 'no-store' });
    const d = await r.json();
    if (d.engine) setEngine(true, 'C++ engine ready');
    else { setEngine(false, 'Engine not built'); toast(d.message || 'The C++ engine is not built.', 'error', 'Engine unavailable'); }
  } catch {
    setEngine(false, 'Server not running');
    setTimeout(checkHealth, 4000);
  }
}
checkHealth();

// ------------------------------------------------------------------ theme
(() => {
  const sel = $('theme');
  let saved = 'system';
  try { saved = localStorage.getItem('theme') || 'system'; } catch {}
  sel.value = saved;
  sel.addEventListener('change', () => {
    const v = sel.value;
    if (v === 'system') delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = v;
    try { localStorage.setItem('theme', v); } catch {}
  });
})();

// ------------------------------------------------------------------ navigation
const PAGES = ['align', 'kmers', 'ops', 'perf'];
function selectPage(name) {
  if (!PAGES.includes(name)) name = 'align';
  document.querySelectorAll('.nav-item').forEach((b) => {
    if (b.dataset.tab === name) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  });
  document.querySelectorAll('.page').forEach((p) => { p.hidden = p.id !== 'tab-' + name; });
  history.replaceState(null, '', '#' + name);
  requestAnimationFrame(() => chartRenderers.forEach((fn, el) => { if (el.offsetWidth) fn(); }));
}
document.querySelectorAll('.nav-item').forEach((b) => b.addEventListener('click', () => selectPage(b.dataset.tab)));

// Ctrl/Cmd + Enter runs the visible page's primary action.
document.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
    const page = document.querySelector('.page:not([hidden])');
    const btn = page && page.querySelector('[data-primary]');
    if (btn && !btn.disabled) { e.preventDefault(); btn.click(); }
  }
});
if (!/Mac|iPhone|iPad/.test(navigator.platform)) document.querySelectorAll('kbd').forEach((k) => { k.textContent = 'Ctrl+↵'; });

// ------------------------------------------------------------------ tooltip + charts
const tip = $('tooltip');
function showTip(html, x, y) {
  tip.innerHTML = html;
  tip.hidden = false;
  const r = tip.getBoundingClientRect();
  let left = x + 14, top = y + 14;
  if (left + r.width > innerWidth - 8) left = x - r.width - 14;
  if (top + r.height > innerHeight - 8) top = y - r.height - 14;
  tip.style.left = Math.max(8, left) + 'px';
  tip.style.top = Math.max(8, top) + 'px';
}
const hideTip = () => { tip.hidden = true; };

const chartRenderers = new Map();
const ro = new ResizeObserver((entries) => {
  for (const e of entries) {
    const fn = chartRenderers.get(e.target);
    if (fn && e.contentRect.width > 0) fn();
  }
});
function mountChart(el, render) {
  if (!chartRenderers.has(el)) ro.observe(el);
  chartRenderers.set(el, render);
  render();
}

function kpis(el, items) {
  el.innerHTML = items.map((t) => `
    <div class="kpi">
      <div class="label">${t.label}</div>
      <div class="value">${t.value}</div>
      ${t.note ? `<div class="note">${t.note}</div>` : ''}
    </div>`).join('');
}

function table(el, head, rows) {
  el.innerHTML = '<thead><tr>' + head.map((h) => `<th class="${h.l ? 'l' : ''}">${h.t ?? h}</th>`).join('') +
    '</tr></thead><tbody>' + rows.map((r) => '<tr>' + r.map((c) =>
      c !== null && typeof c === 'object' ? `<td class="${c.cls || ''}">${c.v}</td>` : `<td>${c}</td>`).join('') +
    '</tr>').join('') + '</tbody>';
}

// ------------------------------------------------------------------ sequence inputs
function bindSeqInput(textarea, meta, err, fileInput) {
  const update = () => {
    const a = analyzeSeq(textarea.value);
    meta.innerHTML = a.length ? `${fmtInt(a.length)} bp${a.fasta ? ' · FASTA' : ''}` : '';
    const bad = a.invalid.length > 0;
    textarea.classList.toggle('invalid', bad);
    err.hidden = !bad;
    if (bad) err.textContent = `Invalid characters: ${a.invalid.map((c) => JSON.stringify(c)).join(' ')}. Only A, C, G, T and N are allowed.`;
    return a;
  };
  const load = (file) => {
    if (!file) return;
    if (file.size > 12 * 1024 * 1024) { toast('Files up to 12 MB are supported.', 'error', 'File too large'); return; }
    const r = new FileReader();
    r.onload = () => { textarea.value = r.result; update(); toast(`Loaded ${file.name}`, 'success'); };
    r.readAsText(file);
  };
  textarea.addEventListener('input', update);
  if (fileInput) fileInput.addEventListener('change', () => { load(fileInput.files[0]); fileInput.value = ''; });
  textarea.addEventListener('dragover', (e) => { e.preventDefault(); textarea.classList.add('drag'); });
  textarea.addEventListener('dragleave', () => textarea.classList.remove('drag'));
  textarea.addEventListener('drop', (e) => {
    e.preventDefault();
    textarea.classList.remove('drag');
    load(e.dataTransfer.files[0]);
  });
  update();
  return update;
}
function requireValid(analysis, name) {
  if (!analysis.length) throw new Error(`${name} is empty.`);
  if (analysis.invalid.length) throw new Error(`${name} contains invalid characters.`);
}

/* =====================================================================
   ALIGNMENT
   ===================================================================== */
const updA = bindSeqInput($('seq-a'), $('meta-a'), $('err-a'), $('file-a'));
const updB = bindSeqInput($('seq-b'), $('meta-b'), $('err-b'), $('file-b'));
const DEMO_A = 'GATTACAGATTACACCGTAGGCTAACGTTAGC';
const DEMO_B = 'GATTCAGATTACAACCGTAGCTAACGTTTAGC';
$('seq-a').value = DEMO_A; $('seq-b').value = DEMO_B; updA(); updB();

async function generatePair(n, rate, seed) {
  const d = await api('/api/generate', { n, rate, seed });
  $('seq-a').value = d.a; $('seq-b').value = d.b;
  updA(); updB();
  toast(`Generated ${fmtInt(d.a.length)} bp and ${fmtInt(d.b.length)} bp sequences.`, 'success');
}

$('sample').addEventListener('change', async (e) => {
  const v = e.target.value;
  e.target.value = '';
  if (!v) return;
  if (v === 'demo') { $('seq-a').value = DEMO_A; $('seq-b').value = DEMO_B; updA(); updB(); return; }
  const [n, rate] = v.split(':').map(Number);
  e.target.disabled = true;
  try { await generatePair(n, rate, 42); } catch (err) { toast(err.message, 'error', 'Could not load sample'); }
  finally { e.target.disabled = false; }
});
$('gen-toggle').addEventListener('click', () => {
  const p = $('gen-panel');
  p.hidden = !p.hidden;
  $('gen-toggle').setAttribute('aria-expanded', String(!p.hidden));
});
$('gen-btn').addEventListener('click', (e) => runBusy(e.currentTarget, 'Generating…', () =>
  generatePair(Number($('gen-n').value), Number($('gen-rate').value) / 100, Number($('gen-seed').value))));
$('swap-btn').addEventListener('click', () => {
  [$('seq-a').value, $('seq-b').value] = [$('seq-b').value, $('seq-a').value];
  updA(); updB();
});
$('clear-btn').addEventListener('click', () => { $('seq-a').value = ''; $('seq-b').value = ''; updA(); updB(); $('seq-a').focus(); });

const COLS = 60, ROWS_PER_PAGE = 20, PAGE_COLS = COLS * ROWS_PER_PAGE;
const view = { A: '', B: '', rowStartA: [], rowStartB: [], page: 0, hl: -1, bins: [], result: null };

$('align-btn').addEventListener('click', (e) => runBusy(e.currentTarget, 'Aligning…', async () => {
  requireValid(updA(), 'Sequence A');
  requireValid(updB(), 'Sequence B');
  const r = await api('/api/align', {
    a: $('seq-a').value, b: $('seq-b').value,
    band: Number($('opt-band').value), maxBand: Number($('opt-maxband').value), k: Number($('opt-k').value),
  });
  showAlignment(r);
  $('align-results').scrollIntoView({ behavior: 'smooth', block: 'start' });
}));

function showAlignment(r) {
  view.result = r;
  $('align-empty').hidden = true;
  $('align-results').hidden = false;
  $('align-summary').textContent = `${fmtInt(r.n)} bp × ${fmtInt(r.m)} bp aligned in ${fmtMs(r.ms)}`;

  kpis($('align-kpis'), [
    { label: 'Identity', value: fmtPct(r.identity), note: 'Matching columns ÷ alignment length' },
    { label: 'Alignment score', value: fmtInt(r.score), note: 'Match +1 · mismatch −1 · gap −2' },
    { label: 'Alignment length', value: fmtInt(r.length), note: 'Columns, including gaps' },
    { label: 'Optimality', value: r.proven ? '<span class="badge good">✓ Proven</span>' : '<span class="badge warn">Not proven</span>',
      note: r.proven ? `No better alignment exists outside band ${fmtInt(r.band)}` : `Band reached its cap (${fmtInt(r.band)})` },
  ]);

  const total = r.length || 1;
  const parts = [
    { name: 'Matches', n: r.matches, color: 'var(--series-1)' },
    { name: 'Mismatches', n: r.mismatches, color: 'var(--mis)' },
    { name: 'Gaps', n: r.gaps, color: 'var(--gap-fill)' },
  ];
  $('composition').innerHTML =
    `<div class="comp-bar" role="img" aria-label="Matches ${fmtPct(r.matches / total)}, mismatches ${fmtPct(r.mismatches / total)}, gaps ${fmtPct(r.gaps / total)}">` +
    parts.filter((p) => p.n > 0).map((p) => `<span style="flex:${p.n} 0 0;background:${p.color}" title="${p.name}: ${fmtInt(p.n)}"></span>`).join('') +
    '</div><div class="comp-legend">' +
    parts.map((p) => `<i class="dot" style="background:${p.color}"></i><span>${p.name}</span><span class="num">${fmtInt(p.n)}</span><span class="pct">${fmtPct(p.n / total)}</span>`).join('') +
    '</div>';

  const rows = [
    ['Sequence A', `${fmtInt(r.n)} bp`], ['Sequence B', `${fmtInt(r.m)} bp`],
    ['Run time', fmtMs(r.ms)], ['Final band half-width', fmtInt(r.band)],
    ['DP cells computed', fmtInt(r.cells)], ['Traceback memory', fmtBytes(r.tracebackBytes)],
    [`${r.k}-mer Jaccard similarity`, r.jaccard.toFixed(3)],
  ];
  $('align-details').innerHTML = rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('');

  view.A = r.alignedA; view.B = r.alignedB; view.page = 0; view.hl = -1;
  const L = view.A.length;
  view.rowStartA = []; view.rowStartB = [];
  let pa = 0, pb = 0;
  for (let c = 0; c < L; c++) {
    if (c % COLS === 0) { view.rowStartA.push(pa); view.rowStartB.push(pb); }
    if (view.A[c] !== '-') pa++;
    if (view.B[c] !== '-') pb++;
  }
  view.totalA = pa; view.totalB = pb;

  const nb = Math.max(1, Math.min(L, 320)), size = L / nb;
  view.bins = [];
  for (let i = 0; i < nb; i++) {
    const s = Math.floor(i * size), e = Math.max(s + 1, Math.floor((i + 1) * size));
    let mis = 0, gap = 0;
    for (let c = s; c < e; c++) {
      const a = view.A[c], b = view.B[c];
      if (a === '-' || b === '-') gap++; else if (a !== b) mis++;
    }
    view.bins.push({ s, e, mis, gap, frac: (mis + gap) / (e - s) });
  }
  $('pg-jump').max = L;
  renderPage();
  mountChart($('overview'), renderOverview);
}

function renderPage() {
  const A = view.A, B = view.B, L = A.length;
  const pages = Math.max(1, Math.ceil(L / PAGE_COLS));
  view.page = Math.min(Math.max(0, view.page), pages - 1);
  const first = view.page * PAGE_COLS, last = Math.min(L, first + PAGE_COLS);
  const w = String(Math.max(view.totalA, view.totalB)).length;
  const pad = (n) => String(n).padStart(w, ' ');
  let html = '';
  for (let s = first; s < last; s += COLS) {
    const e = Math.min(last, s + COLS), row = s / COLS;
    let sa = '', sb = '', mid = '', cur = null, runA = '', runB = '';
    const flush = () => {
      if (!runA) return;
      if (cur) { sa += `<span class="${cur}">${runA}</span>`; sb += `<span class="${cur}">${runB}</span>`; }
      else { sa += runA; sb += runB; }
      runA = runB = '';
    };
    for (let c = s; c < e; c++) {
      const a = A[c], b = B[c];
      let cls = a === '-' || b === '-' ? 'g' : a !== b ? 'x' : '';
      mid += cls === 'g' ? ' ' : cls === 'x' ? '·' : '|';
      if (c === view.hl) cls = (cls + ' hl').trim();
      if (cls !== cur) { flush(); cur = cls; }
      runA += a; runB += b;
    }
    flush();
    const startA = view.rowStartA[row], startB = view.rowStartB[row];
    const endA = view.rowStartA[row + 1] ?? view.totalA, endB = view.rowStartB[row + 1] ?? view.totalB;
    html += `<div class="blk" data-row="${row}"><span class="num">A ${pad(startA + 1)} </span>${sa}<span class="num"> ${endA}</span>\n` +
      `<span class="mid">  ${' '.repeat(w)} ${mid}</span>\n` +
      `<span class="num">B ${pad(startB + 1)} </span>${sb}<span class="num"> ${endB}</span></div>`;
  }
  $('viewer').innerHTML = html;
  $('pg-info').textContent = `Columns ${fmtInt(first + 1)}–${fmtInt(last)} of ${fmtInt(L)} · page ${view.page + 1} / ${pages}`;
  $('pg-first').disabled = $('pg-prev').disabled = view.page === 0;
  $('pg-last').disabled = $('pg-next').disabled = view.page >= pages - 1;
  if (chartRenderers.has($('overview'))) renderOverview();
}

function jumpTo(col) {
  const L = view.A.length;
  if (!L) return;
  col = Math.min(Math.max(0, col), L - 1);
  view.hl = col;
  view.page = Math.floor(col / PAGE_COLS);
  renderPage();
  const blk = $('viewer').querySelector(`[data-row="${Math.floor(col / COLS)}"]`);
  if (blk) $('viewer').scrollTop = blk.offsetTop - $('viewer').offsetTop - 14;
  $('pg-jump').value = col + 1;
}
const goPage = (p) => { view.page = p; view.hl = -1; renderPage(); $('viewer').scrollTop = 0; };
$('pg-first').addEventListener('click', () => goPage(0));
$('pg-prev').addEventListener('click', () => goPage(view.page - 1));
$('pg-next').addEventListener('click', () => goPage(view.page + 1));
$('pg-last').addEventListener('click', () => goPage(Infinity));
$('pg-jump').addEventListener('change', () => jumpTo(Number($('pg-jump').value) - 1));
$('pg-diff').addEventListener('click', () => {
  const A = view.A, B = view.B;
  let c = view.hl >= 0 ? view.hl + 1 : view.page * PAGE_COLS;
  while (c < A.length && A[c] === B[c]) c++;
  if (c < A.length) jumpTo(c); else toast('No more differences after this point.');
});
$('pg-prevdiff').addEventListener('click', () => {
  const A = view.A, B = view.B;
  let c = view.hl >= 0 ? view.hl - 1 : view.page * PAGE_COLS - 1;
  while (c >= 0 && A[c] === B[c]) c--;
  if (c >= 0) jumpTo(c); else toast('No differences before this point.');
});

function renderOverview() {
  const el = $('overview'), bins = view.bins, L = view.A.length;
  if (!L) return;
  const W = el.clientWidth || 600, H = 170, m = { l: 44, r: 12, t: 10, b: 26 };
  const iw = W - m.l - m.r, ih = H - m.t - m.b;
  const maxF = Math.max(0.01, ...bins.map((b) => b.frac));
  const step = maxF <= 0.05 ? 0.01 : maxF <= 0.1 ? 0.02 : maxF <= 0.25 ? 0.05 : maxF <= 0.5 ? 0.1 : 0.25;
  const yMax = Math.ceil(maxF / step - 1e-9) * step;
  const x = (c) => m.l + (c / L) * iw, y = (f) => m.t + ih - (f / yMax) * ih;
  let pts = bins.map((b) => [x((b.s + b.e) / 2), y(b.frac)]);
  if (pts.length === 1) pts = [[x(0), pts[0][1]], [x(L), pts[0][1]]];
  const line = pts.map((p, i) => (i ? 'L' : 'M') + p[0].toFixed(1) + ',' + p[1].toFixed(1)).join('');
  const area = line + `L${pts[pts.length - 1][0].toFixed(1)},${y(0)}L${pts[0][0].toFixed(1)},${y(0)}Z`;
  let grid = '';
  for (let v = 0; v <= yMax + 1e-9; v += step) {
    grid += `<line class="grid" x1="${m.l}" x2="${W - m.r}" y1="${y(v)}" y2="${y(v)}"/>` +
      `<text x="${m.l - 6}" y="${y(v) + 3.5}" text-anchor="end">${Math.round(v * 100)}%</text>`;
  }
  let xt = '';
  const nt = Math.max(2, Math.min(6, Math.floor(iw / 100)));
  for (let i = 0; i <= nt; i++) {
    const c = Math.round((L * i) / nt);
    xt += `<text x="${x(c)}" y="${H - 6}" text-anchor="${i === 0 ? 'start' : i === nt ? 'end' : 'middle'}">${fmtCompact(c)}</text>`;
  }
  const ws = view.page * PAGE_COLS, we = Math.min(L, ws + PAGE_COLS);
  el.innerHTML = `<svg height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="Divergence along the alignment">
    ${grid}${xt}
    <rect class="window" x="${x(ws)}" y="${m.t}" width="${Math.max(2, x(we) - x(ws))}" height="${ih}"/>
    <path d="${area}" fill="var(--series-1)" opacity="0.12"/>
    <path d="${line}" fill="none" stroke="var(--series-1)" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>
    <line class="axis" x1="${m.l}" x2="${W - m.r}" y1="${y(0)}" y2="${y(0)}"/>
    <line class="cross" y1="${m.t}" y2="${m.t + ih}" visibility="hidden"/>
    <circle class="hdot" r="4" fill="var(--series-1)" stroke="var(--surface)" stroke-width="2" visibility="hidden"/>
    <rect class="hit" x="${m.l}" y="0" width="${iw}" height="${H}" fill="transparent" style="cursor:pointer"/>
  </svg>`;
  const hit = el.querySelector('.hit'), cross = el.querySelector('.cross'), dot = el.querySelector('.hdot');
  const binAt = (ev) => {
    const r = hit.getBoundingClientRect();
    const i = Math.min(bins.length - 1, Math.max(0, Math.floor(((ev.clientX - r.left) / r.width) * bins.length)));
    return bins[i];
  };
  hit.addEventListener('mousemove', (ev) => {
    const b = binAt(ev), cx = x((b.s + b.e) / 2);
    cross.setAttribute('x1', cx); cross.setAttribute('x2', cx); cross.setAttribute('visibility', 'visible');
    dot.setAttribute('cx', cx); dot.setAttribute('cy', y(b.frac)); dot.setAttribute('visibility', 'visible');
    showTip(`<div class="t-head">Columns ${fmtInt(b.s + 1)}–${fmtInt(b.e)}</div>
      <div class="t-row">Differing<b>${fmtPct(b.frac, 1)}</b></div>
      <div class="t-row">Mismatches<b>${fmtInt(b.mis)}</b></div>
      <div class="t-row">Gaps<b>${fmtInt(b.gap)}</b></div>
      <div class="t-foot">Click to open in the viewer</div>`, ev.clientX, ev.clientY);
  });
  hit.addEventListener('mouseleave', () => { cross.setAttribute('visibility', 'hidden'); dot.setAttribute('visibility', 'hidden'); hideTip(); });
  hit.addEventListener('click', (ev) => {
    const b = binAt(ev);
    let c = b.s;
    while (c < b.e && view.A[c] === view.B[c]) c++;
    jumpTo(c < b.e ? c : b.s);
    $('viewer').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  });
}

$('dl-aln').addEventListener('click', () => {
  const r = view.result;
  if (!r) return;
  const A = view.A, B = view.B, w = String(Math.max(view.totalA, view.totalB)).length;
  const out = [
    '# DNA Sequence Aligner - global alignment',
    `# Lengths: ${r.n} x ${r.m}   Score: ${r.score}   Identity: ${fmtPct(r.identity)}`,
    `# Matches: ${r.matches}   Mismatches: ${r.mismatches}   Gaps: ${r.gaps}   Band: ${r.band} (${r.proven ? 'proven optimal' : 'optimality not proven'})`,
    '',
  ];
  for (let s = 0, row = 0; s < A.length; s += COLS, row++) {
    const e = Math.min(A.length, s + COLS);
    let mid = '';
    for (let c = s; c < e; c++) mid += A[c] === '-' || B[c] === '-' ? ' ' : A[c] === B[c] ? '|' : '.';
    const endA = view.rowStartA[row + 1] ?? view.totalA, endB = view.rowStartB[row + 1] ?? view.totalB;
    out.push(`A ${String(view.rowStartA[row] + 1).padStart(w)} ${A.slice(s, e)} ${endA}`,
      `  ${' '.repeat(w)} ${mid}`,
      `B ${String(view.rowStartB[row] + 1).padStart(w)} ${B.slice(s, e)} ${endB}`, '');
  }
  download('alignment.txt', out.join('\n'));
});
$('dl-json').addEventListener('click', () => {
  const r = view.result;
  if (!r) return;
  const { alignedA, alignedB, ...summary } = r;
  download('alignment-report.json', JSON.stringify({ generatedAt: new Date().toISOString(), scoring: { match: 1, mismatch: -1, gap: -2 }, ...summary }, null, 2), 'application/json');
});

/* =====================================================================
   K-MERS
   ===================================================================== */
const updK = bindSeqInput($('seq-k'), $('meta-k'), $('err-k'), $('file-k'));
$('km-use-a').addEventListener('click', () => { $('seq-k').value = $('seq-a').value; updK(); });
// Random 50,000 bp with two planted motifs, so the most frequent k-mers are meaningful.
$('km-example').addEventListener('click', () => {
  const a = 'ACGT', parts = [];
  const motifs = ['TATAAAAG', 'GGGCGGGC'];
  for (let i = 0; i < 250; i++) {
    let chunk = '';
    for (let j = 0; j < 192; j++) chunk += a[(Math.random() * 4) | 0];
    parts.push(chunk, motifs[i % 3 === 0 ? 1 : 0]);
  }
  $('seq-k').value = parts.join('');
  updK();
  toast('Loaded 50,000 bp with the motifs TATAAAAG and GGGCGGGC planted in it.', 'success');
});
let kmerResult = null;

$('km-btn').addEventListener('click', (e) => runBusy(e.currentTarget, 'Counting…', async () => {
  if (!updK().length && updA().length) { $('seq-k').value = $('seq-a').value; updK(); }
  requireValid(updK(), 'The sequence');
  const r = await api('/api/kmers', { seq: $('seq-k').value, k: Number($('km-k').value), top: Number($('km-top').value) });
  kmerResult = r;
  $('km-empty').hidden = true;
  $('km-results').hidden = false;
  $('km-summary').textContent = `${fmtInt(r.length)} bp indexed with k = ${r.k}`;
  const possible = r.k <= 15 ? fmtInt(4 ** r.k) : `4^${r.k}`;
  kpis($('km-kpis'), [
    { label: 'k-mers indexed', value: fmtInt(r.total), note: `Windows of length ${r.k}` },
    { label: 'Distinct k-mers', value: fmtInt(r.distinct), note: `Out of ${possible} possible` },
    { label: 'Table memory', value: fmtBytes(r.memoryBytes), note: 'Hash-table estimate' },
    { label: 'Index time', value: fmtMs(r.ms), note: 'Rolling 2-bit encoding, O(n)' },
  ]);
  $('km-chart-title').textContent = `Top ${r.top.length} most frequent ${r.k}-mers`;
  table($('km-table'), ['#', { t: 'k-mer', l: true }, 'Count', 'Share'],
    r.top.map((d, i) => [i + 1, { v: d.kmer, cls: 'mono' }, fmtInt(d.count), fmtPct(d.count / r.total, 3)]));
  mountChart($('km-chart'), () => renderBars($('km-chart'), r));
}));
$('km-dl').addEventListener('click', () => {
  if (!kmerResult) return;
  download(`top-${kmerResult.k}-mers.csv`, toCsv([['rank', 'kmer', 'count', 'share'],
    ...kmerResult.top.map((d, i) => [i + 1, d.kmer, d.count, (d.count / kmerResult.total).toFixed(6)])]), 'text/csv');
});

function renderBars(el, r) {
  const data = r.top, W = el.clientWidth || 600;
  const labelW = Math.min(W * 0.45, r.k * 7.4 + 16), valueW = 64, rowH = 26, barH = 16;
  const iw = Math.max(40, W - labelW - valueW), H = data.length * rowH + 4;
  const max = Math.max(1, ...data.map((d) => d.count));
  let body = '';
  data.forEach((d, i) => {
    const y = i * rowH + (rowH - barH) / 2, w = Math.max(2, (d.count / max) * iw), x0 = labelW, rr = Math.min(4, w / 2);
    const path = `M${x0},${y}H${x0 + w - rr}Q${x0 + w},${y} ${x0 + w},${y + rr}V${y + barH - rr}Q${x0 + w},${y + barH} ${x0 + w - rr},${y + barH}H${x0}Z`;
    const label = d.kmer.length > 22 ? d.kmer.slice(0, 20) + '…' : d.kmer;
    body += `<g class="bar" data-i="${i}">
      <rect x="0" y="${i * rowH}" width="${W}" height="${rowH}" fill="transparent"/>
      <text class="label-mono" x="${labelW - 10}" y="${y + barH / 2 + 4}" text-anchor="end">${label}</text>
      <path d="${path}" fill="var(--series-1)"/>
      <text class="value" x="${x0 + w + 6}" y="${y + barH / 2 + 4}">${fmtInt(d.count)}</text>
    </g>`;
  });
  el.innerHTML = `<svg height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="Most frequent k-mers">
    <line class="axis" x1="${labelW}" x2="${labelW}" y1="0" y2="${H - 4}"/>${body}</svg>`;
  el.querySelectorAll('.bar').forEach((g) => {
    const d = data[Number(g.dataset.i)];
    g.addEventListener('mousemove', (ev) => showTip(`<div class="t-head" style="font-family:var(--mono)">${d.kmer}</div>
      <div class="t-row">Occurrences<b>${fmtInt(d.count)}</b></div>
      <div class="t-row">Share of windows<b>${fmtPct(d.count / r.total, 3)}</b></div>`, ev.clientX, ev.clientY));
    g.addEventListener('mouseleave', hideTip);
  });
}

/* =====================================================================
   SEQUENCE OPERATIONS
   ===================================================================== */
const updO = bindSeqInput($('seq-o'), $('meta-o'), $('err-o'), null);
const SHORT_SEQ = 'ACGTTGCAACGTGATTACAGATTACA';
const SHORT_SCRIPT = 'insert 4 GGG\nerase 0 2\nfind GATTACA\nfindall ACG\nat 10\nset 0 T\nat 0\ninsert 0 TTTT\nerase 5 3';
const LONG_SCRIPT = '# 100,000 bp: positions in the middle make the list walk ~50,000 nodes\ninsert 50000 GATTACA\nfind GATTACA\nfindall ACGTA\nat 75000\nset 75000 G\nerase 25000 100\ninsert 0 TTTTTTTTTT\nat 90000\nerase 99000 500';
$('seq-o').value = SHORT_SEQ; $('ops-script').value = SHORT_SCRIPT; updO();
$('ops-short').addEventListener('click', () => { $('seq-o').value = SHORT_SEQ; $('ops-script').value = SHORT_SCRIPT; updO(); });
$('ops-random').addEventListener('click', () => {
  const a = 'ACGT', out = new Array(100000);
  for (let i = 0; i < out.length; i++) out[i] = a[(Math.random() * 4) | 0];
  $('seq-o').value = out.join('');
  $('ops-script').value = LONG_SCRIPT;
  updO();
});
document.querySelectorAll('.chip').forEach((c) => c.addEventListener('click', () => {
  const t = $('ops-script');
  t.value = t.value.replace(/\s*$/, '') + (t.value.trim() ? '\n' : '') + c.dataset.tpl;
  t.focus();
  t.setSelectionRange(t.value.length, t.value.length);
}));

$('ops-btn').addEventListener('click', (e) => runBusy(e.currentTarget, 'Running…', async () => {
  const a = updO();
  if (a.invalid.length) throw new Error('The starting sequence contains invalid characters.');
  const r = await api('/api/ops', { seq: $('seq-o').value, script: $('ops-script').value });
  $('ops-empty').hidden = true;
  $('ops-results').hidden = false;
  const totA = r.steps.reduce((s, x) => s + x.array.us, 0), totL = r.steps.reduce((s, x) => s + x.list.us, 0);
  const failed = r.steps.filter((s) => !s.array.ok).length;
  $('ops-summary').textContent = `${r.steps.length} operation${r.steps.length === 1 ? '' : 's'} on ${fmtInt(r.initialLength)} bp${failed ? ` · ${failed} rejected` : ''}`;
  const agree = r.identical && r.finalLength === r.listLength;
  kpis($('ops-kpis'), [
    { label: 'Final length', value: `${fmtInt(r.finalLength)} bp`, note: `Started at ${fmtInt(r.initialLength)} bp` },
    { label: 'Structures agree', value: agree ? '<span class="badge good">✓ Identical</span>' : '<span class="badge bad">✗ Differ</span>', note: 'Array and list hold the same bases' },
    { label: 'Total time', value: `${fmtMs(totA / 1000)} <span class="muted small">vs</span> ${fmtMs(totL / 1000)}`, note: 'Array vs linked list' },
    { label: 'Memory', value: `${fmtBytes(r.arrayMemoryBytes)} <span class="muted small">vs</span> ${fmtBytes(r.listMemoryBytes)}`, note: 'Array vs linked list' },
  ]);
  table($('ops-table'),
    ['#', { t: 'Operation', l: true }, { t: 'Array result', l: true }, 'Array time', { t: 'Linked-list result', l: true }, 'List time', { t: 'Comparison', l: true }],
    r.steps.map((s, i) => {
      let cmp = '—';
      if (s.array.ok && s.list.ok) {
        if (Math.max(s.array.us, s.list.us) < 1) cmp = '<span class="muted">≈ same (under 1 µs)</span>';
        else if (s.array.us <= s.list.us) cmp = `Array ${p3(ratio(s.list.us, Math.max(s.array.us, 1e-3)))}× faster`;
        else cmp = `List ${p3(ratio(s.array.us, Math.max(s.list.us, 1e-3)))}× faster`;
      }
      return [i + 1, { v: esc(s.op), cls: 'mono' },
        { v: `<span title="${esc(s.array.result)}">${esc(s.array.result)}</span>`, cls: 'mono clip' + (s.array.ok ? '' : ' fail') }, fmtMs(s.array.us / 1000),
        { v: `<span title="${esc(s.list.result)}">${esc(s.list.result)}</span>`, cls: 'mono clip' + (s.list.ok ? '' : ' fail') }, fmtMs(s.list.us / 1000),
        { v: cmp, cls: 'l' }];
    }));
  $('ops-preview').textContent = r.preview || '(empty)';
  $('ops-final-note').textContent = r.truncated ? `First ${fmtInt(r.preview.length)} of ${fmtInt(r.finalLength)} bp` : `${fmtInt(r.finalLength)} bp`;
}));

/* =====================================================================
   PERFORMANCE
   ===================================================================== */
const METRICS = [
  { key: 'buildMs', title: 'Build (append n bases)', ms: (v) => v },
  { key: 'traverseMs', title: 'Sequential traversal', ms: (v) => v },
  { key: 'accessUs', title: 'Random access, per lookup', ms: (v) => v / 1000 },
  { key: 'insertUs', title: 'Insert 10 bases, per operation', ms: (v) => v / 1000 },
  { key: 'eraseUs', title: 'Erase 10 bases, per operation', ms: (v) => v / 1000 },
  { key: 'searchMs', title: 'KMP search, all matches', ms: (v) => v },
  { key: 'memoryBytes', title: 'Memory', bytes: true },
];
let benchResult = null;

$('bench-quick').addEventListener('click', (e) => runBusy(e.currentTarget, 'Running…', () => runBench(true)));
$('bench-full').addEventListener('click', (e) => runBusy(e.currentTarget, 'Running…', () => runBench(false)));
async function runBench(quick) {
  const r = await api('/api/bench?quick=' + (quick ? 1 : 0));
  benchResult = r;
  showBench(r, quick);
}

function showBench(r, quick) {
  $('bench-empty').hidden = true;
  $('bench-results').hidden = false;
  const ns = [...new Set(r.structures.map((s) => s.n))];
  const nMax = ns[ns.length - 1];
  const row = (name, n) => r.structures.find((s) => s.n === n && s.structure === name);
  const A = row('array', nMax), L = row('linked list', nMax);
  $('bench-summary').textContent = `${quick ? 'Quick' : 'Full'} run · largest n = ${fmtInt(nMax)} bases · ${new Date().toLocaleTimeString()}`;

  const aln = r.alignLow[r.alignLow.length - 1];
  const searchRatio = ratio(L.searchMs, A.searchMs);
  const findings = [
    { big: fmtRatio(ratio(L.accessUs, A.accessUs)), what: 'Slower random access in the linked list', why: `${fmtMs(L.accessUs / 1000)} vs ${fmtMs(A.accessUs / 1000)} per lookup: O(n) pointer walk vs O(1) indexing.` },
    { big: fmtRatio(ratio(L.insertUs, A.insertUs)), what: 'Slower insert in the linked list', why: `Both are O(n), but memmove streams memory while the list chases pointers it cannot prefetch.` },
    { big: fmtRatio(ratio(L.memoryBytes, A.memoryBytes)), what: 'More memory in the linked list', why: `${r.nodeBytes} B per node (${r.nodeHeapBytes} B on the heap) vs 1 B per base in the array.` },
    { big: searchRatio > 0.8 && searchRatio < 1.25 ? '≈ 1×' : fmtRatio(searchRatio), what: 'KMP search cost, list vs array', why: 'Search is a single linear pass on both structures. Branching per character dominates, not layout.' },
  ];
  if (aln) findings.push({ big: fmtMs(aln.ms), what: `To align ${fmtInt(aln.n)} bp pairs`, why: `At ${fmtPct(r.lowRate, 0)} mutation; a full DP table would need ${fmtBytes((aln.n + 1) * (aln.m + 1) * 8)}.` });
  $('findings').innerHTML = findings.map((f) => `<div class="finding"><div class="big">${f.big}</div><div class="what">${f.what}</div><div class="why">${f.why}</div></div>`).join('');

  const pick = (name, m) => ns.map((n) => { const x = row(name, n); return m.bytes ? x[m.key] : m.ms(x[m.key]); });
  $('bench-charts').innerHTML = METRICS.map((_, i) => `<div class="chart" id="bc-${i}"></div>`).join('');
  METRICS.forEach((m, i) => {
    const series = [
      { name: 'Array', color: 'var(--series-1)', values: pick('array', m) },
      { name: 'Linked list', color: 'var(--series-2)', values: pick('linked list', m) },
    ];
    mountChart($('bc-' + i), () => lineChart($('bc-' + i), { title: m.title, xs: ns, series, fmt: m.bytes ? fmtBytes : fmtMs, bytes: m.bytes }));
  });

  table($('t-struct'), ['n', { t: 'Structure', l: true }, 'Build', 'Traverse', 'Random access', 'Insert', 'Erase', 'KMP search', 'Memory'],
    r.structures.map((s) => [fmtInt(s.n), { v: s.structure, cls: 'l' }, fmtMs(s.buildMs), fmtMs(s.traverseMs),
      fmtMs(s.accessUs / 1000), fmtMs(s.insertUs / 1000), fmtMs(s.eraseUs / 1000), fmtMs(s.searchMs), fmtBytes(s.memoryBytes)]));
  $('node-note').textContent = `A list node is ${r.nodeBytes} B (1 B base, padding, two pointers); the allocator hands out ${r.nodeHeapBytes} B blocks.`;
  table($('t-mem'), ['n', 'Char array', '2-bit packed', 'List (sizeof)', 'List (heap)', '12-mer table'],
    r.memory.map((m) => [fmtInt(m.n), fmtBytes(m.charArray), fmtBytes(m.packed), fmtBytes(m.listSizeof), fmtBytes(m.listHeap), fmtBytes(m.kmerTable)]));
  table($('t-alnmem'), ['n', 'Full scores', 'Full traceback', 'Linear space', 'Band w=64', 'Band w=512'],
    r.alignmentMemory.map((a) => [fmtInt(a.n), fmtBytes(a.fullScores), fmtBytes(a.fullTraceback), fmtBytes(a.linearScore), fmtBytes(a.band64), fmtBytes(a.band512)]));
  const alnRows = (rate, rows) => rows.map((a) => [fmtPct(rate, 0), fmtInt(a.n), fmtInt(a.m), a.band,
    { v: a.proven ? '<span class="badge good">✓ Yes</span>' : '<span class="badge warn">Not proven</span>', cls: 'l' },
    fmtMs(a.ms), fmtInt(a.cells), fmtBytes(a.tracebackBytes), fmtPct(a.identity), a.jaccard.toFixed(3),
    { v: a.exact === null ? '<span class="muted">Skipped (O(n·m))</span>' : a.exact === a.score ? `<span class="badge good">✓ ${fmtInt(a.exact)}</span>` : `<span class="badge bad">✗ ${fmtInt(a.exact)}</span>`, cls: 'l' }]);
  table($('t-aln'), ['Mutation', 'n', 'm', 'Band', { t: 'Optimal', l: true }, 'Time', 'DP cells', 'Traceback', 'Identity', '12-mer Jaccard', { t: 'Exact score check', l: true }],
    [...alnRows(r.lowRate, r.alignLow), ...alnRows(r.highRate, r.alignHigh)]);
}

$('bench-dl').addEventListener('click', () => {
  if (!benchResult) return;
  download('benchmark.csv', toCsv([
    ['n', 'structure', 'build_ms', 'traverse_ms', 'access_us', 'insert_us', 'erase_us', 'search_ms', 'memory_bytes'],
    ...benchResult.structures.map((s) => [s.n, s.structure, s.buildMs, s.traverseMs, s.accessUs, s.insertUs, s.eraseUs, s.searchMs, s.memoryBytes]),
  ]), 'text/csv');
});

// Log-log line chart with two series, crosshair and tooltip.
function lineChart(el, { title, xs, series, fmt, bytes }) {
  const W = el.clientWidth || 320, H = 220, m = { l: 60, r: 14, t: 32, b: 28 };
  const iw = W - m.l - m.r, ih = H - m.t - m.b;
  const vals = series.flatMap((s) => s.values).filter((v) => v > 0);
  const vmin = vals.length ? Math.min(...vals) : 1, vmax = vals.length ? Math.max(...vals) : 10;
  const cands = [];
  if (bytes) { for (let k = 0; k <= 5; k++) for (const mul of [1, 10, 100]) cands.push(mul * 1024 ** k); }
  else { for (let e = -9; e <= 6; e++) cands.push(10 ** e); }
  cands.sort((a, b) => a - b);
  const tLo = [...cands].reverse().find((c) => c <= vmin) ?? cands[0];
  const tHi = cands.find((c) => c >= vmax && c > tLo) ?? cands[cands.length - 1];
  let ticks = cands.filter((c) => c >= tLo && c <= tHi);
  const every = Math.ceil(ticks.length / 5);
  ticks = ticks.filter((_, i) => i % every === 0 || i === ticks.length - 1);
  const lo = Math.log10(tLo), hi = Math.log10(tHi);
  const xlo = Math.log10(xs[0]), xhi = Math.log10(xs[xs.length - 1]);
  const x = (n) => m.l + (xhi === xlo ? iw / 2 : ((Math.log10(n) - xlo) / (xhi - xlo)) * iw);
  const y = (v) => m.t + ih - ((Math.log10(Math.max(v, tLo)) - lo) / (hi - lo)) * ih;
  let grid = '';
  for (const v of ticks) {
    grid += `<line class="grid" x1="${m.l}" x2="${W - m.r}" y1="${y(v)}" y2="${y(v)}"/>` +
      `<text x="${m.l - 8}" y="${y(v) + 3.5}" text-anchor="end">${bytes ? fmtBytes(v) : fmtMs(v)}</text>`;
  }
  const xt = xs.map((n, i) => `<text x="${x(n)}" y="${H - 6}" text-anchor="${xs.length > 1 && i === 0 ? 'start' : xs.length > 1 && i === xs.length - 1 ? 'end' : 'middle'}">n = ${fmtCompact(n)}</text>`).join('');
  const lines = series.map((s) => {
    const d = s.values.map((v, i) => (i ? 'L' : 'M') + x(xs[i]).toFixed(1) + ',' + y(v).toFixed(1)).join('');
    const dots = s.values.map((v, i) => `<circle cx="${x(xs[i])}" cy="${y(v)}" r="4" fill="${s.color}" stroke="var(--surface)" stroke-width="2"/>`).join('');
    return `<path d="${d}" fill="none" stroke="${s.color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>${dots}`;
  }).join('');
  el.innerHTML = `<svg height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${title}">
    <text class="title" x="0" y="14">${title}</text>
    ${grid}${xt}
    <line class="cross" y1="${m.t}" y2="${m.t + ih}" visibility="hidden"/>
    ${lines}
    <rect class="hit" x="0" y="${m.t - 6}" width="${W}" height="${ih + 12}" fill="transparent"/>
  </svg>`;
  const hit = el.querySelector('.hit'), cross = el.querySelector('.cross');
  hit.addEventListener('mousemove', (ev) => {
    const r = hit.getBoundingClientRect(), px = ((ev.clientX - r.left) / r.width) * W;
    let best = 0;
    xs.forEach((n, i) => { if (Math.abs(x(n) - px) < Math.abs(x(xs[best]) - px)) best = i; });
    const cx = x(xs[best]);
    cross.setAttribute('x1', cx); cross.setAttribute('x2', cx); cross.setAttribute('visibility', 'visible');
    const [a, l] = series.map((s) => s.values[best]);
    const word = bytes ? 'larger' : 'slower';
    const foot = a > 0 && l > 0 ? (l >= a ? `Linked list ${p3(l / a)}× ${word}` : `Array ${p3(a / l)}× ${word}`) : '';
    showTip(`<div class="t-head">${title} · n = ${fmtInt(xs[best])}</div>` +
      series.map((s) => `<div class="t-row"><i class="dot" style="background:${s.color}"></i>${s.name}<b>${fmt(s.values[best])}</b></div>`).join('') +
      (foot ? `<div class="t-foot">${foot}</div>` : ''), ev.clientX, ev.clientY);
  });
  hit.addEventListener('mouseleave', () => { cross.setAttribute('visibility', 'hidden'); hideTip(); });
}

// ------------------------------------------------------------------ start
selectPage(location.hash.slice(1) || 'align');
