// Supabase loads on demand (see initCloud) so the app still opens offline.
let createClient = null;
const SB_CDN = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/dist/umd/supabase.min.js';

// ============================================================================
// PASTE YOUR SUPABASE KEYS HERE (Supabase dashboard > Project Settings > API)
// Free tier: no credit card, no billing, works instantly.
// ============================================================================
const SUPABASE_CONFIG = {
  url: "PASTE_YOUR_SUPABASE_URL_HERE",          // e.g. https://abc123.supabase.co
  anonKey: "PASTE_YOUR_SUPABASE_ANON_KEY_HERE"  // long eyJ... string
};

const $ = id => document.getElementById(id);
const SCHEMA = 2, MAX_UNDO = 100, DELAY = 3000;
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

let ws = 'vysakh-main', tab = 'entries', date = iso(), brand = 'ALL', sort = 'FREQ', ledF = 'ALL';
let cat = {}, ent = {};
let meta = { storeList: [...DEFAULT_STORES], activeStore: DEFAULT_STORES[0], storeNames: {}, globalCommission: 10, reportSentUpTo: '', amountReceived: 0, updatedAt: 0 };
let undoS = [], redoS = [], queue = new Set(), deviceId = '';
let sb = null, ready = false, pollTimer = null, lastPull = 0;

// ---------- Fingerprint + conflict resolution (unchanged rules) ----------
const fp = (d, full, price, place) => {
  const nd = String(d || iso()).trim();
  return `ent_${nd.replace(/-/g, '')}_${hash(`${nd}|${norm(full)}|${Number(price || 0).toFixed(2)}|${norm(place || meta.activeStore || 'DUBAI MALL')}`)}`;
};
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
const priceHtml = c => { const cp = curPrice(c); return cp !== +c.price ? `<s style="color:#94a3b8">${m2(c.price)}</s> AED ${m2(cp)} ✓ PROMO` : `AED ${m2(c.price)}`; };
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
const entOn = d => activeEnt().filter(e => e.date === d).sort((a, b) => a.fullName.localeCompare(b.fullName));
const dates = () => [...new Set(activeEnt().map(e => e.date))].sort();

// ---------- Offline-first storage: IndexedDB, localStorage fallback ----------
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
  try { localStorage.setItem(KEY(), JSON.stringify(p)); } catch (e) { toast('Storage full — export a JSON backup'); }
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

// ---------- Cloud sync (Supabase — free, instant, no billing) ----------
function setCloud(mode, label) {
  const b = $('cloudBtn'); b.className = 'cloud ' + (mode === 'synced' ? '' : mode === 'sync' ? 'sync' : 'warn');
  b.textContent = (mode === 'synced' ? '☁️ ' : mode === 'sync' ? '🔄 ' : '⚠️ ') + label;
}
const why = e => String((e && (e.message || e.error_description || e.code)) || 'unknown').slice(0, 60);
const rowId = (kind, id) => `${ws}__${kind}__${String(id).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120)}`;

async function loadSupabase() {
  if (createClient) return createClient;
  await new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = SB_CDN; s.async = true;
    s.onload = () => { createClient = window.supabase ? window.supabase.createClient : null; res(); };
    s.onerror = () => rej(new Error('CDN load failed'));
    document.head.appendChild(s);
  });
  if (!createClient) throw new Error('Supabase SDK missing');
  return createClient;
}

async function initCloud() {
  const url = (SUPABASE_CONFIG.url || '').trim();
  const key = (SUPABASE_CONFIG.anonKey || '').trim();
  if (!url || url.includes('PASTE') || !key || key.includes('PASTE')) {
    setCloud('off', 'Offline (add Supabase keys)'); return;
  }
  try {
    setCloud('sync', 'Connecting...');
    const cc = await loadSupabase();
    sb = cc(url, key, { auth: { persistSession: false }, realtime: { params: { eventsPerSecond: 5 } } });
    ready = true;
    setCloud('synced', 'Cloud Ready');
    await pullAll();
    flush();
    startRealtime();
  } catch (e) { console.error('Cloud init failed', e); ready = false; setCloud('off', 'Offline: ' + why(e)); }
}

// Pull remote -> merge into local (never overwrite newer local)
async function pullAll() {
  if (!ready || !sb) return;
  try {
    const [eRes, cRes, mRes] = await Promise.all([
      sb.from('app_state').select('*').eq('workspace', ws).eq('kind', 'entry'),
      sb.from('app_state').select('*').eq('workspace', ws).eq('kind', 'catalog'),
      sb.from('app_state').select('*').eq('workspace', ws).eq('kind', 'meta').eq('id', rowId('meta', 'main'))
    ]);
    if (eRes.data) eRes.data.forEach(r => {
      const x = r.payload; if (!x || !x.id) return;
      if (x.pct == null) x.pct = +meta.globalCommission || 0;
      if (validIso(x.date) && (!ent[x.id] || cmp(x, ent[x.id]) > 0)) ent[x.id] = x;
    });
    if (cRes.data) cRes.data.forEach(r => {
      const x = r.payload; if (!x || !x.id) return;
      if (!cat[x.id] || cmp(x, cat[x.id]) > 0) cat[x.id] = x;
    });
    if (mRes.data && mRes.data[0]) {
      const x = mRes.data[0].payload;
      if (x && cmp(x, meta) > 0) meta = { ...meta, ...x };
    }
    lastPull = Date.now();
    seed(); renderAll(); renderStores();
    setCloud('synced', 'Cloud Synced');
    $('syncInfo').textContent = 'Last synced ' + new Date().toLocaleTimeString();
  } catch (e) { console.error('Pull failed', e); setCloud('off', 'Offline: ' + why(e)); }
}

function startRealtime() {
  if (!sb || !ready) return;
  if (pollTimer) clearInterval(pollTimer);
  // Supabase Realtime channels — fallback to polling every 4s (iPhone-safe)
  pollTimer = setInterval(() => { if (navigator.onLine) pullAll(); }, 4000);
}

const mark = (k, id = '') => { queue.add(k + ':' + id); persist(); flush(); };
let flushing = false;
async function flush() {
  if (!ready || !sb || flushing || !navigator.onLine || !queue.size) return;
  flushing = true; setCloud('sync', 'Syncing...');
  try {
    for (const key of [...queue]) {
      const [k, ...r] = key.split(':'), id = r.join(':');
      if (k === 'e' && ent[id]) {
        await sb.from('app_state').upsert({
          id: rowId('entry', id), workspace: ws, kind: 'entry',
          payload: { ...ent[id], updatedBy: deviceId }, updated_at: new Date().toISOString()
        }, { onConflict: 'id' });
      } else if (k === 'c' && cat[id]) {
        await sb.from('app_state').upsert({
          id: rowId('catalog', id), workspace: ws, kind: 'catalog',
          payload: { ...cat[id], updatedBy: deviceId }, updated_at: new Date().toISOString()
        }, { onConflict: 'id' });
      } else if (k === 'm') {
        await sb.from('app_state').upsert({
          id: rowId('meta', 'main'), workspace: ws, kind: 'meta',
          payload: { ...meta, updatedBy: deviceId }, updated_at: new Date().toISOString()
        }, { onConflict: 'id' });
      }
      queue.delete(key);
    }
    setCloud('synced', 'Cloud Synced');
    $('syncInfo').textContent = 'Last synced ' + new Date().toLocaleTimeString();
  } catch (e) { console.error('Flush failed', e); setCloud('off', 'Offline: ' + why(e)); }
  flushing = false; persist();
}

// ---------- 100-step undo / redo ----------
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
function doUndo() { if (!undoS.length) return; redoS.push(snapStr()); restore(undoS.pop()); updUR(); toast('↩️ Undid last action'); }
function doRedo() { if (!redoS.length) return; undoS.push(snapStr()); restore(redoS.pop()); updUR(); toast('↪️ Redid action'); }

// ---------- Delay-show tap buffer ----------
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
  $('rcTitle').textContent = `[${buf.med.brand}] ${buf.med.name}`;
  $('rcMeta').textContent = `+${fq(buf.qty)} · AED ${m2(buf.qty * curPrice(buf.med, buf.date))}`;
}
function tapMed(med, tile) {
  if (tile) { tile.classList.add('tapped'); setTimeout(() => tile.classList.remove('tapped'), 450); }
  if (buf && buf.med.id !== med.id) commitBuf();
  if (buf) buf.qty++; else buf = { med, qty: 1, date, place: meta.activeStore };
  paintBanner(); startCountdown();
}
function discardBuf() { clearTimeout(bufTimer); buf = null; paintBanner(); }
function commitBuf() {
  clearTimeout(bufTimer);
  if (!buf) return;
  const { med, qty, date: d, place } = buf; buf = null; paintBanner();
  if (qty > 0) addQty(med, qty, d, place);
}
function addQty(med, n, d, place) {
  snap();
  const now = Date.now(), full = fullOf(med), price = curPrice(med, d), id = fp(d, full, price, place), e = ent[id];
  if (e && !e.deleted) Object.assign(e, { qty: +(+e.qty + n).toFixed(4), time: hm(), updatedAt: now });
  else ent[id] = { id, date: d, time: hm(), brand: med.brand, name: med.name, fullName: full, qty: n, price, place, pct: +meta.globalCommission || 0, orig: price !== +med.price ? +med.price : 0, promo: onPromo(med, d) ? promoLabel(med) : '', productId: med.id, updatedAt: now, deleted: false };
  med.clicks = (+med.clicks || 0) + n; med.updatedAt = now;
  if (!meta.storeNames[d]) { meta.storeNames[d] = place; meta.updatedAt = now; mark('m'); }
  mark('e', id); mark('c', med.id); renderAll();
  return id;
}

// ---------- Entry edits (re-key + merge, no duplicates) ----------
function updEntry(oldId, u) {
  const o = ent[oldId]; if (!o || o.deleted) return;
  snap();
  const now = Date.now(), full = u.fullName !== undefined ? norm(u.fullName) : o.fullName;
  const price = u.price !== undefined && isFinite(u.price) ? Math.max(0, +u.price) : o.price;
  const place = u.place !== undefined ? (String(u.place).trim() || meta.activeStore) : o.place;
  const qty = u.qty !== undefined && isFinite(u.qty) ? Math.max(0, +u.qty) : o.qty;
  const pct = u.pct !== undefined && isFinite(u.pct) ? Math.min(100, Math.max(0, +u.pct)) : pctOf(o);
  if (qty <= 0) { ent[oldId] = { ...o, qty: 0, deleted: true, updatedAt: now }; mark('e', oldId); return renderAll(); }
  const nid = fp(o.date, full, price, place);
  if (nid === oldId) { ent[oldId] = { ...o, fullName: full, qty, price, place, pct, updatedAt: now, deleted: false }; mark('e', oldId); }
  else {
    const t = ent[nid];
    if (t && !t.deleted) { t.qty = +(+t.qty + qty).toFixed(4); t.updatedAt = now; }
    else ent[nid] = { ...o, id: nid, fullName: full, qty, price, place, pct, updatedAt: now, deleted: false };
    ent[oldId] = { ...o, qty: 0, deleted: true, updatedAt: now };
    mark('e', nid); mark('e', oldId);
  }
  renderAll();
}

// ---------- Frequency + green shading ----------
function freqs() {
  const sold = {}; activeEnt().forEach(e => { const k = norm(e.fullName || e.name); sold[k] = (sold[k] || 0) + +e.qty; });
  const scores = {}; let max = 0;
  Object.values(cat).filter(c => !c.deleted).forEach(c => {
    const fk = norm(c.fullName), sk = norm(c.name);
    const s = (sold[fk] || 0) + (fk !== sk ? (sold[sk] || 0) : 0) + (+c.clicks || 0);
    scores[c.id] = s; if (s > max) max = s;
  });
  return { scores, max };
}
function getGreenTierStyle(f, max) {
  const r = max > 0 ? f / max : 0;
  if (f <= 0) return { bg: 'background:#f0fdf4', dark: true };
  if (f <= 2 && max > 2) return { bg: 'background:linear-gradient(135deg,#a7f3d0,#d1fae5)', dark: true };
  if (f >= 10 || (max >= 5 && r >= .8)) return { bg: 'background:linear-gradient(135deg,#065f46,#047857)', dark: false };
  if (f >= 6 || (max >= 4 && r >= .55)) return { bg: 'background:linear-gradient(135deg,#059669,#10b981)', dark: false };
  if (f >= 3 || r >= .3) return { bg: 'background:linear-gradient(135deg,#34d399,#6ee7b7)', dark: true };
  return { bg: 'background:linear-gradient(135deg,#a7f3d0,#d1fae5)', dark: true };
}

// ---------- Rendering ----------
function renderAll() { renderGrid(); renderToday(); if (tab === 'ledger') renderLedger(); if (tab === 'history') renderHistory(); persist(); }
let chipKey = '';
function renderChips() {
  const base = ['W-H', 'K-V', 'H-A', 'P-P', 'PAX', 'G-R'];
  const extra = [...new Set(Object.values(cat).filter(c => !c.deleted).map(c => norm(c.brand)).filter(b => b && !base.includes(b)))].sort();
  const list = ['ALL', ...base, ...extra];
  if (!list.includes(brand)) brand = 'ALL';
  const key = list.join('|') + '#' + brand;
  if (key === chipKey) return;
  chipKey = key;
  $('chips').innerHTML = list.map(b => `<button class="chip ${b === brand ? 'on' : ''}" data-b="${esc(b)}">${esc(b)}</button>`).join('');
}
function renderStores() {
  $('storeBar').innerHTML = meta.storeList.map(s => `<button class="store ${s === meta.activeStore ? 'on' : ''}" data-s="${esc(s)}">${esc(s)}</button>`).join('');
}
function renderGrid() {
  renderChips();
  const q = $('search').value.trim().toLowerCase(), { scores, max } = freqs();
  const items = Object.values(cat).filter(c => !c.deleted && (brand === 'ALL' || norm(c.brand) === brand) &&
    (!q || [c.name, c.fullName, c.brand].some(x => String(x || '').toLowerCase().includes(q))));
  items.sort((a, b) => (sort === 'FREQ' ? (scores[b.id] || 0) - (scores[a.id] || 0) : 0) || a.name.localeCompare(b.name));
  if (!items.length) { $('grid').innerHTML = '<div class="empty">No medicines match your search.</div>'; return; }
  $('grid').innerHTML = items.map(c => {
    const f = scores[c.id] || 0, t = getGreenTierStyle(f, max), tc = t.dark ? '#0f243d' : '#fff';
    const img = /^data:image\/(jpeg|png|webp);base64,/.test(c.img || '') ? c.img : '';
    const vis = img ? `<div class="vis photo"><img src="${img}" alt="${esc(c.name)}" loading="lazy"></div>`
      : `<div class="vis" style="${t.bg};color:${tc}"><div class="row between"><span class="tag">${esc(c.brand)}</span>${f > 0 ? `<span class="tag">${fq(f)}×</span>` : ''}</div><b style="font-size:10px">PRODUCT</b></div>`;
    return `<article class="tile" data-id="${esc(c.id)}">${vis}<div class="ft"><div style="min-width:0"><div class="nm">${esc(c.name)}</div><div class="pr">${priceHtml(c)}</div></div><button class="pen" data-edit="${esc(c.id)}" aria-label="Edit ${esc(c.name)}">✏️</button></div></article>`;
  }).join('');
}
function rowHtml(e) {
  return `<tr data-id="${esc(e.id)}"><td><span class="gn">[${esc(e.brand)}]</span> <input class="t-name" value="${esc(e.fullName)}" style="width:calc(100% - 44px)"></td>
  <td><div class="qty"><button data-a="sub">−</button><input class="t-qty" type="number" step="any" min="0" value="${e.qty}"><button data-a="add">+</button></div></td>
  <td><input class="t-price" type="number" step="0.01" min="0" value="${m2(e.price)}" style="width:84px;text-align:right"></td>
  <td class="num">${m2(e.qty * e.price)}</td><td><input class="t-place" value="${esc(e.place)}"></td><td><button class="del" data-a="del">✕</button></td></tr>`;
}
function renderToday() {
  $('dateInput').value = date;
  const l = entOn(date), q = l.reduce((s, e) => s + +e.qty, 0), t = l.reduce((s, e) => s + e.qty * e.price, 0);
  $('todayTitle').textContent = 'ENTRIES: ' + dd(date); $('todayMeta').textContent = `${fq(q)} units · AED ${m2(t)}`;
  $('todayBody').innerHTML = l.length ? l.map(rowHtml).join('') : `<tr><td colspan="6" class="empty" style="display:table-cell;padding:26px">No entries for ${dd(date)}. Tap a medicine tile above.</td></tr>`;
}
function renderLedger() {
  const all = dates();
  $('pctInput').value = +meta.globalCommission || 0;
  if (!all.includes(ledF)) ledF = 'ALL';
  $('ledDate').innerHTML = `<option value="ALL">ALL DATES (${all.length})</option>` + all.map(d => `<option value="${d}">${dd(d)}</option>`).join('');
  $('ledDate').value = ledF;
  const vis = ledF === 'ALL' ? all : [ledF];
  if (!vis.length) { $('ledBody').innerHTML = '<tr><td colspan="7" class="empty" style="display:table-cell;padding:30px">Ledger is clean. Tap medicines on Entries.</td></tr>'; return; }
  let h = '', gq = 0, gt = 0, gi = 0;
  vis.forEach(d => {
    const l = entOn(d); if (!l.length) return;
    h += `<tr class="dh"><td colspan="7">STORE: ${esc(meta.storeNames[d] || l[0].place)} &nbsp;|&nbsp; DATE: ${dd(d)}</td></tr>`;
    let dq = 0, dt = 0, di = 0;
    l.forEach(e => {
      const t = e.qty * e.price, p = pctOf(e), inc = t * p / 100; dq += +e.qty; dt += t; di += inc;
      const promo = +e.orig > +e.price ? `<div class="sub"><s>${m2(e.orig)}</s> PROMO</div>` : '';
      h += `<tr data-id="${esc(e.id)}"><td><input class="t-name" value="${esc(e.fullName)}">${e.promo ? `<div class="sub">${esc(e.promo)}</div>` : ''}</td>
      <td><input class="t-qty" type="number" step="any" min="0" value="${e.qty}" style="width:56px;text-align:center"></td>
      <td><input class="t-price" type="number" step="0.01" min="0" value="${m2(e.price)}" style="width:86px;text-align:right">${promo}</td>
      <td class="num">${m2(t)}</td>
      <td><input class="t-pct" type="number" step="0.5" min="0" max="100" value="${p}" style="width:64px;text-align:right"> %</td>
      <td class="num gn">${m2(inc)}</td>
      <td><input class="t-place" value="${esc(e.place)}"></td></tr>`;
    });
    h += `<tr class="dt"><td>TOTAL (${dd(d)})</td><td class="num">${fq(dq)}</td><td></td><td class="num">${m2(dt)}</td><td></td><td class="num gn">${m2(di)}</td><td></td></tr>`;
    gq += dq; gt += dt; gi += di;
  });
  h += `<tr class="gt"><td>GRAND TOTAL (${vis.length} DATE${vis.length === 1 ? '' : 'S'})</td><td class="num">${fq(gq)}</td><td></td><td class="num">AED ${m2(gt)}</td><td></td><td class="num">AED ${m2(gi)}</td><td></td></tr>`;
  $('ledBody').innerHTML = h;
}
function renderHistory() {
  const pct = +meta.globalCommission || 0;
  $('sentInput').value = meta.reportSentUpTo || ''; $('recvInput').value = meta.amountReceived || ''; $('wsInput').value = ws;
  const tot = activeEnt().reduce((s, e) => s + e.qty * e.price * pctOf(e) / 100, 0), rec = +meta.amountReceived || 0;
  $('hInc').textContent = 'AED ' + m2(tot); $('hRecv').textContent = 'AED ' + m2(rec); $('hPend').textContent = 'AED ' + m2(Math.max(0, tot - rec));
  const ds = dates().reverse();
  $('histList').innerHTML = ds.length ? ds.map(d => {
    const l = entOn(d), t = l.reduce((s, e) => s + e.qty * e.price, 0), sent = meta.reportSentUpTo && d <= meta.reportSentUpTo;
    return `<div class="hist ${sent ? 'sent' : ''}"><div><b>${dd(d)}</b><div class="sub">${esc(meta.storeNames[d] || l[0].place)} · ${l.length} items</div><div class="sub ${sent ? 'g' : ''}">${sent ? '✓ REPORT SENT' : '● PENDING REPORT'}</div></div>
    <div class="row"><div style="text-align:right"><b>AED ${m2(t)}</b><div class="sub g">Inc: ${m2(l.reduce((a, e) => a + e.qty * e.price * pctOf(e) / 100, 0))}</div></div><button class="btn" data-open="${d}">Open</button><button class="btn wa" data-wa="${d}">💬</button></div></div>`;
  }).join('') : '<div class="empty" style="padding:20px">No saved sales dates yet.</div>';
}

// ---------- Exports ----------
function report(sep) {
  const csv = sep === ',';
  const x = v => { let s = String(v ?? ''); if (csv && /^\s*[=+@-]/.test(s)) s = "'" + s; return csv && /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const H = ['ITEM', 'QTY', 'ORIGINAL PRICE (AED)', 'UNIT PRICE (AED)', 'TOTAL (AED)', 'INCENTIVE (AED)', 'DAY SALES', 'SOLD PLACE', 'TIME', 'PROMO REMARK'];
  const ds = dates(); let out = '';
  ds.forEach((d, i) => {
    const l = entOn(d), st = meta.storeNames[d] || l[0].place; let q = 0, t = 0, n = 0;
    out += ['STORE', st, 'DATE', dd(d), '', '', '', '', '', ''].map(x).join(sep) + '\r\n';
    out += H.map(x).join(sep) + '\r\n';
    l.forEach(e => {
      const tt = e.qty * e.price, ii = tt * pctOf(e) / 100; q += +e.qty; t += tt; n += ii;
      out += [e.fullName, fq(e.qty), m2(+e.orig > 0 ? e.orig : e.price), m2(e.price), m2(tt), m2(ii), m2(tt), e.place || st, e.time || '', e.promo || '-'].map(x).join(sep) + '\r\n';
    });
    out += ['TOTAL', fq(q), '', '', m2(t), m2(n), m2(t), '', '', ''].map(x).join(sep) + '\r\n';
    if (i < ds.length - 1) out += '\r\n';
  });
  return out;
}
function waText(list) {
  const L = []; let gq = 0, gs = 0, gi = 0;
  list.forEach(d => {
    const l = entOn(d); if (!l.length) return; const st = meta.storeNames[d] || l[0].place; let q = 0, t = 0, n = 0;
    L.push(`*STORE:* ${st}  |  *DATE:* ${dd(d)}`, '-----------------------------------------');
    l.forEach(e => { const tt = e.qty * e.price, p = pctOf(e), ii = tt * p / 100; q += +e.qty; t += tt; n += ii;
      L.push(`• *${e.fullName}*`, `   Qty: ${fq(e.qty)}  |  Unit: ${m2(e.price)}  |  *Total: AED ${m2(tt)}*`, `   Incentive (${p}%): AED ${m2(ii)}  |  Place: ${e.place || st}`); });
    L.push('-----------------------------------------', `*DAY TOTAL:* Qty: ${fq(q)}  |  *Sales: AED ${m2(t)}*  |  *Incentive: AED ${m2(n)}*`, '');
    gq += q; gs += t; gi += n;
  });
  if (list.length > 1 && gq) L.push('=========================================', `*GRAND TOTAL (${list.length} DAYS)*`, `Total Units: *${fq(gq)}*`, `Total Sales: *AED ${m2(gs)}*`, `Total Incentive: *AED ${m2(gi)}*`);
  return L.join('\n');
}
const wa = t => t.trim() ? window.open('https://wa.me/?text=' + encodeURIComponent(t), '_blank') : toast('No sales entries to share');
function download(name, text, type) { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000); }
function copyText(t, ok) { const a = document.createElement('textarea'); a.value = t; a.style.cssText = 'position:fixed;opacity:0'; document.body.appendChild(a); a.select(); try { document.execCommand('copy'); toast(ok); } catch (e) { toast('Copy failed'); } a.remove(); }

// ---------- UI helpers + navigation ----------
let toastT; function toast(m) { const t = $('toast'); t.textContent = m; t.classList.add('show'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), 2200); }
function ask(title, init, cb) { $('askTitle').textContent = title; $('askField').value = init || ''; const d = $('askDlg'); d.onclose = () => { if (d.returnValue === 'ok') cb($('askField').value); }; d.showModal(); }
let editId = null;
function openEdit(id) { const e = ent[id]; if (!e || e.deleted) return; editId = id; $('eQty').value = e.qty; $('ePrice').value = e.price; $('ePlace').value = e.place; $('editDlg').returnValue = ''; $('editDlg').showModal(); }
$('editDlg').addEventListener('close', () => {
  const r = $('editDlg').returnValue; if (!editId) return;
  if (r === 'ok') updEntry(editId, { qty: parseFloat($('eQty').value) || 0, price: parseFloat($('ePrice').value) || 0, place: $('ePlace').value });
  if (r === 'del') updEntry(editId, { qty: 0 });
  editId = null;
});
function switchTab(t) {
  commitBuf(); tab = t;
  ['entries', 'ledger', 'history'].forEach(x => { $('tab-' + x).hidden = x !== t; });
  document.querySelectorAll('.nav button').forEach(b => b.classList.toggle('on', b.dataset.tab === t));
  renderAll(); window.scrollTo({ top: 0 });
}
function shiftDay(n) { commitBuf(); const [y, m, d] = date.split('-').map(Number); date = iso(new Date(y, m - 1, d + n)); renderToday(); }
async function switchWs(raw) {
  const c = cleanWs(raw); if (c === ws) return toast(`Already on "${c}"`);
  commitBuf(); stopRealtime(); ws = c; try { localStorage.setItem('vysakh_ws', ws); } catch (e) { } cat = {}; ent = {}; queue = new Set(); undoS = []; redoS = [];
  meta = { storeList: [...DEFAULT_STORES], activeStore: DEFAULT_STORES[0], storeNames: {}, globalCommission: 10, reportSentUpTo: '', amountReceived: 0, updatedAt: 0 };
  await loadLocal(); seed(); updUR(); renderStores(); renderAll(); if (ready) { await pullAll(); startRealtime(); } toast(`☁️ Switched to "${ws}"`);
}
function stopRealtime() { if (pollTimer) { clearInterval(pollTimer); pollTimer = null; } }
function clearDate(list) {
  snap(); const now = Date.now();
  list.forEach(e => { ent[e.id] = { ...e, qty: 0, deleted: true, updatedAt: now }; mark('e', e.id); });
  renderAll(); toast('Cleared (Undo available)');
}

// ---------- Medicine tile editor ----------
let medId = null, medImg = '', fullDirty = false;
const genFull = (b, s) => norm((BRAND_PREFIX[norm(b)] || '') + s);
const okImg = s => /^data:image\/(jpeg|png|webp);base64,/.test(s || '') && s.length <= 350000 ? s : '';
function prevImg() {
  const b = $('medPrev'); b.textContent = 'No photo';
  if (medImg) { const i = new Image(); i.src = medImg; i.alt = 'Medicine photo preview'; b.textContent = ''; b.appendChild(i); }
  $('medRmImg').hidden = !medImg;
}
function openMed(id) {
  commitBuf();
  medId = id && cat[id] ? id : null;
  const c = medId ? cat[medId] : { brand: 'W-H', name: '', fullName: '', price: '', img: '' };
  $('medTitle').textContent = medId ? '📷 Edit medicine & photo' : '➕ Add new medicine tile';
  $('mBrand').value = c.brand; $('mPrice').value = c.price; $('mPromo').value = c.promoPrice || ''; $('mUntil').value = c.promoUntil || ''; $('mFrom').value = c.promoFrom || PROMO_FROM; $('mOn').checked = c.promoOn !== false; $('mShort').value = c.name; $('mFull').value = c.fullName;
  fullDirty = !!medId;
  $('mDel').hidden = !medId; $('medFile').value = ''; medImg = c.img || ''; prevImg(); $('medDlg').showModal();
}
$('medFile').addEventListener('change', ev => {
  const f = ev.target.files?.[0]; if (!f) return;
  if (!f.type.startsWith('image/') || f.size > 8 * 1024 * 1024) { toast('Choose an image under 8 MB'); return; }
  const r = new FileReader();
  r.onload = () => {
    const im = new Image();
    im.onload = () => {
      const cv = document.createElement('canvas'); cv.width = cv.height = 180;
      const x = cv.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, 180, 180);
      const s = Math.min(im.width, im.height);
      x.drawImage(im, (im.width - s) / 2, (im.height - s) / 2, s, s, 0, 0, 180, 180);
      medImg = okImg(cv.toDataURL('image/jpeg', 0.72)); prevImg(); toast('📷 Photo compressed & ready');
    };
    im.onerror = () => toast('Unsupported image file');
    im.src = r.result;
  };
  r.onerror = () => toast('Image read failed');
  r.readAsDataURL(f);
});
$('medRmImg').addEventListener('click', () => { medImg = ''; prevImg(); });
$('mSave').addEventListener('click', () => {
  const b = norm($('mBrand').value || 'GEN').slice(0, 48), short = norm($('mShort').value).slice(0, 160);
  if (!short) return toast('Enter a medicine short name');
  const full = norm($('mFull').value || genFull(b, short)).slice(0, 240), price = Math.max(0, parseFloat($('mPrice').value) || 0);
  snap();
  const id = medId || `custom_${hash(b + '|' + full)}`, prev = cat[id];
  cat[id] = { id, brand: b, name: short, fullName: full, price, promoPrice: Math.max(0, parseFloat($('mPromo').value) || 0), promoUntil: validIso($('mUntil').value) ? $('mUntil').value : '', promoFrom: validIso($('mFrom').value) ? $('mFrom').value : PROMO_FROM, promoOn: $('mOn').checked, img: okImg(medImg), clicks: prev?.clicks || 0, barcodes: prev?.barcodes || [], updatedAt: Date.now(), deleted: false };
  mark('c', id); brand = b; $('search').value = ''; renderGrid(); $('medDlg').close(); toast(`Saved ${short} under ${b}`);
});
$('mDel').addEventListener('click', () => {
  if (!medId || !cat[medId]) return;
  if (!confirm(`Remove "${cat[medId].name}" from your catalog? Past sales stay intact.`)) return;
  snap(); cat[medId] = { ...cat[medId], deleted: true, updatedAt: Date.now() };
  mark('c', medId); renderGrid(); $('medDlg').close(); toast('Medicine deleted');
});
$('addTileBtn').addEventListener('click', () => openMed(null));
const autoFull = () => { if (!fullDirty) $('mFull').value = $('mShort').value.trim() ? genFull($('mBrand').value, $('mShort').value) : ''; };
$('mBrand').addEventListener('input', autoFull);
$('mShort').addEventListener('input', autoFull);
$('mFull').addEventListener('input', () => { fullDirty = $('mFull').value.trim() !== ''; });
$('grid').addEventListener('click', ev => {
  const pen = ev.target.closest('.pen');
  if (pen) { ev.stopPropagation(); return openMed(pen.dataset.edit); }
  const t = ev.target.closest('.tile'); if (t && cat[t.dataset.id]) tapMed(cat[t.dataset.id], t);
});
$('chips').addEventListener('click', ev => { const b = ev.target.closest('.chip'); if (!b) return; brand = b.dataset.b; renderChips(); renderGrid(); });
$('search').addEventListener('input', renderGrid);
$('sortBtn').addEventListener('click', () => { sort = sort === 'FREQ' ? 'AZ' : 'FREQ'; $('sortBtn').textContent = sort === 'FREQ' ? '🔥 Most Used' : '🔤 A–Z'; renderGrid(); });
$('storeBar').addEventListener('click', ev => { const b = ev.target.closest('.store'); if (!b) return; meta.activeStore = b.dataset.s; meta.updatedAt = Date.now(); renderStores(); mark('m'); });
$('addStoreBtn').addEventListener('click', () => ask('Add working store', '', v => {
  const s = v.trim().slice(0, 120); if (!s) return; snap();
  if (!meta.storeList.includes(s)) meta.storeList.push(s);
  meta.activeStore = s; meta.updatedAt = Date.now(); renderStores(); mark('m');
}));
function rowEvents(ev) {
  const tr = ev.target.closest('tr[data-id]'); if (!tr) return;
  const id = tr.dataset.id, e = ent[id]; if (!e) return;
  if (tr.dataset.edit) return openEdit(id);
  if (ev.type === 'click') {
    const a = ev.target.closest('button')?.dataset.a;
    if (a === 'sub') updEntry(id, { qty: Math.max(0, +e.qty - 1) });
    if (a === 'add') updEntry(id, { qty: +e.qty + 1 });
    if (a === 'del') { updEntry(id, { qty: 0 }); toast('Entry removed'); }
  } else {
    const c = ev.target.classList;
    if (c.contains('t-qty')) updEntry(id, { qty: parseFloat(ev.target.value) || 0 });
    if (c.contains('t-price')) updEntry(id, { price: parseFloat(ev.target.value) || 0 });
    if (c.contains('t-name') && ev.target.value.trim()) updEntry(id, { fullName: ev.target.value });
    if (c.contains('t-place')) updEntry(id, { place: ev.target.value });
    if (c.contains('t-pct')) updEntry(id, { pct: parseFloat(ev.target.value) || 0 });
  }
}
$('todayBody').addEventListener('click', rowEvents); $('todayBody').addEventListener('change', rowEvents);
$('ledBody').addEventListener('click', rowEvents); $('ledBody').addEventListener('change', rowEvents);
$('undoBtn').addEventListener('click', () => { commitBuf(); doUndo(); });
$('redoBtn').addEventListener('click', doRedo);
$('prevDay').addEventListener('click', () => shiftDay(-1)); $('nextDay').addEventListener('click', () => shiftDay(1));
$('dateInput').addEventListener('change', ev => { if (ev.target.value) { commitBuf(); date = ev.target.value; renderToday(); } });
document.querySelectorAll('.nav button').forEach(b => b.addEventListener('click', () => switchTab(b.dataset.tab)));
$('rcUndo').addEventListener('click', () => { if (buf) { discardBuf(); toast('Tap cancelled'); } else doUndo(); });
$('rcMinus').addEventListener('click', () => { if (!buf) return; buf.qty--; if (buf.qty <= 0) { discardBuf(); toast('Tap cancelled'); } else { paintBanner(); startCountdown(); } });
$('rcPlus').addEventListener('click', () => { if (!buf) return; buf.qty++; paintBanner(); startCountdown(); });
$('rcOk').addEventListener('click', commitBuf);
$('rcEdit').addEventListener('click', () => { if (!buf) return; const { med, qty, date: d, place } = buf; clearTimeout(bufTimer); buf = null; paintBanner(); openEdit(addQty(med, qty, d, place)); });
$('waDay').addEventListener('click', () => { commitBuf(); wa(waText([date])); });
$('waAll').addEventListener('click', () => { commitBuf(); wa(waText(dates())); });
$('clearDay').addEventListener('click', () => { commitBuf(); const l = entOn(date); if (!l.length) return toast('No entries on this date'); if (confirm(`Remove all ${l.length} entries for ${dd(date)}? (Undo is available)`)) clearDate(l); });
$('ledDate').addEventListener('change', ev => { ledF = ev.target.value; renderLedger(); });
$('pctInput').addEventListener('change', ev => { snap(); meta.globalCommission = Math.min(100, Math.max(0, parseFloat(ev.target.value) || 0)); meta.updatedAt = Date.now(); mark('m'); renderAll(); toast(`New entries will use ${meta.globalCommission}%`); });
$('tsvBtn').addEventListener('click', () => { const t = report('\t'); t.trim() ? copyText(t, '📋 Formatted TSV copied!') : toast('No data to copy'); });
$('csvBtn').addEventListener('click', () => { const t = report(','); t.trim() ? download(`VYSAKH-SALES-${dd(date)}.csv`, t, 'text/csv;charset=utf-8;') : toast('No data to export'); });
$('sentInput').addEventListener('change', ev => { snap(); meta.reportSentUpTo = ev.target.value; meta.updatedAt = Date.now(); mark('m'); renderHistory(); });
$('recvInput').addEventListener('change', ev => { snap(); meta.amountReceived = Math.max(0, parseFloat(ev.target.value) || 0); meta.updatedAt = Date.now(); mark('m'); renderHistory(); });
$('histList').addEventListener('click', ev => {
  const o = ev.target.closest('[data-open]'), w = ev.target.closest('[data-wa]');
  if (o) { date = o.dataset.open; switchTab('entries'); }
  if (w) wa(waText([w.dataset.wa]));
});
$('wsBtn').addEventListener('click', () => switchWs($('wsInput').value));
$('syncBtn').addEventListener('click', async () => {
  if (!ready) return toast('⚠️ Cloud unavailable — saved locally');
  Object.keys(ent).forEach(k => queue.add('e:' + k));
  Object.values(cat).filter(c => c.updatedAt > 0).forEach(c => queue.add('c:' + c.id));
  queue.add('m:');
  await flush();
  await pullAll();
  toast('☁️ Synced');
});
$('cloudBtn').addEventListener('click', () => { switchTab('history'); });
$('jsonBtn').addEventListener('click', () => download(`VYSAKH-BACKUP-${ws}-${dd(date)}.json`, JSON.stringify({ app: 'VYSAKH Master Sales Tracker', schemaVersion: SCHEMA, workspaceId: ws, exportedAt: new Date().toISOString(), catalogMap: cat, entriesMap: ent, metaState: meta }, null, 2), 'application/json'));
$('resetBtn').addEventListener('click', () => { commitBuf(); const l = activeEnt(); if (!l.length) return toast('Ledger is already clean'); if (confirm(`Soft-delete all ${l.length} sales in "${ws}"? Catalog is kept; Undo is available.`)) { meta.storeNames = {}; clearDate(l); } });
window.addEventListener('online', () => { setCloud('sync', 'Reconnecting...'); flush(); pullAll(); });
window.addEventListener('offline', () => setCloud('off', 'Offline (local queue)'));
window.addEventListener('pagehide', () => { commitBuf(); saveNow(); });
document.addEventListener('visibilitychange', () => { if (document.hidden) { commitBuf(); saveNow(); } else if (ready) { pullAll(); } });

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
  if (n) toast(`Catalog updated (${n} products)`);
}

// ---------- Promo & price list ----------
const pFromVal = () => validIso($('pFrom').value) ? $('pFrom').value : PROMO_FROM;
const pUntilVal = () => validIso($('pUntil').value) ? $('pUntil').value : PROMO_UNTIL;
function renderPromo() {
  const list = Object.values(cat).filter(c => !c.deleted).sort((a, b) => (a.brand + a.name).localeCompare(b.brand + b.name));
  $('pBody').innerHTML = list.map(c => {
    const on = c.promoOn !== false && +c.promoPrice > 0;
    const off = +c.promoPrice > 0 && +c.price > 0 ? Math.round((1 - c.promoPrice / c.price) * 100) + '%' : '';
    return `<tr data-id="${esc(c.id)}"><td><span class="gn">[${esc(c.brand)}]</span> ${esc(c.name)}</td>
    <td><input class="p-orig" type="number" step="0.01" min="0" value="${m2(c.price)}" style="width:86px;text-align:right"></td>
    <td style="text-align:center"><input class="p-on" type="checkbox" ${on ? 'checked' : ''} style="width:20px;height:20px;min-height:0;padding:0"></td>
    <td><input class="p-promo" type="number" step="0.01" min="0" value="${+c.promoPrice > 0 ? m2(c.promoPrice) : ''}" style="width:86px;text-align:right"></td>
    <td class="num">${off}</td></tr>`;
  }).join('');
}
function pEdit(id, u) {
  const c = cat[id]; if (!c) return;
  snap(); Object.assign(c, u, { updatedAt: Date.now() }); mark('c', id); renderGrid(); renderPromo();
}
$('pBody').addEventListener('change', ev => {
  const tr = ev.target.closest('tr[data-id]'); if (!tr) return;
  const id = tr.dataset.id, t = ev.target;
  if (t.classList.contains('p-orig')) pEdit(id, { price: Math.max(0, parseFloat(t.value) || 0) });
  if (t.classList.contains('p-promo')) pEdit(id, { promoPrice: Math.max(0, parseFloat(t.value) || 0), promoOn: true, promoFrom: pFromVal(), promoUntil: pUntilVal() });
  if (t.classList.contains('p-on')) pEdit(id, { promoOn: t.checked, promoFrom: pFromVal(), promoUntil: pUntilVal() });
});
$('promoBtn').addEventListener('click', () => {
  commitBuf();
  if (!$('pFrom').value) $('pFrom').value = PROMO_FROM;
  if (!$('pUntil').value) $('pUntil').value = PROMO_UNTIL;
  renderPromo(); $('promoDlg').showModal();
});
$('pApply').addEventListener('click', () => {
  snap(); const now = Date.now();
  Object.values(cat).forEach(c => { if (!c.deleted && +c.promoPrice > 0) { c.promoFrom = pFromVal(); c.promoUntil = pUntilVal(); c.updatedAt = now; mark('c', c.id); } });
  renderGrid(); renderPromo(); toast('Promo dates applied to all promos');
});
$('pPax').addEventListener('click', () => {
  snap(); const now = Date.now();
  Object.values(cat).forEach(c => {
    if (c.brand === 'PAX' && !c.deleted && +c.price > 0) {
      Object.assign(c, { promoPrice: Math.round(c.price * 65) / 100, promoOn: true, promoFrom: pFromVal(), promoUntil: pUntilVal(), updatedAt: now });
      mark('c', c.id);
    }
  });
  renderGrid(); renderPromo(); toast('PAXAS 35% promo applied to all');
});

// ---------- Init ----------
(async function init() {
  try { deviceId = localStorage.getItem('vysakh_master_device_id') || ''; } catch (e) { }
  if (!deviceId) { deviceId = 'dev_' + (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2, 10)); try { localStorage.setItem('vysakh_master_device_id', deviceId); } catch (e) { } }
  try { ws = cleanWs(localStorage.getItem('vysakh_ws') || ws); } catch (e) { }
  await loadLocal(); migrateCatalog(); seed();
  renderChips(); renderStores(); renderAll(); updUR();
  if (!navigator.onLine) setCloud('off', 'Offline (local queue)');
  initCloud();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(e => console.warn('SW not registered', e));
})();
