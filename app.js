// Supabase loads on demand so the app still opens offline.
let createClient = null;
const SB_CDN = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/dist/umd/supabase.min.js';
// Copy your real keys from your old app.js into these two lines.
const SUPABASE_CONFIG = { url: "PASTE_YOUR_SUPABASE_URL_HERE", anonKey: "PASTE_YOUR_SUPABASE_ANON_KEY_HERE" };

const $ = id => document.getElementById(id);
const SCHEMA = 2, MAX_UNDO = 100, DELAY = 3000, DAILY = 150, BASE_BRANDS = ['W-H', 'K-V', 'H-A', 'P-P', 'PAX', 'G-R'];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const norm = s => String(s || '').trim().toUpperCase().replace(/\s+/g, ' ');
const hash = s => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0).toString(36); };
const iso = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const dd = i => String(i).split('-').reverse().join('-');
const fq = q => Number.isInteger(+q) ? String(+q) : String(parseFloat((+q).toFixed(4)));
const m2 = n => (+n || 0).toFixed(2);
const hm = () => { const d = new Date(); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
const cleanWs = r => String(r || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '') || 'vysakh-main';
const validIso = v => /^\d{4}-\d{2}-\d{2}$/.test(String(v)) && !isNaN(new Date(v + 'T00:00:00Z'));
const ymd = d => d.split('-').map(Number);
const addDays = (d, n) => { const [y, m, x] = ymd(d); return iso(new Date(y, m - 1, x + n)); };
const weekStart = d => { const [y, m, x] = ymd(d); return addDays(d, -((new Date(y, m - 1, x).getDay() + 1) % 7)); }; // week = Saturday..Friday
const defMeta = () => ({ storeList: [...DEFAULT_STORES], activeStore: DEFAULT_STORES[0], storeNames: {}, globalCommission: 10, reportSentUpTo: '', amountReceived: 0, brands: [...BASE_BRANDS], updatedAt: 0 });

let ws = 'vysakh-main', tab = 'entries', date = iso(), brand = 'ALL', sort = 'FREQ';
let cat = {}, ent = {}, meta = defMeta();
let undoS = [], redoS = [], queue = new Set(), deviceId = '', colCache = {};
let sb = null, ready = false, pollTimer = null;

// ---------- Rules ----------
const fp = (d, full, place) => `ent_${String(d).replace(/-/g, '')}_${hash(`${d}|${norm(full)}|${norm(place || meta.activeStore)}`)}`; // one product + store + day = one row
const cmp = (a, b) => {
  if (!b) return 1;
  const t = (+a.updatedAt || 0) - (+b.updatedAt || 0); if (t) return t;
  const v = String(a.updatedBy || '').localeCompare(String(b.updatedBy || '')); if (v) return v;
  return hash(JSON.stringify(a)).localeCompare(hash(JSON.stringify(b)));
};
const pctOf = e => (e.pct == null || e.pct === '' ? (+meta.globalCommission || 0) : +e.pct);
const curPrice = (m, d = iso()) => {
  const p = +m.promoPrice;
  if (!(p > 0) || m.promoOn === false) return +m.price;
  if (m.promoFrom && d < m.promoFrom) return +m.price;
  if (m.promoUntil && d > m.promoUntil) return +m.price;
  return p;
};
const onPromo = (m, d = iso()) => curPrice(m, d) < +m.price;
const promoLabel = m => `PROMO ${Math.round((1 - m.promoPrice / m.price) * 100)}% OFF (${dd(m.promoFrom || PROMO_FROM)} to ${dd(m.promoUntil || PROMO_UNTIL)})`;
const priceHtml = c => { const cp = curPrice(c); return cp !== +c.price ? `<s>${m2(c.price)}</s> ${m2(cp)}` : m2(c.price); };
const seed = () => DEFAULT_CATALOG.forEach(i => {
  const same = Object.values(cat).some(c => c && norm(c.brand) === norm(i.brand) && norm(c.fullName) === norm(i.fullName));
  if (!cat[i.id] && !same) cat[i.id] = { ...i, barcodes: [], updatedAt: 0, deleted: false };
});
const fullOf = m => {
  if (m.fullName) return norm(m.fullName);
  const p = BRAND_PREFIX[m.brand] || ''; const n = norm(m.name);
  return p && !n.startsWith(p.trim()) ? (p + n).trim() : n;
};
const activeEnt = () => Object.values(ent).filter(e => e && !e.deleted && +e.qty > 0);
const entOn = d => activeEnt().filter(e => e.date === d).sort((a, b) => (a.ord || 0) - (b.ord || 0) || a.fullName.localeCompare(b.fullName));
const dates = () => [...new Set(activeEnt().map(e => e.date))].sort();
const ensureBrands = () => { if (!Array.isArray(meta.brands)) meta.brands = [...new Set([...BASE_BRANDS, ...Object.values(cat).filter(c => !c.deleted).map(c => norm(c.brand)).filter(Boolean)])]; };

// ---------- Daily target: 150 incentive per day, shortfall carries forward, Friday closes the week ----------
const dayInc = d => entOn(d).reduce((s, e) => s + e.qty * e.price * pctOf(e) / 100, 0);
function weekInfo(d) {
  const s = weekStart(d); let carry = 0, res = null, sum = 0;
  for (let i = 0; i < 7; i++) {
    const x = addDays(s, i), inc = dayInc(x), tg = (i < 6 ? DAILY : 0) + carry; sum += inc;
    if (x === d) res = { tg, inc, carry, close: i === 6 };
    carry = Math.max(0, tg - inc);
  }
  return { ...res, week: sum, wk: DAILY * 6, pend: Math.max(0, DAILY * 6 - sum) };
}
function renderTarget() {
  const w = weekInfo(date), pct = +meta.globalCommission || 0, left = Math.max(0, w.tg - w.inc), pc = w.tg > 0 ? Math.min(100, w.inc / w.tg * 100) : 100;
  $('tgt').innerHTML = `<div class="row between"><b>${w.close ? 'Friday close' : 'Daily target'}</b><b>${m2(w.inc)} / ${m2(w.tg)}</b></div><div class="meter"><i style="width:${pc}%"></i></div>
  <div class="row between sub"><span>${left > 0 ? `Left ${m2(left)}${pct ? ` (about ${m2(left * 100 / pct)} sales)` : ''}` : '✓ Target reached'}${w.carry > 0 ? `, carried ${m2(w.carry)}` : ''}</span><span>Week ${m2(w.week)} / ${w.wk}, pending ${m2(w.pend)}</span></div>`;
}

// ---------- Storage ----------
const KEY = () => `vysakh_tracker_state_v${SCHEMA}_${ws}`;
let dbp = null, saveT = null;
const idb = () => dbp || (dbp = new Promise(r => {
  try { const q = indexedDB.open('vysakh-master-sales', 1); q.onupgradeneeded = () => q.result.createObjectStore('workspace-state'); q.onsuccess = () => r(q.result); q.onerror = q.onblocked = () => r(null); } catch (e) { r(null); }
}));
async function idbGet(k) { const d = await idb(); if (!d) return null; return new Promise(r => { try { const q = d.transaction('workspace-state').objectStore('workspace-state').get(k); q.onsuccess = () => r(q.result || null); q.onerror = () => r(null); } catch (e) { r(null); } }); }
async function idbSet(k, v) { const d = await idb(); if (!d) return false; return new Promise(r => { try { const t = d.transaction('workspace-state', 'readwrite'); t.objectStore('workspace-state').put(v, k); t.oncomplete = () => r(true); t.onerror = t.onabort = () => r(false); } catch (e) { r(false); } }); }
async function saveNow() {
  const p = { schemaVersion: SCHEMA, savedAt: Date.now(), cat, ent, meta, queue: [...queue] };
  if (await idbSet(KEY(), p)) return;
  try { localStorage.setItem(KEY(), JSON.stringify(p)); } catch (e) { toast('Storage full, export a backup'); }
}
const persist = () => { clearTimeout(saveT); saveT = setTimeout(saveNow, 250); };
async function loadLocal() {
  let raw = await idbGet(KEY());
  if (!raw) { try { raw = JSON.parse(localStorage.getItem(KEY())); } catch (e) { raw = null; } }
  if (!raw || typeof raw !== 'object') return;
  cat = {}; ent = {};
  Object.values(raw.cat || {}).forEach(c => { if (c && c.id && c.name) cat[c.id] = c; });
  Object.values(raw.ent || {}).forEach(e => { if (e && e.id && validIso(e.date) && e.fullName && +e.qty >= 0 && +e.price >= 0) ent[e.id] = e; });
  if (raw.meta) meta = { ...meta, ...raw.meta };
  Object.values(ent).forEach(e => { if (e.pct == null) e.pct = +meta.globalCommission || 0; });
  queue = new Set(raw.queue || []);
}

// ---------- Cloud sync (Supabase) ----------
function setCloud(mode, label) { const b = $('cloudBtn'); b.textContent = mode === 'synced' ? '☁️' : mode === 'sync' ? '🔄' : '⚠️'; b.title = label; $('syncInfo').textContent = label; }
const why = e => String((e && (e.message || e.error_description || e.code)) || 'unknown').slice(0, 60);
const rowId = (kind, id) => `${ws}__${kind}__${String(id).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120)}`;
async function loadSupabase() {
  if (createClient) return createClient;
  await new Promise((res, rej) => {
    const s = document.createElement('script'); s.src = SB_CDN; s.async = true;
    s.onload = () => { createClient = window.supabase ? window.supabase.createClient : null; res(); };
    s.onerror = () => rej(new Error('CDN load failed')); document.head.appendChild(s);
  });
  if (!createClient) throw new Error('Supabase SDK missing');
  return createClient;
}
async function initCloud() {
  const url = (SUPABASE_CONFIG.url || '').trim(), key = (SUPABASE_CONFIG.anonKey || '').trim();
  if (!url || url.includes('PASTE') || !key || key.includes('PASTE')) return setCloud('off', 'Offline: add Supabase keys');
  try {
    setCloud('sync', 'Connecting...');
    const cc = await loadSupabase();
    sb = cc(url, key, { auth: { persistSession: false }, realtime: { params: { eventsPerSecond: 5 } } });
    ready = true; setCloud('synced', 'Cloud ready');
    await pullAll(); flush(); startRealtime();
  } catch (e) { console.error('Cloud init failed', e); ready = false; setCloud('off', 'Offline: ' + why(e)); }
}
async function pullAll() {
  if (!ready || !sb) return;
  try {
    const q = k => sb.from('app_state').select('*').eq('workspace', ws).eq('kind', k);
    const [eRes, cRes, mRes] = await Promise.all([q('entry'), q('catalog'), q('meta').eq('id', rowId('meta', 'main'))]);
    (eRes.data || []).forEach(r => { const x = r.payload; if (!x || !x.id) return; if (x.pct == null) x.pct = +meta.globalCommission || 0; if (validIso(x.date) && (!ent[x.id] || cmp(x, ent[x.id]) > 0)) ent[x.id] = x; });
    (cRes.data || []).forEach(r => { const x = r.payload; if (!x || !x.id) return; if (!cat[x.id] || cmp(x, cat[x.id]) > 0) cat[x.id] = x; });
    if (mRes.data && mRes.data[0]) { const x = mRes.data[0].payload; if (x && cmp(x, meta) > 0) meta = { ...meta, ...x }; }
    seed(); ensureBrands(); renderAll(); renderStores();
    setCloud('synced', 'Synced ' + new Date().toLocaleTimeString());
  } catch (e) { console.error('Pull failed', e); setCloud('off', 'Offline: ' + why(e)); }
}
function startRealtime() { if (!sb || !ready) return; if (pollTimer) clearInterval(pollTimer); pollTimer = setInterval(() => { if (navigator.onLine) pullAll(); }, 4000); }
function stopRealtime() { if (pollTimer) { clearInterval(pollTimer); pollTimer = null; } }
const mark = (k, id = '') => { queue.add(k + ':' + id); persist(); flush(); };
let flushing = false;
async function flush() {
  if (!ready || !sb || flushing || !navigator.onLine || !queue.size) return;
  flushing = true; setCloud('sync', 'Syncing...');
  const up = (kind, id, obj) => sb.from('app_state').upsert({ id: rowId(kind, id), workspace: ws, kind, payload: { ...obj, updatedBy: deviceId }, updated_at: new Date().toISOString() }, { onConflict: 'id' });
  try {
    for (const key of [...queue]) {
      const [k, ...r] = key.split(':'), id = r.join(':');
      if (k === 'e' && ent[id]) await up('entry', id, ent[id]);
      else if (k === 'c' && cat[id]) await up('catalog', id, cat[id]);
      else if (k === 'm') await up('meta', 'main', meta);
      queue.delete(key);
    }
    setCloud('synced', 'Synced ' + new Date().toLocaleTimeString());
  } catch (e) { console.error('Flush failed', e); setCloud('off', 'Offline: ' + why(e)); }
  flushing = false; persist();
}

// ---------- Undo / redo ----------
const snapStr = () => JSON.stringify({ ent, cat, meta });
function snap() { undoS.push(snapStr()); if (undoS.length > MAX_UNDO) undoS.shift(); redoS = []; updUR(); }
function updUR() { $('undoBtn').disabled = !undoS.length; $('redoBtn').disabled = !redoS.length; }
function restore(s) {
  const p = JSON.parse(s), prev = ent, prevC = cat, now = Date.now();
  ent = p.ent; cat = p.cat; meta = { ...p.meta, updatedAt: now };
  Object.keys(prev).forEach(k => { if (!ent[k]) ent[k] = { ...prev[k], deleted: true, qty: 0 }; });
  Object.keys(ent).forEach(k => { if (JSON.stringify(prev[k]) !== JSON.stringify(ent[k])) { ent[k].updatedAt = now; mark('e', k); } });
  Object.keys(cat).forEach(k => { if (JSON.stringify(prevC[k]) !== JSON.stringify(cat[k])) { cat[k].updatedAt = now; mark('c', k); } });
  mark('m'); renderStores(); renderAll();
}
function doUndo() { if (!undoS.length) return; redoS.push(snapStr()); restore(undoS.pop()); updUR(); toast('Undone'); }
function doRedo() { if (!redoS.length) return; undoS.push(snapStr()); restore(redoS.pop()); updUR(); toast('Redone'); }

// ---------- Tap buffer (3 s to adjust before the entry is added) ----------
let buf = null, bufTimer = null;
function startCountdown() {
  const bar = $('rcBar'); clearTimeout(bufTimer);
  bar.style.transition = 'none'; bar.style.transform = 'scaleX(1)'; void bar.offsetWidth;
  bar.style.transition = `transform ${DELAY}ms linear`; bar.style.transform = 'scaleX(0)';
  bufTimer = setTimeout(commitBuf, DELAY);
}
function paintBanner() {
  if (!buf) { $('banner').hidden = true; return; }
  $('banner').hidden = false;
  $('rcTitle').textContent = fullOf(buf.med);
  $('rcMeta').textContent = `+${fq(buf.qty)} = ${m2(buf.qty * curPrice(buf.med, buf.date))}`;
}
function tapMed(med, tile) {
  if (tile) { tile.classList.add('tapped'); setTimeout(() => tile.classList.remove('tapped'), 300); }
  if (buf && buf.med.id !== med.id) commitBuf();
  if (buf) buf.qty++; else buf = { med, qty: 1, date, place: meta.activeStore };
  paintBanner(); startCountdown();
}
function discardBuf() { clearTimeout(bufTimer); buf = null; paintBanner(); }
function commitBuf() {
  clearTimeout(bufTimer); if (!buf) return;
  const { med, qty, date: d, place } = buf; buf = null; paintBanner();
  if (qty > 0) addQty(med, qty, d, place);
}
function addQty(med, n, d, place) {
  snap();
  const now = Date.now(), full = fullOf(med), price = curPrice(med, d), id = fp(d, full, place), e = ent[id];
  if (e && !e.deleted) Object.assign(e, { qty: +(+e.qty + n).toFixed(4), time: hm(), updatedAt: now });
  else ent[id] = { id, date: d, time: hm(), ord: now, brand: med.brand, name: med.name, fullName: full, qty: n, price, place, pct: +meta.globalCommission || 0, orig: price !== +med.price ? +med.price : 0, promo: onPromo(med, d) ? promoLabel(med) : '', productId: med.id, updatedAt: now, deleted: false };
  med.clicks = (+med.clicks || 0) + n; med.updatedAt = now;
  if (!meta.storeNames[d]) { meta.storeNames[d] = place; meta.updatedAt = now; mark('m'); }
  mark('e', id); mark('c', med.id); renderAll();
  return id;
}
function updEntry(oldId, u) {
  const o = ent[oldId]; if (!o || o.deleted) return;
  snap();
  const now = Date.now(), full = o.fullName;
  const price = u.price !== undefined && isFinite(u.price) ? Math.max(0, +u.price) : o.price;
  const place = u.place !== undefined ? (String(u.place).trim() || meta.activeStore) : o.place;
  const qty = u.qty !== undefined && isFinite(u.qty) ? Math.max(0, +u.qty) : o.qty;
  if (qty <= 0) { ent[oldId] = { ...o, qty: 0, deleted: true, updatedAt: now }; mark('e', oldId); return renderAll(); }
  const nid = fp(o.date, full, place);
  if (nid === oldId) { ent[oldId] = { ...o, qty, price, place, updatedAt: now, deleted: false }; mark('e', oldId); }
  else {
    const t = ent[nid];
    if (t && !t.deleted) { t.qty = +(+t.qty + qty).toFixed(4); t.updatedAt = now; }
    else ent[nid] = { ...o, id: nid, qty, price, place, updatedAt: now, deleted: false };
    ent[oldId] = { ...o, qty: 0, deleted: true, updatedAt: now };
    mark('e', nid); mark('e', oldId);
  }
  renderAll();
}

// ---------- Tile colour (taken from the product photo) ----------
function avgCol(im) {
  try {
    const cv = document.createElement('canvas'); cv.width = cv.height = 8;
    const x = cv.getContext('2d'); x.drawImage(im, 0, 0, 8, 8);
    const d = x.getImageData(0, 0, 8, 8).data; let r = 0, g = 0, b = 0, n = 0;
    for (let i = 0; i < d.length; i += 4) { if (d[i] + d[i + 1] + d[i + 2] > 720) continue; r += d[i]; g += d[i + 1]; b += d[i + 2]; n++; }
    return n ? `rgb(${r / n | 0},${g / n | 0},${b / n | 0})` : '#94a3b8';
  } catch (e) { return '#94a3b8'; }
}
const brandCol = b => `hsl(${parseInt(hash(String(b)), 36) % 360} 55% 48%)`;
const colorOf = c => colCache[c.id] || brandCol(c.brand);
function freqs() {
  const sold = {}; activeEnt().forEach(e => { const k = norm(e.fullName || e.name); sold[k] = (sold[k] || 0) + +e.qty; });
  const scores = {};
  Object.values(cat).filter(c => !c.deleted).forEach(c => { const fk = norm(c.fullName), sk = norm(c.name); scores[c.id] = (sold[fk] || 0) + (fk !== sk ? (sold[sk] || 0) : 0) + (+c.clicks || 0); });
  return scores;
}

// ---------- Rendering ----------
function renderAll() { renderGrid(); renderToday(); renderTarget(); if (tab === 'history') renderHistory(); persist(); }
let chipKey = '';
function renderChips() {
  ensureBrands();
  const list = ['ALL', ...meta.brands];
  if (!list.includes(brand)) brand = 'ALL';
  const key = list.join('|') + '#' + brand; if (key === chipKey) return; chipKey = key;
  $('chips').innerHTML = list.map(b => `<button class="chip ${b === brand ? 'on' : ''}" data-b="${esc(b)}">${esc(b)}</button>`).join('');
}
function renderStores() { $('storeBar').innerHTML = meta.storeList.map(s => `<button class="store ${s === meta.activeStore ? 'on' : ''}" data-s="${esc(s)}">${esc(s)}</button>`).join(''); }
function renderGrid() {
  renderChips();
  const q = $('search').value.trim().toLowerCase(), scores = freqs();
  const items = Object.values(cat).filter(c => !c.deleted && (brand === 'ALL' || norm(c.brand) === brand) && (!q || [c.name, c.fullName, c.brand].some(x => String(x || '').toLowerCase().includes(q))));
  items.sort((a, b) => (sort === 'FREQ' ? (scores[b.id] || 0) - (scores[a.id] || 0) : 0) || a.name.localeCompare(b.name));
  if (!items.length) { $('grid').innerHTML = '<div class="empty">No products found.</div>'; return; }
  $('grid').innerHTML = items.map(c => {
    const f = scores[c.id] || 0, img = /^data:image\/(jpeg|png|webp);base64,/.test(c.img || '') ? c.img : '';
    return `<article class="tile" data-id="${esc(c.id)}" style="--c:${colorOf(c)}"><div class="vis">${img ? `<img src="${img}" alt="">` : esc(c.brand)}</div>${f > 0 ? `<span class="cnt">${fq(f)}</span>` : ''}<button class="pen" data-edit="${esc(c.id)}" aria-label="Edit ${esc(c.name)}">✏️</button><div class="ft"><div class="nm">${esc(c.name)}</div><div class="pr">${priceHtml(c)}</div></div></article>`;
  }).join('');
}
function rowHtml(e, i) {
  return `<div class="ent" data-id="${esc(e.id)}"><div class="en"><span class="sl">${i + 1}</span><button class="nm" data-a="edit">${esc(e.fullName)}</button><button class="del" data-a="del" aria-label="Remove">✕</button></div>
  <div class="ef"><div class="qty"><button data-a="sub">−</button><input class="t-qty" type="number" step="any" min="0" value="${e.qty}"><button data-a="add">+</button></div><span>×</span><input class="t-price" type="number" step="0.01" min="0" value="${m2(e.price)}"><b>${m2(e.qty * e.price)}</b></div></div>`;
}
function renderToday() {
  $('dateInput').value = date; $('dateBig').textContent = dd(date);
  $('dayName').textContent = new Date(date + 'T00:00:00').toLocaleDateString('en-GB', { weekday: 'long' });
  const l = entOn(date), q = l.reduce((s, e) => s + +e.qty, 0), t = l.reduce((s, e) => s + e.qty * e.price, 0);
  $('todayMeta').textContent = `${fq(q)} units · AED ${m2(t)}`;
  $('todayList').innerHTML = l.length ? l.map(rowHtml).join('') : `<div class="empty">No entries for ${dd(date)}. Tap a product above.</div>`;
}
function renderHistory() {
  $('sentInput').value = meta.reportSentUpTo || ''; $('recvInput').value = meta.amountReceived || '';
  const tot = activeEnt().reduce((s, e) => s + e.qty * e.price * pctOf(e) / 100, 0), rec = +meta.amountReceived || 0;
  $('hInc').textContent = m2(tot); $('hRecv').textContent = m2(rec); $('hPend').textContent = m2(Math.max(0, tot - rec));
  const ds = dates().reverse();
  $('histList').innerHTML = ds.length ? ds.map(d => {
    const l = entOn(d), t = l.reduce((s, e) => s + e.qty * e.price, 0), sent = meta.reportSentUpTo && d <= meta.reportSentUpTo;
    return `<div class="hist ${sent ? 'sent' : ''}"><div><b>${dd(d)}</b><div class="sub">${esc(meta.storeNames[d] || l[0].place)}, ${l.length} items${sent ? ', report sent' : ''}</div></div>
    <div class="row"><b>${m2(t)}</b><button class="btn" data-open="${d}">Open</button><button class="ic" data-wa="${d}" aria-label="WhatsApp">💬</button></div></div>`;
  }).join('') : '<div class="empty">No sales yet.</div>';
}

// ---------- Export: SL NO | DATE | DESCRIPTION | QTY | PRICE | TOTAL, one total at the end ----------
const H = ['SL NO', 'DATE', 'DESCRIPTION', 'QTY', 'PRICE', 'TOTAL'];
function rows(ds) {
  let n = 0, t = 0, q = 0; const r = [];
  ds.forEach(d => entOn(d).forEach(e => { const tt = e.qty * e.price; n++; q += +e.qty; t += tt; r.push([n, dd(d), e.fullName, fq(e.qty), m2(e.price), m2(tt)]); }));
  return { r, q, t };
}
function report(ds, sep) {
  const { r, q, t } = rows(ds); if (!r.length) return '';
  const csv = sep === ',';
  const x = v => { let s = String(v ?? ''); if (csv && /^\s*[=+@-]/.test(s)) s = "'" + s; return csv && /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  return [H, ...r, ['', '', 'TOTAL', fq(q), '', m2(t)]].map(a => a.map(x).join(sep)).join('\r\n');
}
function waText(ds) {
  const { r, q, t } = rows(ds); if (!r.length) return '';
  return [`*${H.join(' | ')}*`, ...r.map(a => a.join(' | ')), `*TOTAL | ${fq(q)} | AED ${m2(t)}*`].join('\n');
}
const wa = t => t ? window.open('https://wa.me/?text=' + encodeURIComponent(t), '_blank') : toast('No entries to share');
function download(name, text, type) { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000); }
function copyText(t, ok) { const a = document.createElement('textarea'); a.value = t; a.style.cssText = 'position:fixed;opacity:0'; document.body.appendChild(a); a.select(); try { document.execCommand('copy'); toast(ok); } catch (e) { toast('Copy failed'); } a.remove(); }
document.addEventListener('click', ev => {
  const b = ev.target.closest('[data-ex]'); if (!b) return;
  commitBuf(); const ds = b.dataset.sc === 'all' ? dates() : [date], k = b.dataset.ex;
  if (k === 'wa') return wa(waText(ds));
  const t = report(ds, k === 'csv' ? ',' : '\t'); if (!t) return toast('No entries');
  k === 'csv' ? download(`SALES-${b.dataset.sc === 'all' ? 'ALL' : dd(date)}.csv`, t, 'text/csv;charset=utf-8;') : copyText(t, 'Copied');
});

// ---------- UI helpers ----------
let toastT; function toast(m) { const t = $('toast'); t.textContent = m; t.classList.add('show'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), 2200); }
function ask(title, init, cb) { $('askTitle').textContent = title; $('askField').value = init || ''; const d = $('askDlg'); d.onclose = () => { if (d.returnValue === 'ok') cb($('askField').value); }; d.showModal(); }
let editId = null;
function openEdit(id) { const e = ent[id]; if (!e || e.deleted) return; editId = id; $('eName').textContent = e.fullName; $('eQty').value = e.qty; $('ePrice').value = e.price; $('ePlace').value = e.place; $('editDlg').returnValue = ''; $('editDlg').showModal(); }
$('editDlg').addEventListener('close', () => {
  const r = $('editDlg').returnValue; if (!editId) return;
  if (r === 'ok') updEntry(editId, { qty: parseFloat($('eQty').value) || 0, price: parseFloat($('ePrice').value) || 0, place: $('ePlace').value });
  if (r === 'del') updEntry(editId, { qty: 0 });
  editId = null;
});
function switchTab(t) {
  commitBuf(); tab = t;
  ['entries', 'history'].forEach(x => { $('tab-' + x).hidden = x !== t; });
  document.querySelectorAll('.nav button').forEach(b => b.classList.toggle('on', b.dataset.tab === t));
  renderAll(); window.scrollTo({ top: 0 });
}
function shiftDay(n) { commitBuf(); date = addDays(date, n); renderToday(); renderTarget(); }
async function switchWs(raw) {
  const c = cleanWs(raw); if (c === ws) return toast(`Already on "${c}"`);
  commitBuf(); stopRealtime(); ws = c; try { localStorage.setItem('vysakh_ws', ws); } catch (e) { }
  cat = {}; ent = {}; queue = new Set(); undoS = []; redoS = []; meta = defMeta();
  await loadLocal(); seed(); ensureBrands(); updUR(); renderStores(); renderAll(); if (ready) { await pullAll(); startRealtime(); } toast(`Switched to "${ws}"`);
}
function clearDate(list) {
  snap(); const now = Date.now();
  list.forEach(e => { ent[e.id] = { ...e, qty: 0, deleted: true, updatedAt: now }; mark('e', e.id); });
  renderAll(); toast('Cleared (undo available)');
}

// ---------- Product editor ----------
let medId = null, medImg = '', fullDirty = false;
const genFull = (b, s) => norm((BRAND_PREFIX[norm(b)] || '') + s);
const okImg = s => /^data:image\/(jpeg|png|webp);base64,/.test(s || '') && s.length <= 350000 ? s : '';
function prevImg() {
  const b = $('medPrev'); b.textContent = 'No photo';
  if (medImg) { const i = new Image(); i.src = medImg; i.alt = ''; b.textContent = ''; b.appendChild(i); }
  $('medRmImg').hidden = !medImg;
}
function openMed(id) {
  commitBuf(); ensureBrands();
  medId = id && cat[id] ? id : null;
  const c = medId ? cat[medId] : { brand: brand !== 'ALL' ? brand : meta.brands[0], name: '', fullName: '', price: '', img: '' };
  const bs = meta.brands.includes(c.brand) ? meta.brands : [...meta.brands, c.brand];
  $('mBrand').innerHTML = bs.map(b => `<option>${esc(b)}</option>`).join(''); $('mBrand').value = c.brand;
  $('medTitle').textContent = medId ? 'Edit product' : 'New product';
  $('mShort').value = c.name; $('mFull').value = c.fullName; $('mPrice').value = c.price; $('mPromo').value = c.promoPrice || ''; $('mUntil').value = c.promoUntil || '';
  fullDirty = !!medId; $('mDel').hidden = !medId; $('medFile').value = ''; medImg = c.img || ''; prevImg(); $('medDlg').showModal();
}
$('medFile').addEventListener('change', ev => {
  const f = ev.target.files?.[0]; if (!f) return;
  if (!f.type.startsWith('image/') || f.size > 8 * 1024 * 1024) return toast('Choose an image under 8 MB');
  const r = new FileReader();
  r.onload = () => {
    const im = new Image();
    im.onload = () => {
      const cv = document.createElement('canvas'); cv.width = cv.height = 180;
      const x = cv.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, 180, 180);
      const s = Math.min(im.width, im.height);
      x.drawImage(im, (im.width - s) / 2, (im.height - s) / 2, s, s, 0, 0, 180, 180);
      medImg = okImg(cv.toDataURL('image/jpeg', 0.72)); prevImg();
    };
    im.onerror = () => toast('Unsupported image'); im.src = r.result;
  };
  r.onerror = () => toast('Image read failed'); r.readAsDataURL(f);
});
$('medRmImg').addEventListener('click', () => { medImg = ''; prevImg(); });
$('mSave').addEventListener('click', () => {
  const b = $('mBrand').value || 'GEN', short = norm($('mShort').value).slice(0, 160), full = norm($('mFull').value).slice(0, 240), price = parseFloat($('mPrice').value) || 0;
  if (!short) return toast('Enter the short name');
  if (!full) return toast('Enter the full name');
  if (price <= 0) return toast('Enter the price');
  const id = medId || `custom_${hash(b + '|' + full)}`, prev = cat[id];
  if (Object.values(cat).some(c => !c.deleted && c.id !== id && norm(c.fullName) === full)) return toast('This product already exists');
  const promo = parseFloat($('mPromo').value) || 0;
  snap();
  cat[id] = { ...(prev || {}), id, brand: b, name: short, fullName: full, price, promoPrice: promo > 0 && promo < price ? promo : 0, promoUntil: validIso($('mUntil').value) ? $('mUntil').value : '', promoFrom: prev?.promoFrom || PROMO_FROM, promoOn: true, img: okImg(medImg), clicks: prev?.clicks || 0, barcodes: prev?.barcodes || [], updatedAt: Date.now(), deleted: false };
  delete colCache[id]; mark('c', id); brand = b; $('search').value = ''; renderGrid(); $('medDlg').close(); toast(`Saved ${short}`);
});
$('mDel').addEventListener('click', () => {
  if (!medId || !cat[medId]) return;
  if (!confirm(`Remove "${cat[medId].name}" from your products? Past sales stay.`)) return;
  snap(); cat[medId] = { ...cat[medId], deleted: true, updatedAt: Date.now() }; mark('c', medId); renderGrid(); $('medDlg').close(); toast('Product deleted');
});
$('addTileBtn').addEventListener('click', () => openMed(null));
const autoFull = () => { if (!fullDirty) $('mFull').value = $('mShort').value.trim() ? genFull($('mBrand').value, $('mShort').value) : ''; };
$('mBrand').addEventListener('change', autoFull); $('mShort').addEventListener('input', autoFull);
$('mFull').addEventListener('input', () => { fullDirty = $('mFull').value.trim() !== ''; });

// ---------- Grid, search, stores ----------
$('grid').addEventListener('click', ev => {
  const pen = ev.target.closest('.pen');
  if (pen) { ev.stopPropagation(); return openMed(pen.dataset.edit); }
  const t = ev.target.closest('.tile'); if (!t || !cat[t.dataset.id]) return;
  tapMed(cat[t.dataset.id], t);
  if ($('search').value) { $('search').value = ''; renderGrid(); } // search returns to empty after every pick
  $('search').blur();
});
$('grid').addEventListener('load', ev => {
  const im = ev.target, t = im.closest && im.closest('.tile'); if (!t || im.tagName !== 'IMG' || colCache[t.dataset.id]) return;
  colCache[t.dataset.id] = avgCol(im); t.style.setProperty('--c', colCache[t.dataset.id]);
}, true);
$('chips').addEventListener('click', ev => { const b = ev.target.closest('.chip'); if (!b) return; brand = b.dataset.b; renderChips(); renderGrid(); });
$('search').addEventListener('input', renderGrid);
$('search').addEventListener('keydown', ev => { if (ev.key === 'Escape' || ev.key === 'Enter') { if (ev.key === 'Escape') { $('search').value = ''; renderGrid(); } $('search').blur(); } });
$('sortBtn').addEventListener('click', () => { sort = sort === 'FREQ' ? 'AZ' : 'FREQ'; $('sortBtn').textContent = sort === 'FREQ' ? '🔥' : '🔤'; $('sortBtn').title = sort === 'FREQ' ? 'Most used' : 'A to Z'; renderGrid(); });
$('storeBar').addEventListener('click', ev => { const b = ev.target.closest('.store'); if (!b) return; meta.activeStore = b.dataset.s; meta.updatedAt = Date.now(); renderStores(); mark('m'); });
$('addStoreBtn').addEventListener('click', () => ask('Add store', '', v => {
  const s = v.trim().slice(0, 120); if (!s) return; snap();
  if (!meta.storeList.includes(s)) meta.storeList.push(s);
  meta.activeStore = s; meta.updatedAt = Date.now(); renderStores(); mark('m');
}));

// ---------- Entry rows ----------
function rowEvents(ev) {
  const r = ev.target.closest('.ent'); if (!r) return;
  const id = r.dataset.id, e = ent[id]; if (!e) return;
  if (ev.type === 'click') {
    const a = ev.target.closest('button')?.dataset.a;
    if (a === 'sub') updEntry(id, { qty: Math.max(0, +e.qty - 1) });
    else if (a === 'add') updEntry(id, { qty: +e.qty + 1 });
    else if (a === 'del') { updEntry(id, { qty: 0 }); toast('Removed'); }
    else if (a === 'edit') openEdit(id);
  } else {
    const c = ev.target.classList;
    if (c.contains('t-qty')) updEntry(id, { qty: parseFloat(ev.target.value) || 0 });
    if (c.contains('t-price')) updEntry(id, { price: parseFloat(ev.target.value) || 0 });
  }
}
$('todayList').addEventListener('click', rowEvents); $('todayList').addEventListener('change', rowEvents);
$('undoBtn').addEventListener('click', () => { commitBuf(); doUndo(); }); $('redoBtn').addEventListener('click', doRedo);
$('prevDay').addEventListener('click', () => shiftDay(-1)); $('nextDay').addEventListener('click', () => shiftDay(1));
$('dateInput').addEventListener('change', ev => { if (ev.target.value) { commitBuf(); date = ev.target.value; renderToday(); renderTarget(); } });
document.querySelectorAll('.nav button').forEach(b => b.addEventListener('click', () => switchTab(b.dataset.tab)));
$('rcUndo').addEventListener('click', () => { if (buf) { discardBuf(); toast('Cancelled'); } else doUndo(); });
$('rcMinus').addEventListener('click', () => { if (!buf) return; buf.qty--; if (buf.qty <= 0) { discardBuf(); toast('Cancelled'); } else { paintBanner(); startCountdown(); } });
$('rcPlus').addEventListener('click', () => { if (!buf) return; buf.qty++; paintBanner(); startCountdown(); });
$('rcOk').addEventListener('click', commitBuf);
$('rcEdit').addEventListener('click', () => { if (!buf) return; const { med, qty, date: d, place } = buf; clearTimeout(bufTimer); buf = null; paintBanner(); openEdit(addQty(med, qty, d, place)); });
$('clearDay').addEventListener('click', () => { commitBuf(); const l = entOn(date); if (!l.length) return toast('No entries on this date'); if (confirm(`Remove all ${l.length} entries for ${dd(date)}? Undo is available.`)) clearDate(l); });
$('sentInput').addEventListener('change', ev => { snap(); meta.reportSentUpTo = ev.target.value; meta.updatedAt = Date.now(); mark('m'); renderHistory(); });
$('recvInput').addEventListener('change', ev => { snap(); meta.amountReceived = Math.max(0, parseFloat(ev.target.value) || 0); meta.updatedAt = Date.now(); mark('m'); renderHistory(); });
$('histList').addEventListener('click', ev => {
  const o = ev.target.closest('[data-open]'), w = ev.target.closest('[data-wa]');
  if (o) { date = o.dataset.open; switchTab('entries'); }
  if (w) wa(waText([w.dataset.wa]));
});

// ---------- Settings: brand codes, percent, workspace, backup ----------
function renderBrands() {
  ensureBrands();
  $('brandList').innerHTML = meta.brands.map(b => `<span class="chip x">${esc(b)}<button type="button" class="del" data-del="${esc(b)}" aria-label="Delete ${esc(b)}">✕</button></span>`).join('') || '<span class="sub">No codes yet.</span>';
}
$('setBtn').addEventListener('click', () => { commitBuf(); $('pctInput').value = +meta.globalCommission || 0; $('wsInput').value = ws; renderBrands(); $('setDlg').showModal(); });
$('cloudBtn').addEventListener('click', () => $('setBtn').click());
$('brandAdd').addEventListener('click', () => {
  const c = norm($('brandIn').value).slice(0, 12); if (!c) return toast('Enter a brand code');
  ensureBrands(); if (meta.brands.includes(c)) return toast('Code already exists');
  snap(); meta.brands.push(c); meta.updatedAt = Date.now(); mark('m'); $('brandIn').value = ''; renderBrands(); renderChips();
});
$('brandList').addEventListener('click', ev => {
  const b = ev.target.closest('[data-del]'); if (!b) return; const c = b.dataset.del;
  if (!confirm(`Delete brand code "${c}"? Products stay visible under ALL.`)) return;
  snap(); meta.brands = meta.brands.filter(x => x !== c); if (brand === c) brand = 'ALL'; meta.updatedAt = Date.now(); mark('m'); renderBrands(); renderChips(); renderGrid();
});
$('pctInput').addEventListener('change', ev => { snap(); meta.globalCommission = Math.min(100, Math.max(0, parseFloat(ev.target.value) || 0)); meta.updatedAt = Date.now(); mark('m'); renderAll(); toast(`New entries use ${meta.globalCommission}%`); });
$('wsBtn').addEventListener('click', () => switchWs($('wsInput').value));
$('syncBtn').addEventListener('click', async () => {
  if (!ready) return toast('Cloud unavailable, saved locally');
  Object.keys(ent).forEach(k => queue.add('e:' + k)); Object.values(cat).filter(c => c.updatedAt > 0).forEach(c => queue.add('c:' + c.id)); queue.add('m:');
  await flush(); await pullAll(); toast('Synced');
});
$('jsonBtn').addEventListener('click', () => download(`BACKUP-${ws}-${dd(date)}.json`, JSON.stringify({ app: 'Sales Tracker', schemaVersion: SCHEMA, workspaceId: ws, exportedAt: new Date().toISOString(), catalogMap: cat, entriesMap: ent, metaState: meta }, null, 2), 'application/json'));
$('resetBtn').addEventListener('click', () => { commitBuf(); const l = activeEnt(); if (!l.length) return toast('Already clean'); if (confirm(`Delete all ${l.length} sales in "${ws}"? Products are kept. Undo is available.`)) { meta.storeNames = {}; clearDate(l); } });
window.addEventListener('online', () => { setCloud('sync', 'Reconnecting...'); flush(); pullAll(); });
window.addEventListener('offline', () => setCloud('off', 'Offline: saved on this device'));
window.addEventListener('pagehide', () => { commitBuf(); saveNow(); });
document.addEventListener('visibilitychange', () => { if (document.hidden) { commitBuf(); saveNow(); } else if (ready) pullAll(); });

// ---------- Catalog migration ----------
function migrateCatalog() {
  let n = 0;
  DEFAULT_CATALOG.forEach(d => {
    const c = cat[d.id];
    if (!c) { cat[d.id] = { ...d, barcodes: [], updatedAt: Date.now(), deleted: false }; mark('c', d.id); n++; return; }
    if ((+c.catVer || 0) >= CATALOG_VERSION) return;
    Object.assign(c, { name: d.name, fullName: d.fullName, price: d.price, promoPrice: d.promoPrice, promoFrom: d.promoFrom, promoUntil: d.promoUntil, promoOn: d.promoOn, catVer: CATALOG_VERSION, updatedAt: Date.now() });
    mark('c', d.id); n++;
  });
  if (n) toast(`Catalog updated (${n})`);
}

// ---------- Init ----------
(async function init() {
  try { deviceId = localStorage.getItem('vysakh_master_device_id') || ''; } catch (e) { }
  if (!deviceId) { deviceId = 'dev_' + (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2, 10)); try { localStorage.setItem('vysakh_master_device_id', deviceId); } catch (e) { } }
  try { ws = cleanWs(localStorage.getItem('vysakh_ws') || ws); } catch (e) { }
  await loadLocal(); migrateCatalog(); seed(); ensureBrands();
  renderStores(); renderAll(); updUR();
  if (!navigator.onLine) setCloud('off', 'Offline: saved on this device');
  initCloud();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(e => console.warn('SW not registered', e));
})();
