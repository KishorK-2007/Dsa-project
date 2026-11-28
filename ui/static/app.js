'use strict';

// ------------------------------------------------------------------ helpers
const $ = (id) => document.getElementById(id);
const p3 = (v) => String(Number(v.toPrecision(3)));
const fmtInt = (n) => Number(n).toLocaleString('en-US');
const fmtPct = (v, d = 2) => (v * 100).toFixed(d) + '%';

function fmtBytes(b) {
  const u = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  let i = 0;
  while (b >= 1024 && i < u.length - 1) { b /= 1024; i++; }
  return (i === 0 ? Math.round(b) : p3(b)) + ' ' + u[i];
}
function fmtMs(ms) {
  if (!(ms > 0)) return '0';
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
function cleanSeq(text) {
  return text.split(/\r?\n/).filter((l) => !/^[>;]/.test(l)).join('').replace(/\s+/g, '');
}
function bindCount(textarea, label) {
  const update = () => { label.textContent = fmtInt(cleanSeq(textarea.value).length) + ' bp'; };
  textarea.addEventListener('input', update);
  update();
  return update;
}
function bindFile(input, textarea, update) {
  input.addEventListener('change', () => {
    const f = input.files[0];
    if (!f) return;
    const r = new FileReader();
    r.onload = () => { textarea.value = r.result; update(); };
    r.readAsText(f);
    input.value = '';
  });
}
function randomDna(n) {
  const a = 'ACGT', out = new Array(n);
  for (let i = 0; i < n; i++) out[i] = a[(Math.random() * 4) | 0];
  return out.join('');
}

async function api(path, body) {
  const res = await fetch(path, body === undefined ? {} : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  let data;
  try { data = await res.json(); } catch { throw new Error(`server returned ${res.status}`); }
  if (!res.ok || data.error) throw new Error(data.error || `server returned ${res.status}`);
  return data;
}

async function busy(btn, label, errBox, fn) {
  const old = btn.textContent;
  btn.disabled = true;
  btn.textContent = label;
  errBox.hidden = true;
  try { await fn(); }
  catch (e) { errBox.textContent = e.message; errBox.hidden = false; }
  finally { btn.disabled = false; btn.textContent = old; }
}

function tiles(el, items) {
  el.innerHTML = items.map((t) => `
    <div class="tile">
      <div class="label">${t.label}</div>
      <div class="value">${t.value}</div>
      ${t.note ? `<div class="note">${t.note}</div>` : ''}
    </div>`).join('');
}

function table(el, head, rows) {
  el.innerHTML = '<thead><tr>' + head.map((h) => `<th class="${h.l ? 'l' : ''}">${h.t ?? h}</th>`).join('') +
    '</tr></thead><tbody>' + rows.map((r) => '<tr>' + r.map((c) =>
      typeof c === 'object' && c !== null ? `<td class="${c.cls || ''}">${c.v}</td>` : `<td>${c}</td>`).join('') +
    '</tr>').join('') + '</tbody>';
}

// tooltip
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

// re-render charts when their container resizes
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

// ------------------------------------------------------------------ tabs + engine
document.querySelectorAll('.tab').forEach((t) => t.addEventListener('click', () => selectTab(t.dataset.tab)));
function selectTab(name) {
  document.querySelectorAll('.tab').forEach((t) => t.setAttribute('aria-selected', String(t.dataset.tab === name)));
  document.querySelectorAll('.panel').forEach((p) => { p.hidden = p.id !== 'tab-' + name; });
  history.replaceState(null, '', '#' + name);
  chartRenderers.forEach((fn, el) => { if (el.offsetWidth) fn(); });
}
if (/^#(align|kmers|ops|perf)$/.test(location.hash)) selectTab(location.hash.slice(1));

api('/api/health').then((d) => {
  const e = $('engine');
  e.textContent = d.binary ? 'C++ engine ready' : 'engine not built — run make';
  e.classList.add(d.binary ? 'ok' : 'bad');
}).catch(() => { $('engine').textContent = 'server unreachable'; $('engine').classList.add('bad'); });

// ================================================================== ALIGN
const updA = bindCount($('seq-a'), $('count-a'));
const updB = bindCount($('seq-b'), $('count-b'));
bindFile($('file-a'), $('seq-a'), updA);
bindFile($('file-b'), $('seq-b'), updB);

$('gen-btn').addEventListener('click', (ev) => busy(ev.target, 'Generating…', $('align-error'), async () => {
  const d = await api('/api/generate', {
    n: Number($('gen-n').value), rate: Number($('gen-rate').value) / 100, seed: Number($('gen-seed').value),
  });
  $('seq-a').value = d.a; $('seq-b').value = d.b;
  updA(); updB();
}));

const COLS = 60, ROWS_PER_PAGE = 20, PAGE_COLS = COLS * ROWS_PER_PAGE;
const view = { A: '', B: '', rowStartA: [], rowStartB: [], page: 0, hl: -1, bins: [] };

$('align-btn').addEventListener('click', (ev) => busy(ev.target, 'Aligning…', $('align-error'), async () => {
  const r = await api('/api/align', {
    a: $('seq-a').value, b: $('seq-b').value,
    band: Number($('opt-band').value), maxBand: Number($('opt-maxband').value), k: Number($('opt-k').value),
  });
  showAlignment(r);
}));

function showAlignment(r) {
  $('align-results').hidden = false;
  tiles($('align-tiles'), [
    { label: 'Identity', value: fmtPct(r.identity), note: 'matching columns / alignment length' },
    { label: 'Score', value: fmtInt(r.score), note: 'match +1 · mismatch −1 · gap −2' },
    { label: 'Alignment length', value: fmtInt(r.length), note: `${fmtInt(r.n)} × ${fmtInt(r.m)} bp` },
    { label: 'Matches', value: fmtInt(r.matches) },
    { label: 'Mismatches', value: fmtInt(r.mismatches) },
    { label: 'Gaps', value: fmtInt(r.gaps) },
    { label: 'Band half-width', value: fmtInt(r.band),
      note: r.proven ? '<span class="badge good">✓ proven optimal</span>' : '<span class="badge warn">! optimality not proven</span>' },
    { label: 'Time', value: fmtMs(r.ms), note: fmtInt(r.cells) + ' DP cells' },
    { label: 'Traceback memory', value: fmtBytes(r.tracebackBytes) },
    { label: `${r.k}-mer Jaccard`, value: r.jaccard.toFixed(3), note: 'alignment-free similarity' },
  ]);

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
      mid += cls === 'g' ? ' ' : cls === 'x' ? '.' : '|';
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
  $('pg-info').textContent = `columns ${fmtInt(first + 1)}–${fmtInt(last)} of ${fmtInt(L)}`;
  $('pg-prev').disabled = view.page === 0;
  $('pg-next').disabled = view.page >= pages - 1;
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
  if (blk) $('viewer').scrollTop = blk.offsetTop - $('viewer').offsetTop - 12;
  $('pg-jump').value = col + 1;
}
$('pg-prev').addEventListener('click', () => { view.page--; view.hl = -1; renderPage(); $('viewer').scrollTop = 0; });
$('pg-next').addEventListener('click', () => { view.page++; view.hl = -1; renderPage(); $('viewer').scrollTop = 0; });
$('pg-jump').addEventListener('change', () => jumpTo(Number($('pg-jump').value) - 1));
$('pg-diff').addEventListener('click', () => {
  const A = view.A, B = view.B;
  let c = view.hl >= 0 ? view.hl + 1 : view.page * PAGE_COLS;
  while (c < A.length && A[c] === B[c]) c++;
  if (c < A.length) jumpTo(c);
});

function renderOverview() {
  const el = $('overview'), bins = view.bins, L = view.A.length;
  const W = el.clientWidth || 600, H = 150, m = { l: 44, r: 12, t: 10, b: 26 };
  const iw = W - m.l - m.r, ih = H - m.t - m.b;
  const maxF = Math.max(0.01, ...bins.map((b) => b.frac));
  const step = maxF <= 0.05 ? 0.01 : maxF <= 0.1 ? 0.02 : maxF <= 0.25 ? 0.05 : maxF <= 0.5 ? 0.1 : 0.25;
  const yMax = Math.ceil(maxF / step) * step;
  const x = (c) => m.l + (c / L) * iw, y = (f) => m.t + ih - (f / yMax) * ih;
  const pts = bins.map((b) => [x((b.s + b.e) / 2), y(b.frac)]);
  if (pts.length === 1) pts.unshift([x(0), pts[0][1]]), pts.push([x(L), pts[1][1]]);
  const line = pts.map((p, i) => (i ? 'L' : 'M') + p[0].toFixed(1) + ',' + p[1].toFixed(1)).join('');
  const area = line + `L${pts[pts.length - 1][0].toFixed(1)},${y(0)}L${pts[0][0].toFixed(1)},${y(0)}Z`;
  let grid = '';
  for (let v = 0; v <= yMax + 1e-9; v += step) {
    grid += `<line class="grid" x1="${m.l}" x2="${W - m.r}" y1="${y(v)}" y2="${y(v)}"/>` +
      `<text x="${m.l - 6}" y="${y(v) + 3.5}" text-anchor="end">${Math.round(v * 100)}%</text>`;
  }
  let xt = '';
  const nt = Math.max(2, Math.min(6, Math.floor(iw / 90)));
  for (let i = 0; i <= nt; i++) {
    const c = Math.round((L * i) / nt);
    xt += `<text x="${x(c)}" y="${H - 8}" text-anchor="${i === 0 ? 'start' : i === nt ? 'end' : 'middle'}">${fmtCompact(c)}</text>`;
  }
  const ws = view.page * PAGE_COLS, we = Math.min(L, ws + PAGE_COLS);
  el.innerHTML = `<svg height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="Divergence along the alignment">
    ${grid}${xt}
    <rect class="window" x="${x(ws)}" y="${m.t}" width="${Math.max(2, x(we) - x(ws))}" height="${ih}"/>
    <path d="${area}" fill="var(--series-1)" opacity="0.12"/>
    <path d="${line}" fill="none" stroke="var(--series-1)" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>
    <line class="axis" x1="${m.l}" x2="${W - m.r}" y1="${y(0)}" y2="${y(0)}"/>
    <line class="cross" id="ov-cross" y1="${m.t}" y2="${m.t + ih}" visibility="hidden"/>
    <circle id="ov-dot" r="4" fill="var(--series-1)" stroke="var(--surface)" stroke-width="2" visibility="hidden"/>
    <rect id="ov-hit" x="${m.l}" y="0" width="${iw}" height="${H}" fill="transparent" style="cursor:pointer"/>
  </svg>`;
  const hit = el.querySelector('#ov-hit'), cross = el.querySelector('#ov-cross'), dot = el.querySelector('#ov-dot');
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
      <div class="t-foot">Click to view</div>`, ev.clientX, ev.clientY);
  });
  hit.addEventListener('mouseleave', () => { cross.setAttribute('visibility', 'hidden'); dot.setAttribute('visibility', 'hidden'); hideTip(); });
  hit.addEventListener('click', (ev) => {
    const b = binAt(ev);
    let c = b.s;
    while (c < b.e && view.A[c] === view.B[c]) c++;
    jumpTo(c < b.e ? c : b.s);
  });
}

// ================================================================== KMERS
const updK = bindCount($('seq-k'), $('count-k'));
bindFile($('file-k'), $('seq-k'), updK);
$('km-use-a').addEventListener('click', () => { $('seq-k').value = $('seq-a').value; updK(); });

$('km-btn').addEventListener('click', (ev) => busy(ev.target, 'Counting…', $('km-error'), async () => {
  if (!cleanSeq($('seq-k').value)) { $('seq-k').value = $('seq-a').value; updK(); }
  const r = await api('/api/kmers', { seq: $('seq-k').value, k: Number($('km-k').value), top: Number($('km-top').value) });
  $('km-results').hidden = false;
  tiles($('km-tiles'), [
    { label: 'k-mers indexed', value: fmtInt(r.total), note: `${fmtInt(r.length)} bp sequence` },
    { label: 'Distinct k-mers', value: fmtInt(r.distinct), note: `of ${r.k <= 15 ? fmtInt(4 ** r.k) : '4^' + r.k} possible` },
    { label: 'Table memory', value: fmtBytes(r.memoryBytes), note: 'hash table estimate' },
    { label: 'Index time', value: fmtMs(r.ms), note: 'rolling 2-bit encoding' },
  ]);
  $('km-chart-title').textContent = `Top ${r.top.length} most frequent ${r.k}-mers`;
  mountChart($('km-chart'), () => renderBars($('km-chart'), r));
}));

function renderBars(el, r) {
  const data = r.top, W = el.clientWidth || 600;
  const labelW = Math.min(W * 0.45, r.k * 7.6 + 14), valueW = 56, rowH = 26, barH = 16;
  const iw = Math.max(40, W - labelW - valueW), H = data.length * rowH + 6;
  const max = Math.max(1, ...data.map((d) => d.count));
  const xs = (v) => (v / max) * iw;
  let body = '';
  data.forEach((d, i) => {
    const y = i * rowH + (rowH - barH) / 2, w = Math.max(2, xs(d.count)), x0 = labelW, rr = Math.min(4, w / 2);
    const path = `M${x0},${y}H${x0 + w - rr}Q${x0 + w},${y} ${x0 + w},${y + rr}V${y + barH - rr}Q${x0 + w},${y + barH} ${x0 + w - rr},${y + barH}H${x0}Z`;
    body += `<g class="bar" data-i="${i}">
      <rect x="0" y="${i * rowH}" width="${W}" height="${rowH}" fill="transparent"/>
      <text class="label-mono" x="${labelW - 10}" y="${y + barH / 2 + 4}" text-anchor="end">${d.kmer.length > 24 ? d.kmer.slice(0, 22) + '…' : d.kmer}</text>
      <path d="${path}" fill="var(--series-1)"/>
      <text class="value" x="${x0 + w + 6}" y="${y + barH / 2 + 4}">${fmtInt(d.count)}</text>
    </g>`;
  });
  el.innerHTML = `<svg height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="Most frequent k-mers">
    <line class="axis" x1="${labelW}" x2="${labelW}" y1="0" y2="${H - 6}"/>${body}</svg>`;
  el.querySelectorAll('.bar').forEach((g) => {
    const d = data[Number(g.dataset.i)];
    g.addEventListener('mousemove', (ev) => showTip(`<div class="t-head" style="font-family:var(--mono)">${d.kmer}</div>
      <div class="t-row">Occurrences<b>${fmtInt(d.count)}</b></div>
      <div class="t-row">Share of windows<b>${fmtPct(d.count / r.total, 3)}</b></div>`, ev.clientX, ev.clientY));
    g.addEventListener('mouseleave', hideTip);
  });
}

// ================================================================== OPS
const updO = bindCount($('seq-o'), $('count-o'));
$('ops-random').addEventListener('click', () => {
  $('seq-o').value = randomDna(100000);
  updO();
  $('ops-script').value = 'insert 50000 GATTACA\nfind GATTACA\nfindall ACGTA\nat 75000\nset 75000 G\nerase 25000 100\ninsert 0 TTTTTTTTTT\nat 99990\nerase 99000 500';
});

$('ops-btn').addEventListener('click', (ev) => busy(ev.target, 'Running…', $('ops-error'), async () => {
  const r = await api('/api/ops', { seq: $('seq-o').value, script: $('ops-script').value });
  $('ops-results').hidden = false;
  const totA = r.steps.reduce((s, x) => s + x.array.us, 0), totL = r.steps.reduce((s, x) => s + x.list.us, 0);
  tiles($('ops-tiles'), [
    { label: 'Final length', value: fmtInt(r.finalLength) + ' bp', note: `started at ${fmtInt(r.initialLength)} bp` },
    { label: 'Structures agree', value: r.identical && r.finalLength === r.listLength ? 'Yes' : 'No', note: 'array and list hold identical bases' },
    { label: 'Total time, array', value: fmtMs(totA / 1000) },
    { label: 'Total time, linked list', value: fmtMs(totL / 1000) },
    { label: 'Memory, array', value: fmtBytes(r.arrayMemoryBytes), note: 'capacity, 1 byte per base' },
    { label: 'Memory, linked list', value: fmtBytes(r.listMemoryBytes), note: '24-byte node per base' },
  ]);
  table($('ops-table'),
    ['#', { t: 'Operation', l: true }, { t: 'Array result', l: true }, 'Array time', { t: 'Linked-list result', l: true }, 'List time', { t: 'Faster', l: true }],
    r.steps.map((s, i) => {
      const faster = !s.array.ok || !s.list.ok ? '—' : Math.max(s.array.us, s.list.us) < 1 ? '≈ same (below 1 µs)' : s.array.us <= s.list.us
        ? `Array ${p3(s.list.us / Math.max(s.array.us, 1e-3))}×` : `List ${p3(s.array.us / Math.max(s.list.us, 1e-3))}×`;
      return [i + 1, { v: s.op, cls: 'mono' },
        { v: s.array.result, cls: 'mono' + (s.array.ok ? '' : ' fail') }, fmtMs(s.array.us / 1000),
        { v: s.list.result, cls: 'mono' + (s.list.ok ? '' : ' fail') }, fmtMs(s.list.us / 1000),
        { v: faster, cls: 'l' }];
    }));
  $('ops-preview').textContent = r.preview || '(empty)';
  $('ops-final-note').textContent = r.truncated ? `first ${fmtInt(r.preview.length)} of ${fmtInt(r.finalLength)} bp` : `${fmtInt(r.finalLength)} bp`;
}));

// ================================================================== PERF
const METRICS = [
  { key: 'buildMs', title: 'Build (append n bases)', ms: (v) => v },
  { key: 'traverseMs', title: 'Sequential traversal', ms: (v) => v },
  { key: 'accessUs', title: 'Random access, per operation', ms: (v) => v / 1000 },
  { key: 'insertUs', title: 'Insert 10 bases, per operation', ms: (v) => v / 1000 },
  { key: 'eraseUs', title: 'Erase 10 bases, per operation', ms: (v) => v / 1000 },
  { key: 'searchMs', title: 'KMP search, all matches', ms: (v) => v },
  { key: 'memoryBytes', title: 'Memory', bytes: true },
];

$('bench-quick').addEventListener('click', (ev) => runBench(ev.target, true));
$('bench-full').addEventListener('click', (ev) => runBench(ev.target, false));
function runBench(btn, quick) {
  return busy(btn, 'Running…', $('bench-error'), async () => {
    const r = await api('/api/bench?quick=' + (quick ? 1 : 0));
    showBench(r);
  });
}

function showBench(r) {
  $('bench-empty').hidden = true;
  $('bench-results').hidden = false;
  $('bench-tables').hidden = false;
  const ns = [...new Set(r.structures.map((s) => s.n))];
  const pick = (name, m) => ns.map((n) => {
    const row = r.structures.find((s) => s.n === n && s.structure === name);
    return m.bytes ? row[m.key] : m.ms(row[m.key]);
  });
  const box = $('bench-charts');
  box.innerHTML = METRICS.map((_, i) => `<div class="chart" id="bc-${i}"></div>`).join('');
  METRICS.forEach((m, i) => {
    const series = [
      { name: 'Array', color: 'var(--series-1)', values: pick('array', m) },
      { name: 'Linked list', color: 'var(--series-2)', values: pick('linked list', m) },
    ];
    mountChart($('bc-' + i), () => lineChart($('bc-' + i), { title: m.title, xs: ns, series, fmt: m.bytes ? fmtBytes : fmtMs, bytes: m.bytes }));
  });

  table($('t-struct'), ['n', { t: 'Structure', l: true }, 'Build', 'Traverse', 'Random access / op', 'Insert / op', 'Erase / op', 'Search', 'Memory'],
    r.structures.map((s) => [fmtInt(s.n), { v: s.structure, cls: 'l' }, fmtMs(s.buildMs), fmtMs(s.traverseMs),
      fmtMs(s.accessUs / 1000), fmtMs(s.insertUs / 1000), fmtMs(s.eraseUs / 1000), fmtMs(s.searchMs), fmtBytes(s.memoryBytes)]));
  $('node-note').textContent = `Each linked-list node is ${r.nodeBytes} B (1 B base + padding + two pointers); the allocator hands out ${r.nodeHeapBytes} B blocks.`;
  table($('t-mem'), ['n', 'Char array', '2-bit packed', 'Linked list (sizeof)', 'Linked list (heap)', '12-mer table'],
    r.memory.map((m) => [fmtInt(m.n), fmtBytes(m.charArray), fmtBytes(m.packed), fmtBytes(m.listSizeof), fmtBytes(m.listHeap), fmtBytes(m.kmerTable)]));
  table($('t-alnmem'), ['n', 'Full NW scores', 'Full NW traceback', 'Linear-space score', 'Banded w = 64', 'Banded w = 512'],
    r.alignmentMemory.map((a) => [fmtInt(a.n), fmtBytes(a.fullScores), fmtBytes(a.fullTraceback), fmtBytes(a.linearScore), fmtBytes(a.band64), fmtBytes(a.band512)]));
  const alnRows = (rate, rows) => rows.map((a) => [fmtPct(rate, 0), fmtInt(a.n), fmtInt(a.m), a.band,
    { v: a.proven ? '<span class="badge good">✓ yes</span>' : '<span class="badge warn">not proven</span>', cls: 'l' },
    fmtMs(a.ms), fmtInt(a.cells), fmtBytes(a.tracebackBytes), fmtPct(a.identity), a.jaccard.toFixed(3),
    { v: a.exact === null ? 'skipped (O(nm))' : a.exact === a.score ? `${fmtInt(a.exact)} ✓ matches` : `${fmtInt(a.exact)} ✗ differs`, cls: 'l' }]);
  table($('t-aln'), ['Mutation', 'n', 'm', 'Band', { t: 'Proven', l: true }, 'Time', 'DP cells', 'Traceback', 'Identity', '12-mer Jaccard', { t: 'Exact NW check', l: true }],
    [...alnRows(r.lowRate, r.alignLow), ...alnRows(r.highRate, r.alignHigh)]);
}

// log-log line chart with 2 series, crosshair + tooltip
function lineChart(el, { title, xs, series, fmt, bytes }) {
  const W = el.clientWidth || 320, H = 210, m = { l: 58, r: 14, t: 30, b: 28 };
  const iw = W - m.l - m.r, ih = H - m.t - m.b;
  const vals = series.flatMap((s) => s.values).filter((v) => v > 0);
  const vmin = Math.min(...vals), vmax = Math.max(...vals);
  // Candidate ticks: powers of ten for time; 1/10/100 × 1024^k for bytes so labels read 1 KB, 10 KB…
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
    const label = bytes ? fmtBytes(v) : fmtMs(v);
    grid += `<line class="grid" x1="${m.l}" x2="${W - m.r}" y1="${y(v)}" y2="${y(v)}"/>` +
      `<text x="${m.l - 6}" y="${y(v) + 3.5}" text-anchor="end">${label}</text>`;
  }
  const xt = xs.map((n, i) => `<text x="${x(n)}" y="${H - 8}" text-anchor="${xs.length > 1 && i === 0 ? 'start' : xs.length > 1 && i === xs.length - 1 ? 'end' : 'middle'}">n = ${fmtCompact(n)}</text>`).join('');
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
    const ratio = a > 0 && l > 0 ? (l >= a ? `Linked list ${p3(l / a)}× ${bytes ? 'larger' : 'slower'}` : `Array ${p3(a / l)}× ${bytes ? 'larger' : 'slower'}`) : '';
    showTip(`<div class="t-head">${title} · n = ${fmtInt(xs[best])}</div>` +
      series.map((s) => `<div class="t-row"><i class="dot" style="background:${s.color}"></i>${s.name}<b>${fmt(s.values[best])}</b></div>`).join('') +
      (ratio ? `<div class="t-foot">${ratio}</div>` : ''), ev.clientX, ev.clientY);
  });
  hit.addEventListener('mouseleave', () => { cross.setAttribute('visibility', 'hidden'); hideTip(); });
}
