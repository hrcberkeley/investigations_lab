/* EmbedScape: map a text collection by meaning. Flow: bring in -> check -> map. */
const { Deck, ScatterplotLayer, OrthographicView } = window.deck;
const MODEL = 'Xenova/multilingual-e5-small';
const PDFJS = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@6.2.108/build';
const SHEETJS = 'https://cdn.sheetjs.com/xlsx-0.20.3/package/xlsx.mjs';
const SEED = 42;
const LONG = 2000; // characters; E5 reads 512 tokens, roughly this much text

const $ = (s) => document.querySelector(s);
const fN = (n) => n.toLocaleString('en-US');
const pct = (a, b) => { const p = b ? Math.round((100 * a) / b) : 0; return a && !p ? 'under 1%' : p + '%'; };
const plural = (n, one, many = one + 's') => `${fN(n)} ${n === 1 ? one : many}`;
const clip = (s, n) => (s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s);
function h(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (v === true) e.setAttribute(k, '');
    else if (v != null && v !== false) e.setAttribute(k, v);
  }
  e.append(...kids.flat().filter((k) => k != null));
  return e;
}
const put = (el, ...kids) => el.replaceChildren(...kids.flat().filter((k) => k != null));
const status = (t) => ($('#status').textContent = t || '');

// Seeded PRNG so the same file gives the same map.
function rng(seed) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* ---------- state ---------- */
let S = null; // { name, kind, rows, fields, col, sheetNote, docNote, items, vecs, xy, cl, ex, tags, sel, hits, colorBy, hideCl, tagOn, v }
let deckgl = null, view = null, fitView = null, W = null, wh = {}, cancelled = false, focusI = -1;

/* ---------- screens ---------- */
function show(id) {
  for (const s of ['in', 'check', 'work']) $('#scr-' + s).hidden = s !== id;
  $('#nav').hidden = !S;
  for (const b of $('#nav').children) {
    b.classList.toggle('on', b.dataset.go === id);
    b.setAttribute('aria-current', b.dataset.go === id ? 'page' : 'false');
    b.disabled = b.dataset.go === 'work' && !S?.xy;
  }
  $('.skip').href = '#scr-' + id;
  $('#dsName').textContent = S?.name || '';
}
$('#nav').addEventListener('click', (e) => e.target.dataset.go && show(e.target.dataset.go));
$('#brand').addEventListener('click', () => { stopWorker(); S = null; show('in'); });

/* ---------- bring in ---------- */
function impMsg(t, err) { const m = $('#impMsg'); m.hidden = !t; m.textContent = t || ''; m.className = 'imp-msg' + (err ? ' err' : ''); }
$('#pick').addEventListener('click', () => $('#file').click());
$('#file').addEventListener('change', (e) => { readFiles([...e.target.files]); e.target.value = ''; });
$('#sampleBtn').addEventListener('click', async () => {
  const r = await fetch('./sample-multilingual.csv');
  readFiles([new File([await r.blob()], 'sample-multilingual.csv', { type: 'text/csv' })]);
});
let dragN = 0;
addEventListener('dragenter', (e) => { e.preventDefault(); dragN++; document.body.classList.add('dragging'); });
addEventListener('dragleave', () => { if (--dragN <= 0) { dragN = 0; document.body.classList.remove('dragging'); } });
addEventListener('dragover', (e) => e.preventDefault());
addEventListener('drop', (e) => { e.preventDefault(); dragN = 0; document.body.classList.remove('dragging'); readFiles([...e.dataTransfer.files]); });

const ext = (f) => (f.name.match(/\.([^.]+)$/)?.[1] || '').toLowerCase();
async function readFiles(files) {
  if (!files.length) return;
  const docs = files.filter((f) => ['txt', 'md', 'pdf'].includes(ext(f)));
  const table = files.find((f) => !docs.includes(f));
  show('in');
  try {
    if (table) {
      impMsg('Reading ' + table.name + '…');
      const e = ext(table);
      if (e === 'json') return await loadSession(table);
      if (['xlsx', 'xls'].includes(e)) await readSheet(table);
      else if (['ndjson', 'jsonl'].includes(e)) readPosts(table.name, await table.text());
      else if (['csv', 'tsv'].includes(e)) await readCsv(table);
      else throw new Error('This tool reads CSV, TSV, Excel, NDJSON, plain text, PDF and its own saved .json maps.');
      if (files.length > 1) S.sheetNote = [S.sheetNote, `Only ${table.name} was read; open the other files separately.`].filter(Boolean).join(' ');
    } else await readDocs(docs);
    impMsg('');
    review();
  } catch (err) {
    impMsg(`${table?.name || 'The files'} could not be read. ${err.message || ''}`, true);
  }
}

function newSet(name, kind, rows, fields) {
  S = { name, kind, rows, fields, col: {}, sheetNote: '', docNote: '', xy: null };
}
function readCsv(file) {
  return new Promise((ok, bad) => Papa.parse(file, {
    header: true, skipEmptyLines: 'greedy',
    complete: (r) => {
      if (!r.data.length) return bad(new Error('It has no rows below the header.'));
      newSet(file.name, 'table', r.data, r.meta.fields || Object.keys(r.data[0]));
      if (r.errors.length) S.sheetNote = `${plural(r.errors.length, 'row')} had formatting problems and may be incomplete.`;
      ok();
    },
    error: bad,
  }));
}
async function readSheet(file) {
  const XLSX = await import(SHEETJS);
  const wb = XLSX.read(await file.arrayBuffer());
  const ws = wb.Sheets[wb.SheetNames[0]];
  const rows = XLSX.utils.sheet_to_json(ws, { defval: '', raw: false });
  if (!rows.length) throw new Error('Its first sheet has no rows below the header.');
  newSet(file.name, 'table', rows, Object.keys(rows[0]));
  if (wb.SheetNames.length > 1) S.sheetNote = `Only the first sheet, ${wb.SheetNames[0]}, was read. The file has ${wb.SheetNames.length} sheets.`;
}

// Zeeschuimer NDJSON: pick out the post text, account and counts for Twitter/X, TikTok and Instagram.
function flattenPost(row) {
  const d = row.data || {};
  const g = (p, o = d) => p.split('.').reduce((a, k) => (a && typeof a === 'object' ? a[k] : undefined), o);
  const src = String(row.source_platform || '').toLowerCase();
  const pf = /twitter|x\.com/.test(src) ? 'twitter' : src.includes('instagram') ? 'instagram' : src.includes('tiktok') ? 'tiktok'
    : d.__typename === 'Tweet' || g('legacy.full_text') ? 'twitter' : g('author.uniqueId') || g('video.playAddr') ? 'tiktok'
    : g('caption.text') || g('owner.username') || d.image_versions2 ? 'instagram' : 'unknown';
  const o = {};
  for (const k in row) if (k !== 'data' && typeof row[k] !== 'object') o[k] = row[k];
  o.platform = pf;
  const ts = (s) => (s ? new Date(s * 1000).toISOString() : '');
  if (pf === 'twitter') {
    const u = g('core.user_results.result') || {}, L = d.legacy || {};
    Object.assign(o, {
      text: L.full_text || d.full_text || d.text || '',
      username: g('core.screen_name', u) || g('legacy.screen_name', u) || u.screen_name || '',
      full_name: g('core.name', u) || g('legacy.name', u) || u.name || '',
      likes: L.favorite_count || 0, retweets: L.retweet_count || 0, comments: L.reply_count || 0,
      views: parseInt(g('views.count')) || 0,
      hashtags: (g('legacy.entities.hashtags') || []).map((x) => x.text).join(', '),
      created_at: L.created_at || '',
    });
  } else if (pf === 'tiktok') {
    const a = d.author || {}, st = d.stats || d.statsV2 || {};
    Object.assign(o, {
      text: d.desc || g('contents.0.desc') || '', username: a.uniqueId || '', full_name: a.nickname || '',
      likes: parseInt(st.diggCount) || 0, comments: parseInt(st.commentCount) || 0, views: parseInt(st.playCount) || 0, shares: parseInt(st.shareCount) || 0,
      hashtags: [...new Set([...(d.challenges || []).map((c) => c.title), ...(d.textExtra || []).map((t) => t.hashtagName)].filter(Boolean))].join(', '),
      created_at: ts(d.createTime),
    });
  } else if (pf === 'instagram') {
    const ow = d.owner || d.user || {}, cap = g('caption.text') || '';
    Object.assign(o, {
      text: cap || d.accessibility_caption || '', username: ow.username || '', full_name: ow.full_name || '',
      likes: d.like_count || 0, comments: d.comment_count || 0, views: d.view_count || d.play_count || 0,
      hashtags: [...new Set((cap.match(/#[\wÀ-ɏ]+/g) || []).map((m) => m.slice(1)))].join(', '),
      created_at: ts(d.taken_at),
    });
  } else {
    Object.assign(o, {
      text: g('legacy.full_text') || g('caption.text') || d.desc || d.text || d.full_text || d.body || '',
      username: d.username || d.screen_name || '', created_at: d.created_at || d.timestamp || '',
    });
  }
  o.id = d.id || d.rest_id || d.pk || g('legacy.id_str') || o.id || '';
  return o;
}
function readPosts(name, text) {
  let bad = 0;
  const rows = text.split('\n').filter((l) => l.trim()).map((l) => { try { return flattenPost(JSON.parse(l)); } catch { bad++; return null; } }).filter(Boolean);
  if (!rows.length) throw new Error('No line in it is valid JSON.');
  const fields = [...new Set(rows.flatMap(Object.keys))];
  newSet(name, 'table', rows, fields);
  if (bad) S.sheetNote = `${plural(bad, 'line')} could not be read as JSON and ${bad === 1 ? 'was' : 'were'} skipped.`;
}

// Split text into passages of roughly a paragraph, breaking at sentence ends.
function chunk(t, max = 1200) {
  const out = []; let cur = '';
  for (const s of t.split(/(?<=[.!?。؟])\s+/)) {
    if (cur && cur.length + s.length > max) { out.push(cur); cur = ''; }
    cur += (cur ? ' ' : '') + s;
    while (cur.length > max * 1.5) { out.push(cur.slice(0, max)); cur = cur.slice(max); }
  }
  out.push(cur);
  return out.map((s) => s.trim()).filter(Boolean);
}
async function readDocs(files) {
  const rows = []; let scanned = 0, pdfjs = null;
  for (const f of files) {
    const pages = [];
    if (ext(f) === 'pdf') {
      pdfjs ??= await import(`${PDFJS}/pdf.min.mjs`);
      pdfjs.GlobalWorkerOptions.workerSrc = `${PDFJS}/pdf.worker.min.mjs`;
      const pdf = await pdfjs.getDocument({ data: await f.arrayBuffer() }).promise;
      for (let i = 1; i <= pdf.numPages; i++) {
        const t = (await (await pdf.getPage(i)).getTextContent()).items.map((x) => x.str + (x.hasEOL ? ' ' : '')).join('').replace(/\s+/g, ' ').trim();
        if (!t) scanned++;
        pages.push([i, [t]]);
      }
    } else {
      const t = (await f.text()).replace(/\r\n?/g, '\n');
      let paras = t.split(/\n\s*\n/);
      if (paras.length === 1) paras = t.split('\n'); // one text per line
      pages.push(['', paras.map((p) => p.replace(/\s+/g, ' ').trim())]);
    }
    for (const [page, paras] of pages) {
      let n = 0;
      for (const p of paras) for (const c of chunk(p)) {
        n++;
        rows.push({ source: `${f.name}${page ? ' p. ' + page : ''} #${n}`, document: f.name, page, passage: n, text: c });
      }
    }
  }
  if (!rows.length) throw new Error('No text was found in them. Scanned PDFs contain only pictures of text.');
  newSet(files.length === 1 ? files[0].name : plural(files.length, 'document'), 'docs', rows, ['source', 'document', 'page', 'passage', 'text']);
  S.docCount = files.length;
  if (scanned) S.docNote = `${plural(scanned, 'PDF page')} had no text layer, probably because they are scans, and were left out.`;
}

/* ---------- check ---------- */
function guessCols() {
  const sample = S.rows.slice(0, 300), f = S.fields;
  const vals = (c) => sample.map((r) => String(r[c] ?? '').trim()).filter(Boolean);
  let text = '', best = 0;
  for (const c of f) {
    const v = vals(c).filter((x) => !/^https?:\/\//i.test(x) && isNaN(+x));
    const score = v.reduce((a, x) => a + x.length, 0) / (sample.length || 1);
    if (score > best) { best = score; text = c; }
  }
  const link = f.find((c) => { const v = vals(c); return v.length && v.filter((x) => /^https?:\/\//i.test(x)).length / v.length > 0.8; }) || '';
  const label = S.kind === 'docs' ? 'source' : f.find((c) => c !== text && /^(title|headline|name|label|username|author|id)$/i.test(c)) || '';
  S.col = { text, label, link };
}

const SCRIPTS = ['Latin', 'Arabic', 'Cyrillic', 'Greek', 'Hebrew', 'Devanagari', 'Bengali', 'Han', 'Hangul', 'Thai', 'Ethiopic', 'Georgian', 'Armenian', 'Tamil']
  .map((s) => [s, new RegExp(`\\p{Script=${s}}`, 'gu')]);
const KANA = /[\p{Script=Hiragana}\p{Script=Katakana}]/u;
const STOP = {
  English: 'the and of to in is was were for with from that this are',
  Spanish: 'el los las del y que por con una para se fue están',
  French: 'le les des du et est une dans pour que au ont sont',
  Portuguese: 'o os do da dos em não uma com para que são foi',
  German: 'der die das und ist nicht mit von ein eine den sind',
  Italian: 'il gli della di che è per una con non nel sono',
};
const STOPSETS = Object.entries(STOP).map(([k, v]) => [k, new Set(v.split(' '))]);
// Rough language guess: the writing system, and for Latin script a vote of common words.
function langOf(t) {
  let best = '', n = 0;
  for (const [s, re] of SCRIPTS) { const c = (t.match(re) || []).length; if (c > n) { n = c; best = s; } }
  if (!best) return 'No letters';
  if (best === 'Han') return KANA.test(t) ? 'Japanese' : 'Chinese';
  if (best === 'Hangul') return 'Korean';
  if (best !== 'Latin') return best + ' script';
  const words = t.toLowerCase().match(/\p{L}+/gu) || [];
  let lang = 'Unsure (Latin script)', top = 0;
  for (const [k, set] of STOPSETS) { const c = words.filter((w) => set.has(w)).length; if (c > top) { top = c; lang = k; } }
  return lang;
}

function review() {
  if (!S.col.text) guessCols();
  const opt = (sel, val, none) => put(sel, none && h('option', { value: '' }, none), S.fields.map((c) => h('option', { value: c, selected: c === val }, c)));
  opt($('#textCol'), S.col.text);
  opt($('#labelCol'), S.col.label, 'Row number');
  opt($('#linkCol'), S.col.link, 'None');
  renderChecks();
  renderPreview();
  show('check');
  $('#scr-check').focus();
}
['textCol', 'labelCol', 'linkCol'].forEach((id) => $('#' + id).addEventListener('change', (e) => {
  S.col[id.replace('Col', '')] = e.target.value;
  renderChecks();
}));

function renderChecks() {
  const n = S.rows.length, tc = S.col.text;
  const texts = S.rows.map((r) => String(r[tc] ?? '').trim());
  const full = texts.filter(Boolean);
  const empty = n - full.length, long = full.filter((t) => t.length > LONG).length;
  const dup = full.length - new Set(full).size;
  const langs = {};
  for (const t of full.slice(0, 5000)) { const l = langOf(t); langs[l] = (langs[l] || 0) + 1; }
  const sampled = Math.min(full.length, 5000);
  const mix = Object.entries(langs).sort((a, b) => b[1] - a[1]).map(([k, c]) => `${k} ${pct(c, sampled)}`).join(', ');
  const L = [];
  const ck = (st, t) => L.push(h('li', { class: 'ck ' + st }, h('span', { class: 'ic', 'aria-hidden': 'true' }, st === 'ok' ? '✓' : st === 'warn' ? '!' : '✕'),
    h('span', {}, h('span', { class: 'sr' }, st === 'ok' ? 'Fine: ' : st === 'warn' ? 'Warning: ' : 'Problem: '), t)));
  if (S.kind === 'docs') ck('ok', `${plural(S.docCount, 'document')} split into ${plural(n, 'passage')}, which become ${plural(n, 'point')} on the map.`);
  else ck('ok', `${plural(n, 'row')} and ${plural(S.fields.length, 'column')} read. The text to map is in the column ${tc}.`);
  if (S.sheetNote) ck('warn', S.sheetNote);
  if (S.docNote) ck('warn', S.docNote);
  if (empty) ck(empty === n ? 'bad' : 'warn', `${plural(empty, 'row')} (${pct(empty, n)}) ${empty === 1 ? 'has' : 'have'} no text and will be left off the map.`);
  else if (S.kind !== 'docs') ck('ok', 'Every row has text.');
  if (full.length && full.length < 5) ck('bad', 'The map needs at least five texts.');
  if (long) ck('warn', `${plural(long, 'text')} ${long === 1 ? 'is' : 'are'} longer than about 400 words. The model only reads the start of each, so the rest does not affect where it sits.`);
  if (dup) ck('warn', `${plural(dup, 'text')} ${dup === 1 ? 'repeats' : 'repeat'} another word for word. Repeats sit on top of each other on the map.`);
  if (full.length) ck('ok', `Languages, roughly${sampled < full.length ? ' (first 5,000 texts)' : ''}: ${mix}.`);
  put($('#checks'), L);
  $('#ckTitle').textContent = `${S.name}: ${plural(full.length, 'text')} to map`;
  const note = $('#ckNote');
  note.hidden = !(full.length > 3000);
  note.textContent = `Embedding runs on this computer's processor, so ${fN(full.length)} texts will take a while; you can keep working in other tabs.`;
  $('#buildBtn').disabled = full.length < 5;
  $('#colsBox').hidden = S.kind === 'docs';
}
function renderPreview() {
  const cols = S.fields.slice(0, 12);
  put($('#preview'), h('table', {},
    h('thead', {}, h('tr', {}, h('th', { class: 'num' }, '#'), cols.map((c) => h('th', {}, c)))),
    h('tbody', {}, S.rows.slice(0, 100).map((r, i) => h('tr', {}, h('td', { class: 'num' }, String(i + 1)),
      cols.map((c) => h('td', {}, h('div', { class: 'clamp' }, String(r[c] ?? '')))))))));
}

/* ---------- build ---------- */
function stopWorker() { W?.terminate(); W = null; wh = {}; }
function worker() {
  if (!W) {
    W = new Worker('./worker.js', { type: 'module' });
    W.onmessage = ({ data }) => wh[data.type]?.(data);
    W.onerror = (e) => wh.error?.({ message: e.message || 'The model worker failed to start.' });
  }
  return W;
}
const mb = (b) => Math.round(b / 1e6);
function prog(p, t) {
  $('#progText').textContent = t;
  $('#progFill').style.width = p + '%';
  $('.prog').setAttribute('aria-valuenow', Math.round(p));
}

$('#buildBtn').addEventListener('click', () => {
  const { text, label, link } = S.col;
  S.items = S.rows.map((r, i) => ({ text: String(r[text] ?? '').trim(), label: label ? String(r[label] ?? '') : `Row ${i + 1}`, link: link ? String(r[link] ?? '') : '' })).filter((x) => x.text);
  const k = Math.max(2, Math.min(12, parseInt($('#k').value) || 5));
  const batch = Math.max(1, Math.min(64, parseInt($('#batch').value) || 16));
  const N = S.items.length, t0 = performance.now();
  S.vecs = []; cancelled = false;
  $('#buildBtn').disabled = true; $('#prog').hidden = false;
  prog(1, 'Starting the model…');
  wh = {
    download: (d) => prog((40 * d.loaded) / d.total, `Downloading the model: ${mb(d.loaded)} of ${mb(d.total)} MB. This happens once.`),
    batch: (d) => { S.vecs.push(...d.vecs); prog(40 + (45 * d.done) / N, `Embedding ${fN(d.done)} of ${fN(N)} texts…`); },
    done: async () => {
      S.secs = (performance.now() - t0) / 1000;
      try { await layout(k); } catch (err) { return wh.error(err); }
      if (cancelled) return;
      resetBuild(); openMap();
    },
    error: (d) => { resetBuild(); stopWorker(); prog(0, `The map could not be built. ${d.message}`); $('#prog').hidden = false; $('#cancelBtn').hidden = true; },
  };
  worker().postMessage({ type: 'embed', texts: S.items.map((x) => x.text), batch });
});
$('#cancelBtn').addEventListener('click', () => { cancelled = true; stopWorker(); resetBuild(); });
function resetBuild() { $('#buildBtn').disabled = false; $('#prog').hidden = true; $('#cancelBtn').hidden = false; }

// k-means++ on the unit vectors, seeded. Returns cluster per point, renumbered so 0 is the largest.
function kMeans(X, k, R) {
  const n = X.length, d = X[0].length;
  const dist = (a, b) => { let s = 0; for (let j = 0; j < d; j++) { const t = a[j] - b[j]; s += t * t; } return s; };
  const C = [X[Math.floor(R() * n)].slice()];
  while (C.length < k) {
    const D = X.map((x) => Math.min(...C.map((c) => dist(x, c))));
    let r = R() * D.reduce((a, b) => a + b, 0), i = 0;
    while (i < n - 1 && (r -= D[i]) > 0) i++;
    C.push(X[i].slice());
  }
  const A = new Array(n).fill(-1);
  for (let it = 0; it < 60; it++) {
    let moved = 0;
    for (let i = 0; i < n; i++) {
      let b = 0, bd = Infinity;
      for (let j = 0; j < k; j++) { const t = dist(X[i], C[j]); if (t < bd) { bd = t; b = j; } }
      if (A[i] !== b) { A[i] = b; moved++; }
    }
    for (let j = 0; j < k; j++) {
      const m = X.filter((_, i) => A[i] === j);
      if (m.length) C[j] = C[j].map((_, p) => m.reduce((a, x) => a + x[p], 0) / m.length);
    }
    if (!moved) break;
  }
  const order = [...Array(k).keys()].map((j) => [j, A.filter((a) => a === j).length]).sort((a, b) => b[1] - a[1]).map((x) => x[0]);
  const re = new Map(order.map((j, r) => [j, r]));
  return { A: A.map((a) => re.get(a)), C: order.map((j) => C[j]) };
}

async function layout(k) {
  const R = rng(SEED), n = S.vecs.length;
  prog(86, 'Grouping the texts into clusters…');
  await new Promise((r) => setTimeout(r, 30));
  const { A, C } = kMeans(S.vecs, Math.min(k, n), R);
  S.cl = A;
  const dot = (a, b) => a.reduce((s, x, i) => s + x * b[i], 0);
  S.ex = C.map((c, j) => { let b = -1, bs = -2; A.forEach((a, i) => { if (a === j) { const s = dot(S.vecs[i], c); if (s > bs) { bs = s; b = i; } } }); return b; });
  const u = new UMAP.UMAP({ nComponents: 2, nNeighbors: Math.min(15, n - 1), minDist: 0.1, random: R });
  const epochs = u.initializeFit(S.vecs);
  for (let e = 0; e < epochs; e++) {
    if (cancelled) return;
    u.step();
    if (e % 20 === 0) { prog(88 + (12 * e) / epochs, 'Laying out the map…'); await new Promise((r) => setTimeout(r)); }
  }
  S.xy = u.getEmbedding();
  initWork();
}
function initWork() {
  S.tags ??= new Map(); S.sel = new Set(); S.hits = null; S.qvec = null;
  S.colorBy = 'cluster'; S.hideCl = new Set(); S.tagOn = new Set(); S.v = 0;
}

/* ---------- map ---------- */
const EXTRA = ['#4b5d16', '#00838f', '#9e5a00', '#5c6bc0'];
let PAL = [], INK = [0, 0, 0], ACC = [200, 16, 46], OTHER = [152, 162, 169];
const rgb = (hex) => { const m = hex.trim().replace('#', ''); return [0, 2, 4].map((i) => parseInt(m.slice(i, i + 2), 16)); };
function readColors() {
  const cs = getComputedStyle(document.documentElement), v = (n) => cs.getPropertyValue(n);
  PAL = [...[1, 2, 3, 4, 5, 6, 7, 8].map((i) => v('--s' + i)), ...EXTRA].map(rgb);
  INK = rgb(v('--ink')); ACC = rgb(v('--accent')); OTHER = rgb(v('--other'));
}
const clColor = (c) => PAL[c % PAL.length];
const tagNames = () => [...S.tags.keys()];
const tagColor = (t) => PAL[tagNames().indexOf(t) % PAL.length];
const visible = (i) => !S.hideCl.has(S.cl[i]) && (!S.tagOn.size || [...S.tagOn].some((t) => S.tags.get(t)?.has(i)));
const firstTag = (i) => tagNames().find((t) => S.tags.get(t).has(i));

function layer() {
  const hit = S.hits ? new Set(S.hits.map((x) => x.i)) : null;
  const data = S.xy.map((_, i) => i).filter(visible);
  return new ScatterplotLayer({
    id: 'pts', data, pickable: true, stroked: true, radiusUnits: 'pixels', lineWidthUnits: 'pixels',
    getPosition: (i) => S.xy[i],
    getRadius: (i) => (i === focusI ? 9 : hit?.has(i) ? 6 : 4),
    getFillColor: (i) => {
      const t = S.colorBy === 'tag' ? firstTag(i) : null;
      const c = S.colorBy === 'tag' ? (t ? tagColor(t) : OTHER) : clColor(S.cl[i]);
      return [...c, hit && !hit.has(i) ? 45 : 235];
    },
    getLineColor: (i) => (S.sel.has(i) ? [...ACC, 255] : i === focusI || hit?.has(i) ? [...INK, 255] : [0, 0, 0, 0]),
    getLineWidth: (i) => (S.sel.has(i) || i === focusI ? 2 : hit?.has(i) ? 1 : 0),
    updateTriggers: { getRadius: S.v, getFillColor: S.v, getLineColor: S.v, getLineWidth: S.v },
  });
}
function redraw() { S.v++; deckgl?.setProps({ layers: [layer()] }); renderSide(); }

function openMap() {
  show('work');
  $('#scr-work').focus();
  readColors();
  renderHeadline();
  requestAnimationFrame(() => {
    const box = $('#deck'), xs = S.xy.map((p) => p[0]), ys = S.xy.map((p) => p[1]);
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const zoom = Math.log2(Math.min(box.clientWidth / ((x1 - x0) * 1.15 || 1), box.clientHeight / ((y1 - y0) * 1.15 || 1)));
    fitView = view = { target: [(x0 + x1) / 2, (y0 + y1) / 2, 0], zoom };
    deckgl?.finalize();
    deckgl = new Deck({
      parent: box, views: new OrthographicView({ flipY: false }), initialViewState: fitView, controller: true, layers: [layer()],
      onViewStateChange: ({ viewState }) => { view = viewState; },
      getCursor: ({ isHovering, isDragging }) => (isDragging ? 'grabbing' : isHovering ? 'pointer' : 'grab'),
      getTooltip: ({ object }) => object != null && { text: `${S.items[object].label}\n${clip(S.items[object].text, 140)}`, style: { maxWidth: '320px', whiteSpace: 'pre-wrap', fontSize: '13px', fontFamily: 'var(--sans)', background: 'var(--ink)', color: 'var(--bg)', borderRadius: '6px', padding: '6px 8px' } },
      onClick: (info, ev) => {
        if (info.object == null) return;
        const i = info.object, src = ev?.srcEvent || {};
        if (src.shiftKey || src.metaKey || src.ctrlKey) { S.sel.has(i) ? S.sel.delete(i) : S.sel.add(i); redraw(); }
        else openDetail(i);
      },
    });
    const cv = box.querySelector('canvas');
    if (cv) { cv.tabIndex = 0; cv.setAttribute('aria-label', `Scatter map of ${fN(S.items.length)} texts. Arrow keys pan and plus and minus zoom; use the search results and cluster list to reach single texts.`); }
    renderSide();
  });
}
function flyTo(i) {
  focusI = i;
  deckgl?.setProps({ initialViewState: { target: [...S.xy[i], 0], zoom: Math.max(view.zoom, fitView.zoom + 2), transitionDuration: 400 } });
  redraw();
}

function renderHeadline() {
  const n = S.items.length, k = S.ex.length, big = S.cl.filter((c) => c === 0).length;
  put($('#headline'), h('b', {}, fN(n)), ` texts form `, h('b', {}, String(k)), ` clusters. The largest, cluster 1, holds ${plural(big, 'text')} (${pct(big, n)}), and the smallest holds ${fN(S.cl.filter((c) => c === k - 1).length)}.`);
}

function renderSide() {
  const k = S.ex.length;
  $('#clCnt').textContent = S.hideCl.size ? `${k - S.hideCl.size} of ${k} shown` : `${k}`;
  put($('#clList'), S.ex.map((ex, c) => {
    const n = S.cl.filter((x) => x === c).length;
    return h('label', { class: S.hideCl.has(c) ? 'off' : '' },
      h('input', { type: 'checkbox', checked: !S.hideCl.has(c), onchange: (e) => { e.target.checked ? S.hideCl.delete(c) : S.hideCl.add(c); redraw(); } }),
      h('span', { class: 'dot', style: `background:rgb(${clColor(c)})` }),
      h('span', { class: 't' }, `Cluster ${c + 1}`), h('span', { class: 'n' }, fN(n)),
      h('button', { type: 'button', class: 'ex lnk', dir: 'auto', title: S.items[ex].text, onclick: (e) => { e.preventDefault(); openDetail(ex); } }, clip(S.items[ex].text, 90)));
  }));
  $('#selCnt').textContent = `${fN(S.sel.size)} selected`;
  put($('#tagNames'), tagNames().map((t) => h('option', { value: t })));
  put($('#tagList'), S.tags.size ? tagNames().map((t) => h('label', {},
    h('input', { type: 'checkbox', checked: S.tagOn.has(t), 'aria-label': `Show only texts tagged ${t}`, onchange: (e) => { e.target.checked ? S.tagOn.add(t) : S.tagOn.delete(t); redraw(); } }),
    h('span', { class: 'dot', style: `background:rgb(${tagColor(t)})` }), h('span', { class: 't' }, t), h('span', { class: 'n' }, fN(S.tags.get(t).size))))
    : h('p', { class: 'hint' }, 'No tags yet. Ticking a tag here shows only the texts that carry it.'));
  for (const b of document.querySelectorAll('[data-color]')) { const on = b.dataset.color === S.colorBy; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); }
}
document.querySelectorAll('[data-color]').forEach((b) => b.addEventListener('click', () => { S.colorBy = b.dataset.color; redraw(); }));

/* ---------- search ---------- */
$('#qForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const text = $('#q').value.trim();
  if (!text) return;
  status(W ? 'Searching…' : 'Loading the model to search. The first time, this downloads about 135 MB.');
  wh.download = (d) => status(`Downloading the model: ${mb(d.loaded)} of ${mb(d.total)} MB.`);
  wh.qvec = (d) => { status(''); S.qvec = d.vec; S.qtext = text; runSearch(); };
  wh.error = (d) => status('Search failed. ' + d.message);
  worker().postMessage({ type: 'query', text });
});
$('#th').addEventListener('input', () => { $('#thVal').textContent = $('#th').value; if (S.qvec) runSearch(); });
function runSearch() {
  const q = S.qvec;
  S.hits = S.vecs.map((v, i) => ({ i, s: v.reduce((a, x, j) => a + x * q[j], 0) })).sort((a, b) => b.s - a.s).slice(0, +$('#th').value);
  focusI = -1;
  $('#resSum').textContent = `The ${plural(S.hits.length, 'text')} closest to “${clip(S.qtext, 40)}”, scoring from ${S.hits[0].s.toFixed(2)} down to ${S.hits.at(-1).s.toFixed(2)}.`;
  put($('#results'), S.hits.map(({ i, s }) => h('li', {}, h('button', { type: 'button', class: 'hit', 'data-i': i, onclick: () => { flyTo(i); openDetail(i); } },
    h('span', { class: 'hit-t', dir: 'auto' }, clip(S.items[i].text, 110)),
    h('span', { class: 'hit-m' }, `${S.items[i].label} · cluster ${S.cl[i] + 1} · ${s.toFixed(3)}`)))));
  $('#resTools').hidden = false;
  redraw();
}
// Arrow keys move between results.
$('#results').addEventListener('keydown', (e) => {
  if (!['ArrowDown', 'ArrowUp'].includes(e.key)) return;
  const bs = [...$('#results').querySelectorAll('button')], i = bs.indexOf(document.activeElement);
  if (i < 0) return;
  e.preventDefault();
  bs[Math.max(0, Math.min(bs.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))].focus();
});
$('#clearQ').addEventListener('click', () => { S.hits = S.qvec = null; focusI = -1; $('#q').value = ''; put($('#results')); $('#resSum').textContent = ''; $('#resTools').hidden = true; redraw(); });
$('#selRes').addEventListener('click', () => { S.hits?.forEach((x) => S.sel.add(x.i)); $('#tagSec').open = true; redraw(); $('#tagInput').focus(); });

/* ---------- tags ---------- */
$('#tagForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const t = $('#tagInput').value.trim();
  if (!t) return status('Type a tag name first.');
  if (!S.sel.size) return status('Select some texts first.');
  if (!S.tags.has(t)) S.tags.set(t, new Set());
  S.sel.forEach((i) => S.tags.get(t).add(i));
  status(`Tagged ${plural(S.sel.size, 'text')} as ${t}.`);
  redraw();
});
$('#untagBtn').addEventListener('click', () => {
  const t = $('#tagInput').value.trim();
  if (!S.tags.has(t)) return status(t ? `There is no tag called ${t}.` : 'Type the tag to remove.');
  S.sel.forEach((i) => S.tags.get(t).delete(i));
  if (!S.tags.get(t).size) { S.tags.delete(t); S.tagOn.delete(t); }
  status(`Removed ${t} from the selected texts.`);
  redraw();
});
$('#clearSel').addEventListener('click', () => { S.sel.clear(); redraw(); });

/* ---------- detail ---------- */
let detailI = -1;
function openDetail(i) {
  detailI = i;
  const it = S.items[i], tags = tagNames().filter((t) => S.tags.get(t).has(i));
  $('#dTitle').textContent = it.label;
  $('#dMeta').textContent = `Cluster ${S.cl[i] + 1}${tags.length ? ' · tagged ' + tags.join(', ') : ''}`;
  $('#dText').textContent = it.text;
  const safe = /^https?:\/\//i.test(it.link);
  put($('#dLink'), safe ? h('a', { href: it.link, target: '_blank', rel: 'noopener noreferrer' }, 'Open the original') : null);
  $('#dSelect').textContent = S.sel.has(i) ? 'Remove from the selection' : 'Select for tagging';
  $('#detail').showModal();
}
$('#dSelect').addEventListener('click', () => { S.sel.has(detailI) ? S.sel.delete(detailI) : S.sel.add(detailI); $('#detail').close(); redraw(); });
$('#dSimilar').addEventListener('click', () => { S.qvec = S.vecs[detailI]; S.qtext = clip(S.items[detailI].text, 40); $('#q').value = ''; $('#detail').close(); runSearch(); });
$('#detail').addEventListener('click', (e) => { if (e.target === $('#detail')) $('#detail').close(); });

/* ---------- save and open ---------- */
$('#saveBtn').addEventListener('click', () => {
  const out = {
    tool: 'embedscape', version: 3, model: MODEL, seed: SEED, name: S.name, kind: S.kind, col: S.col,
    items: S.items, vecs: S.vecs.map((v) => v.map((x) => +x.toFixed(5))), xy: S.xy, cl: S.cl, ex: S.ex,
    tags: Object.fromEntries([...S.tags].map(([t, s]) => [t, [...s]])),
  };
  const a = h('a', { href: URL.createObjectURL(new Blob([JSON.stringify(out)], { type: 'application/json' })), download: S.name.replace(/\.[^.]+$/, '') + '-map.json' });
  a.click(); URL.revokeObjectURL(a.href);
  status('Saved the map with ' + plural(S.items.length, 'text') + '.');
});
async function loadSession(file) {
  const d = JSON.parse(await file.text());
  if (d.tool !== 'embedscape' || !Array.isArray(d.items)) throw new Error('It is not a map saved from this tool. Older EmbedScape sessions used an image model and cannot be reopened; load the original spreadsheet again.');
  if (d.model !== MODEL) throw new Error(`It was made with a different model (${d.model}), so searching it would give wrong results.`);
  if (![d.vecs, d.xy, d.cl].every((a) => a?.length === d.items.length)) throw new Error('Parts of the file are missing or do not match.');
  S = { name: d.name, kind: d.kind, col: { text: 'text', label: 'label', link: 'link' }, items: d.items, vecs: d.vecs, xy: d.xy, cl: d.cl, ex: d.ex, rows: d.items, fields: ['label', 'text', 'link'] };
  S.tags = new Map(Object.entries(d.tags || {}).map(([t, ids]) => [t, new Set(ids)]));
  initWork();
  impMsg('');
  openMap();
}

show('in');
