/* PDF Quick Sign — open/share a PDF, place saved signatures and text, export PDF or JPEG.
   Everything stays on the phone: signatures in localStorage, documents in IndexedDB. */
(() => {
  'use strict';

  pdfjsLib.GlobalWorkerOptions.workerSrc = 'vendor/pdf.worker.min.js';
  const SIG_KEY = 'qs.signature';        // v1: single signature (migrated)
  const SIGS_KEY = 'qs.signatures';      // [{ id, name, src }]
  const SIG_TRASH_KEY = 'qs.sigTrash';   // [{ id, name, src, deletedAt }]
  const SHARE_CACHE = 'quicksign-shared';
  const TRASH_DAYS = 30;
  const BASELINE = 0.8465; // baseline position (fraction of font size) for line-height:1 Helvetica/Arial
  const $ = (id) => document.getElementById(id);

  // ---------- state ----------
  let pdfBytes = null;      // original file bytes (Uint8Array)
  let fileName = 'document.pdf';
  let docId = null;         // id of the saved document being edited
  let pages = [];           // { el, layer, w, h, pdfPage }  w/h = page size in PDF points, as displayed
  let items = [];           // { id, page, type, x, y, w, h, src, ratio, text, fs, el }
  let selected = null;
  let nextId = 1;
  let exportFiles = [];
  let editorScroll = 0;
  let inks = [];            // freehand strokes: { page, color, w, pts: [[x, y], ...] }  (PDF points, as displayed)
  let drawMode = false;
  let penColor = '#000000', penWidth = 2.5;
  let docInbox = null;      // { id, subject, from } when the open document came from the Inbox
  let docSign = null;       // { dep, key, who, name, by, title, step, of } when opened from a signing link
  let docSigners = [];      // [{ key, name, email }] the signers set on this document in the app, in order
  let signedHere = [];      // keys of signers who signed in person on this phone (2026-12-26)
  // Watermark and page numbers: settings on the document, drawn only when exporting, so
  // they can be changed or removed any time. { wm: {text,color,opacity,size,diagonal}, pn: {pos,fmt,start} }
  let settings = { wm: null, pn: null };

  // ---------- small helpers ----------
  const currentScreen = () => { const s = document.querySelector('.screen:not([hidden])'); return s ? s.id : 'home'; };
  function show(id) {
    for (const s of document.querySelectorAll('.screen')) s.hidden = s.id !== id;
    window.scrollTo(0, 0);
    // Phone Back button: keep one history entry while away from home.
    if (id !== 'home' && !history.state) history.pushState({ qs: 1 }, '');
    if (id === 'home') { refreshHome(); if (history.state) history.back(); }
  }
  // action: { label, fn } adds one button to the message (Undo).
  const toast = (msg, ms = 2500, action) => {
    const t = $('toast'); t.textContent = msg; t.hidden = false;
    if (action) {
      const b = document.createElement('button'); b.className = 'toast-act'; b.textContent = action.label;
      b.onclick = () => { clearTimeout(toast._t); t.hidden = true; action.fn(); };
      t.append(b);
    }
    clearTimeout(toast._t); toast._t = setTimeout(() => { t.hidden = true; }, ms);
  };
  const busy = (msg) => { $('busyMsg').textContent = msg || 'Working…'; $('busy').hidden = !msg; };
  const baseName = () => fileName.replace(/\.pdf$/i, '') || 'document';
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const loadImg = (src) => new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = src; });
  const today = () => { const d = new Date(); return `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}/${d.getFullYear()}`; };
  const when = (t) => new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const btn = (label, fn, cls) => { const b = el('button', cls, label); b.onclick = fn; return b; };
  // The internal API tools.js uses (page tools, OCR, scanning, QR...). Filled in at the end.
  const QS = window.QS = { hooks: {} };
  // Scan reports (2026-12-08) were sent to the BlueKeys error log while his scans were
  // being debugged. Turned off 2026-12-26: Quick Sign is shared with other people now, and
  // nothing about them may reach his data. A failed share or scan shows its code on screen.
  QS.report = () => {};
  QS.startSearch = location.search;

  // ---------- storage: signatures ----------
  const readJSON = (k) => { try { const r = localStorage.getItem(k); return r ? JSON.parse(r) : null; } catch (e) { return null; } };
  const writeJSON = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { return false; } };
  function getSigs() {
    const list = readJSON(SIGS_KEY);
    if (list) return list;
    try {
      const old = localStorage.getItem(SIG_KEY);
      if (old) {
        const l = [{ id: 's' + Date.now(), name: 'My signature', src: old }];
        writeJSON(SIGS_KEY, l); localStorage.removeItem(SIG_KEY);
        return l;
      }
    } catch (e) { /* storage unavailable */ }
    return [];
  }
  const saveSigs = (l) => writeJSON(SIGS_KEY, l);
  const getSigTrash = () => readJSON(SIG_TRASH_KEY) || [];
  const saveSigTrash = (l) => writeJSON(SIG_TRASH_KEY, l);

  // ---------- Inbox connection (Apps Script web app in your Gmail) ----------
  const INBOX_KEY = 'qs.inbox';
  const getInbox = () => readJSON(INBOX_KEY);
  const toB64 = (u8) => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); };
  const fromB64 = (b) => { const s = atob(b); const u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u; };
  // Two kinds of connection (2026-12-26): { url, token } is a Gmail Apps Script (his own
  // setup, unchanged); { method: 'google', email } is Gmail through Google sign-in, answered
  // by gmail.js on this phone, for anyone he shares Quick Sign with.
  const viaGmail = (cfg) => !!(cfg && cfg.method === 'google');
  async function api(action, params = {}, cfg = getInbox()) {
    if (!cfg) throw new Error('Inbox not connected');
    if (viaGmail(cfg)) return QS.gmail.call(action, params);
    const q = new URLSearchParams({ action, token: cfg.token, ...params });
    const res = await fetch(cfg.url + '?' + q.toString());
    const j = await res.json();
    if (!j.ok) throw new Error(j.error || 'Inbox error');
    return j;
  }
  async function apiPost(body) {
    const cfg = getInbox();
    if (!cfg) throw new Error('Inbox not connected');
    if (viaGmail(cfg)) return QS.gmail.call(body.action, body);
    const res = await fetch(cfg.url, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ ...body, token: cfg.token }) });
    const j = await res.json();
    if (!j.ok) throw new Error(j.error || 'Inbox error');
    return j;
  }
  const shortFrom = (f) => (f || '').replace(/<.*>/, '').replace(/"/g, '').trim() || f || '';

  // Dismissed (2026-12-08, his ask: "a way to dismiss the waiting for you docs if needed").
  // Kept on this phone only: Gmail and the email are not touched, and nothing is sent.
  // A dismissed PDF leaves Waiting for you, the Inbox count and the Inbox list, and can be
  // brought back from the Inbox screen. Once Gmail no longer lists it (older than the
  // script's 60 days, or completed), its id is forgotten.
  const HIDDEN_KEY = 'qs.inboxHidden';
  const getHidden = () => readJSON(HIDDEN_KEY) || [];
  const isHidden = (id) => getHidden().some((h) => h.id === id);
  let inboxItems = null; // the last list Gmail answered with

  // ---------- storage: documents (IndexedDB) ----------
  const DB = (() => {
    let p;
    const open = () => p || (p = new Promise((res, rej) => {
      const r = indexedDB.open('quicksign', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('docs', { keyPath: 'id' });
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    }));
    const run = async (mode, fn) => {
      const db = await open();
      return new Promise((res, rej) => {
        const t = db.transaction('docs', mode);
        const req = fn(t.objectStore('docs'));
        t.oncomplete = () => res(req ? req.result : undefined);
        t.onerror = () => rej(t.error);
      });
    };
    return {
      get: (id) => run('readonly', (s) => s.get(id)),
      all: () => run('readonly', (s) => s.getAll()),
      put: (d) => run('readwrite', (s) => s.put(d)),
      del: (id) => run('readwrite', (s) => s.delete(id))
    };
  })();
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});

  const serial = (it) => ({ page: it.page, type: it.type, sigId: it.sigId, x: it.x, y: it.y, w: it.w, h: it.h, src: it.src, ratio: it.ratio, text: it.text, fs: it.fs, kind: it.kind, color: it.color, dir: it.dir, field: it.field, who: it.who, locked: it.locked });
  let saveTimer = null;
  const scheduleSave = () => { clearTimeout(saveTimer); saveTimer = setTimeout(saveNow, 400); };
  async function saveNow(extra) {
    clearTimeout(saveTimer);
    if (!docId) return;
    try {
      const d = await DB.get(docId);
      if (!d) return;
      d.items = items.map(serial); d.inks = inks; d.updated = Date.now();
      d.wm = settings.wm || null; d.pn = settings.pn || null;
      if (extra) Object.assign(d, extra);
      await DB.put(d);
    } catch (e) { console.error(e); }
  }
  document.addEventListener('visibilitychange', () => { if (document.hidden) saveNow(); });

  async function purgeTrash() {
    const cutoff = Date.now() - TRASH_DAYS * 864e5;
    saveSigTrash(getSigTrash().filter((s) => s.deletedAt > cutoff));
    try { for (const d of await DB.all()) if (d.deletedAt && d.deletedAt < cutoff) await DB.del(d.id); } catch (e) { /* ignore */ }
  }

  // ---------- home ----------
  function sigCard(s, withActions) {
    const card = el(withActions ? 'div' : 'button', 'sig-card');
    const im = el('img'); im.src = s.src; im.alt = s.name;
    card.append(el('div', 'name', s.name), im);
    if (withActions) {
      const acts = el('div', 'acts');
      acts.append(
        btn('Redraw', () => openPad(s.id, 'sigList')),
        btn('Rename', () => {
          const t = prompt('Name:', s.name); if (!t || !t.trim()) return;
          const l = getSigs(); const x = l.find((y) => y.id === s.id); if (x) { x.name = t.trim(); saveSigs(l); refreshSigLists(); }
        }),
        btn('Delete', () => {
          const l = getSigs(); const x = l.find((y) => y.id === s.id); if (!x) return;
          saveSigs(l.filter((y) => y.id !== s.id));
          saveSigTrash([{ ...x, deletedAt: Date.now() }, ...getSigTrash()]);
          refreshSigLists(); toast(`"${x.name}" moved to Trash`);
        }, 'danger')
      );
      card.append(acts);
    }
    return card;
  }

  // Simple line icons (SVG) used on the home screen
  const ICONS = {
    file: '<svg viewBox="0 0 24 24"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/></svg>',
    trash: '<svg viewBox="0 0 24 24"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3"/></svg>',
    mail: '<svg viewBox="0 0 24 24"><path d="M4 6h16v12H4z"/><path d="m4 7 8 6 8-6"/></svg>',
    x: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg>'
  };
  const icon = (name, cls = 'ic') => { const s = el('span', cls); s.innerHTML = ICONS[name]; return s; };
  let showAllRecent = false;

  function refreshSigLists() {
    const sigs = getSigs();
    const list = $('sigItems'); list.innerHTML = '';
    if (!sigs.length) list.append(el('p', 'muted center', 'No signatures yet.'));
    sigs.forEach((s) => list.append(sigCard(s, true)));
    $('sigSub').textContent = sigs.length ? `${sigs.length} saved` : 'Add one';
  }

  function docRow(d) {
    const row = el('div', 'drow');
    const main = el('button', 'row-main');
    const text = el('span', 'row-text');
    const meta = el('small');
    let pill;
    if (d.completed) pill = el('span', 'pill green', 'Sent back');
    else if (d.exported) pill = el('span', 'pill gray', 'Exported');
    else pill = el('span', 'pill blue', 'Draft');
    meta.append(pill, document.createTextNode(' ' + when(d.updated)));
    text.append(el('b', null, d.name.replace(/\.pdf$/i, '')), meta);
    main.append(icon('file', 'row-ic'), text);
    main.onclick = () => resumeDoc(d.id);
    const del = el('button', 'row-del'); del.innerHTML = ICONS.trash;
    del.setAttribute('aria-label', 'Move to Trash');
    del.onclick = async () => { d.deletedAt = Date.now(); await DB.put(d); toast('Moved to Trash'); refreshHome(); };
    row.append(main, del);
    return row;
  }

  async function refreshHome() {
    refreshSigLists();
    let docs = [];
    try { docs = await DB.all(); } catch (e) { /* ignore */ }
    const live = docs.filter((d) => !d.deletedAt && !d.template).sort((a, b) => b.updated - a.updated);
    refreshTemplates(docs.filter((d) => d.template && !d.deletedAt));
    const trashCount = docs.filter((d) => d.deletedAt).length + getSigTrash().length;
    const box = $('recentList'); box.innerHTML = '';
    $('recentWrap').hidden = !live.length;
    const shown = showAllRecent ? live : live.slice(0, 5);
    shown.forEach((d) => box.append(docRow(d)));
    $('recentMore').hidden = live.length <= 5;
    $('recentMore').textContent = showAllRecent ? 'Show less' : `Show all (${live.length})`;
    $('trashCount').hidden = !trashCount;
    $('trashCount').textContent = trashCount;
    $('emptyHome').hidden = !!live.length;
    refreshInboxCount();
    refreshOut(live);
  }
  $('recentMore').onclick = () => { showAllRecent = !showAllRecent; refreshHome(); };

  async function refreshInboxCount() {
    const sub = $('inboxSub'), badge = $('inboxBadge'), wrap = $('waitingWrap');
    if (!getInbox()) { sub.textContent = 'Connect'; badge.hidden = true; wrap.hidden = true; return; }
    try {
      const { items } = await api('list');
      gotInboxItems(items);
      renderWaiting();
    } catch (e) { sub.textContent = 'Offline'; }
  }
  function gotInboxItems(items) {
    inboxItems = items;
    // forget dismissed PDFs Gmail no longer lists
    const ids = new Set(items.map((it) => it.id));
    const kept = getHidden().filter((h) => ids.has(h.id));
    if (kept.length !== getHidden().length) writeJSON(HIDDEN_KEY, kept);
  }
  function renderWaiting() {
    const sub = $('inboxSub'), badge = $('inboxBadge'), wrap = $('waitingWrap'), list = $('waitingList');
    if (!inboxItems) return;
    const items = inboxItems.filter((it) => !isHidden(it.id));
    sub.textContent = items.length ? `${items.length} waiting` : 'All caught up';
    badge.hidden = !items.length; badge.textContent = items.length;
    list.innerHTML = '';
    wrap.hidden = !items.length;
    for (const it of items.slice(0, 5)) {
      const row = el('div', 'drow');
      const main = el('button', 'row-main');
      const text = el('span', 'row-text');
      const meta = el('small');
      meta.append(el('span', 'pill orange', 'Needs signature'), document.createTextNode(' From ' + shortFrom(it.from)));
      text.append(el('b', null, itemTitle(it)), meta);
      main.append(icon('mail', 'row-ic orange'), text);
      main.onclick = () => openInboxItem(it);
      row.append(main, dismissButton(it));
      list.append(row);
    }
  }
  const itemTitle = (it) => (it.subject || it.name || '').replace(/^\s*QuickSign:\s*/i, '');
  function dismissButton(it) {
    const x = el('button', 'row-del');
    x.innerHTML = ICONS.x;
    x.setAttribute('aria-label', 'Dismiss ' + itemTitle(it));
    x.onclick = (e) => { e.stopPropagation(); dismissItem(it); };
    return x;
  }
  function dismissItem(it) {
    const l = getHidden().filter((h) => h.id !== it.id);
    l.push({ id: it.id, at: Date.now() });
    writeJSON(HIDDEN_KEY, l.slice(-400));
    inboxChanged();
    toast('Dismissed on this phone', 6000, { label: 'Undo', fn: () => restoreItem(it.id) });
  }
  function restoreItem(id) {
    writeJSON(HIDDEN_KEY, getHidden().filter((h) => h.id !== id));
    inboxChanged();
    toast('Back in Waiting for you');
  }
  function inboxChanged() {
    renderWaiting();
    if (!$('inbox').hidden) renderInboxList();
  }

  // ---------- Inbox screens ----------
  let showDismissed = false;
  async function refreshInboxList() {
    const box = $('inboxList'); box.innerHTML = '';
    box.append(el('p', 'muted center', 'Checking your email…'));
    try {
      const { items } = await api('list');
      gotInboxItems(items);
      renderInboxList();
      renderWaiting();
    } catch (e) {
      box.innerHTML = '';
      if (e && e.signIn && QS.google) {
        box.append(el('p', 'muted center', 'Google wants you to sign in again to read your Inbox.'),
          btn('Sign in with Google', () => QS.google.signIn({ then: 'inbox', silent: true }), 'primary wide'));
        return;
      }
      box.append(el('p', 'muted center', 'Could not reach your Inbox: ' + e.message));
    }
  }
  function inboxCard(it, hidden) {
    const card = el('div', 'sig-card inbox-item inbox-row' + (hidden ? ' dismissed' : ''));
    const pick = el('button', 'inbox-pick');
    pick.append(el('div', 'name', '📄 ' + it.name), el('div', 'meta', it.subject), el('div', 'meta', `From ${shortFrom(it.from)} · ${when(it.date)}`));
    pick.onclick = () => openInboxItem(it);
    card.append(pick);
    if (hidden) card.append(btn('Bring back', () => restoreItem(it.id), 'ghost small bring-back'));
    else card.append(dismissButton(it));
    return card;
  }
  function renderInboxList() {
    const box = $('inboxList'); box.innerHTML = '';
    if (!inboxItems) return;
    const shown = inboxItems.filter((it) => !isHidden(it.id));
    const hidden = inboxItems.filter((it) => isHidden(it.id));
    if (!shown.length) box.append(el('p', 'muted center', hidden.length ? 'Nothing waiting to be signed. The ones you dismissed are below.' : 'Nothing waiting to be signed.'));
    shown.forEach((it) => box.append(inboxCard(it, false)));
    if (hidden.length) {
      box.append(btn(showDismissed ? 'Hide dismissed' : `Show dismissed (${hidden.length})`, () => { showDismissed = !showDismissed; renderInboxList(); }, 'ghost small dismissed-toggle'));
      if (showDismissed) hidden.forEach((it) => box.append(inboxCard(it, true)));
    }
  }

  async function openInboxItem(it) {
    // Keep going on a document you already started from this email.
    try {
      const existing = (await DB.all()).find((d) => d.inbox && d.inbox.id === it.id && !d.deletedAt);
      if (existing) { resumeDoc(existing.id); return; }
    } catch (e) { /* ignore */ }
    busy('Downloading…');
    try {
      const j = await api('get', { id: it.id });
      busy('');
      await openPdf(fromB64(j.data), j.name, null, { id: it.id, subject: j.subject, from: j.from, note: String(j.note || it.note || '').slice(0, 2000) });
    } catch (e) { busy(''); toast('Could not download: ' + e.message, 4000); }
  }

  function openConnect(token) {
    const cfg = getInbox() || {};
    $('cUrl').value = cfg.url || '';
    $('cToken').value = token || cfg.token || '';
    $('cRemove').hidden = !getInbox();
    show('connect');
  }

  // Not connected: Settings offers Sign in with Google (and the script). A script
  // connection's settings are the connect screen; a Google one's are in Settings.
  const inboxSetup = () => { if (QS.hooks.openSettings && (!getInbox() || viaGmail(getInbox()))) QS.hooks.openSettings(); else openConnect(); };
  $('inboxBtn').onclick = () => { if (!getInbox()) { inboxSetup(); return; } show('inbox'); refreshInboxList(); };
  $('inboxBack').onclick = () => show('home');
  $('inboxRefresh').onclick = refreshInboxList;
  $('inboxSettings').onclick = inboxSetup;
  $('connectBack').onclick = () => show('home');
  $('cSave').onclick = async () => {
    const url = $('cUrl').value.trim(), token = $('cToken').value.trim();
    if (!/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(url)) { toast('Wrong link. Paste the Web app URL: it starts with https://script.google.com/macros/s/ and ends in /exec', 5000); return; }
    if (!token) { toast('Key is missing — open the link from your setup email'); return; }
    busy('Connecting…');
    try {
      const j = await api('ping', {}, { url, token });
      writeJSON(INBOX_KEY, { url, token, email: j.email || '' });
      busy(''); toast('Inbox connected: ' + j.email, 3500);
      show('inbox'); refreshInboxList();
    } catch (e) { busy(''); toast('Could not connect: ' + e.message, 4000); }
  };
  $('cRemove').onclick = () => {
    if (!confirm('Disconnect the Inbox on this phone?')) return;
    try { localStorage.removeItem(INBOX_KEY); } catch (e) { /* ignore */ }
    toast('Inbox disconnected'); show('home');
  };

  // ---------- trash ----------
  async function refreshTrash() {
    const box = $('trashList'); box.innerHTML = '';
    let docs = [];
    try { docs = (await DB.all()).filter((d) => d.deletedAt).sort((a, b) => b.deletedAt - a.deletedAt); } catch (e) { /* ignore */ }
    const sigs = getSigTrash();
    if (!docs.length && !sigs.length) { box.append(el('p', 'muted center', 'Trash is empty.')); $('emptyTrash').hidden = true; return; }
    $('emptyTrash').hidden = false;
    for (const d of docs) {
      const card = el('div', 'sig-card');
      card.append(el('div', 'name', '📄 ' + d.name), el('div', 'muted small', `Deleted ${when(d.deletedAt)}`));
      const acts = el('div', 'acts');
      acts.append(
        btn('Restore', async () => { delete d.deletedAt; d.updated = Date.now(); await DB.put(d); toast('Restored'); refreshTrash(); }),
        btn('Delete forever', async () => { if (!confirm(`Permanently delete "${d.name}"?`)) return; await DB.del(d.id); refreshTrash(); }, 'danger')
      );
      card.append(acts); box.append(card);
    }
    for (const s of sigs) {
      const card = el('div', 'sig-card');
      const im = el('img'); im.src = s.src; im.alt = s.name;
      card.append(el('div', 'name', '✍️ ' + s.name), im, el('div', 'muted small', `Deleted ${when(s.deletedAt)}`));
      const acts = el('div', 'acts');
      acts.append(
        btn('Restore', () => {
          saveSigTrash(getSigTrash().filter((x) => x.id !== s.id));
          const { deletedAt, ...rest } = s; saveSigs([...getSigs(), rest]); toast('Restored'); refreshTrash();
        }),
        btn('Delete forever', () => { if (!confirm(`Permanently delete "${s.name}"?`)) return; saveSigTrash(getSigTrash().filter((x) => x.id !== s.id)); refreshTrash(); }, 'danger')
      );
      card.append(acts); box.append(card);
    }
  }
  $('trashBtn').onclick = () => { show('trash'); refreshTrash(); };
  $('trashBack').onclick = () => show('home');
  $('emptyTrash').onclick = async () => {
    if (!confirm('Permanently delete everything in Trash?')) return;
    try { for (const d of await DB.all()) if (d.deletedAt) await DB.del(d.id); } catch (e) { /* ignore */ }
    saveSigTrash([]); refreshTrash();
  };

  $('openBtn').onclick = () => $('fileInput').click();
  // pickingScan: the picker was opened by "Open your scan" (a scan saved to Downloads), so a
  // file named like a scan gets the scan look too.
  let pickingScan = false;
  $('fileInput').onchange = async (e) => {
    const f = e.target.files[0]; e.target.value = '';
    const scan = pickingScan && f && /^Scan \d{4}-\d{2}-\d{2}/.test(f.name);
    pickingScan = false;
    if (!f) return;
    await openPdf(new Uint8Array(await f.arrayBuffer()), f.name);
    if (scan) { QS.report('scan-opened-from-downloads', { bytes: f.size }); if (QS.hooks.scanArrived) await QS.hooks.scanArrived(); }
  };
  $('sigListBtn').onclick = () => { refreshSigLists(); show('sigList'); };
  $('listBack').onclick = () => show('home');
  $('addSigBtn').onclick = () => openPad(null, 'sigList');

  // ---------- signature pad ----------
  const pad = $('pad');
  let padCtx = null, drawing = false, padDirty = false;
  let padEditId = null, padReturn = 'sigList', padReplace = null;

  function setupPad() {
    const dpr = window.devicePixelRatio || 1;
    pad.width = pad.clientWidth * dpr;
    pad.height = pad.clientHeight * dpr;
    padCtx = pad.getContext('2d');
    padCtx.lineCap = 'round'; padCtx.lineJoin = 'round';
    padCtx.lineWidth = 3 * dpr; padCtx.strokeStyle = '#111';
    padCtx.clearRect(0, 0, pad.width, pad.height);
    padDirty = false;
  }
  const padPt = (e) => { const r = pad.getBoundingClientRect(); return [(e.clientX - r.left) * pad.width / r.width, (e.clientY - r.top) * pad.height / r.height]; };
  pad.addEventListener('pointerdown', (e) => { if (padMode === 'type') return; drawing = true; pad.setPointerCapture(e.pointerId); const [x, y] = padPt(e); padCtx.beginPath(); padCtx.moveTo(x, y); padCtx.lineTo(x + 0.1, y + 0.1); padCtx.stroke(); padDirty = true; });
  pad.addEventListener('pointermove', (e) => { if (!drawing) return; const [x, y] = padPt(e); padCtx.lineTo(x, y); padCtx.stroke(); });
  const endDraw = () => { drawing = false; };
  pad.addEventListener('pointerup', endDraw); pad.addEventListener('pointercancel', endDraw);

  // Type it (2026-12-28, his words: "the option to pick from different fonts for your name
  // pre-filled signature like DocuSign"): the name is filled in (the signer's own on a signing
  // link or in person, yours otherwise; initials for an initials field), and each style is
  // drawn into the same box as a picture, so saving, placing and signing work exactly as for a
  // drawn one. Free fonts, served from this site (fonts/README.md).
  const SIG_FONTS = [
    { id: 'dancing', family: 'QS Dancing Script', weight: 600, scale: 1 },
    { id: 'vibes', family: 'QS Great Vibes', weight: 400, scale: 1.15 },
    { id: 'apple', family: 'QS Homemade Apple', weight: 400, scale: 0.75 },
    { id: 'caveat', family: 'QS Caveat', weight: 500, scale: 1.1 },
    { id: 'sacramento', family: 'QS Sacramento', weight: 400, scale: 1.2 }
  ];
  let padMode = 'draw', typeFont = readJSON('qs.typeFont') || SIG_FONTS[0].id, typeSeq = 0;
  const initialsOf = (name) => { const w = String(name || '').trim().split(/\s+/).filter(Boolean); return (w.length > 1 ? w[0][0] + w[w.length - 1][0] : (w[0] || '').slice(0, 1)).toUpperCase(); };
  function typedDefault() {
    const who = inPerson ? inPerson.name : docSign ? docSign.name : (readJSON('qs.myName', '') || '');
    return padKind === 'initials' ? initialsOf(who) : String(who || '').trim();
  }
  const fontOf = (id) => SIG_FONTS.find((f) => f.id === id) || SIG_FONTS[0];
  const fontCss = (f, size) => `${f.weight} ${size}px "${f.family}"`;
  function renderTypeFonts() {
    const box = $('typeFonts'); box.innerHTML = '';
    const text = $('typeName').value.trim() || (padKind === 'initials' ? 'AB' : 'Your name');
    SIG_FONTS.forEach((f) => {
      const b = el('button', 'type-font' + (f.id === typeFont ? ' on' : ''));
      b.type = 'button'; b.dataset.font = f.id; b.setAttribute('role', 'radio'); b.setAttribute('aria-checked', String(f.id === typeFont));
      b.setAttribute('aria-label', 'Style ' + f.family.replace(/^QS /, ''));
      b.style.fontFamily = `"${f.family}", cursive`; b.style.fontWeight = String(f.weight);
      b.textContent = text;
      b.onclick = () => { typeFont = f.id; writeJSON('qs.typeFont', f.id); renderTypeFonts(); drawTyped(); };
      box.append(b);
    });
    fitChips();
    // The fonts arrive over the network the first time: fit again once they are in.
    Promise.all(SIG_FONTS.map((f) => document.fonts.load(fontCss(f, 24), text).catch(() => null))).then(fitChips);
  }
  // Each sample shrinks until it fits its button (some styles run much wider than others).
  function fitChips() {
    $('typeFonts').querySelectorAll('.type-font').forEach((b) => {
      let size = Math.round(24 * fontOf(b.dataset.font).scale); b.style.fontSize = size + 'px';
      while (size > 12 && b.scrollWidth > b.clientWidth) { size -= 1; b.style.fontSize = size + 'px'; }
    });
  }
  async function drawTyped() {
    const seq = ++typeSeq;
    const f = fontOf(typeFont), text = $('typeName').value.trim();
    try { await document.fonts.load(fontCss(f, 40), text || 'A'); } catch (e) { /* drawn in the fallback below */ }
    if (seq !== typeSeq || padMode !== 'type') return;
    setupPad();
    if (!text) return;
    let size = pad.height * 0.48 * f.scale;
    padCtx.fillStyle = '#111'; padCtx.textAlign = 'center'; padCtx.textBaseline = 'middle';
    padCtx.font = fontCss(f, size) + ', cursive';
    const w = padCtx.measureText(text).width, max = pad.width * 0.9;
    if (w > max) { size = size * max / w; padCtx.font = fontCss(f, size) + ', cursive'; }
    padCtx.fillText(text, pad.width / 2, pad.height / 2);
    padDirty = true;
  }
  function setPadMode(mode) {
    padMode = mode === 'type' ? 'type' : 'draw';
    writeJSON('qs.padMode', padMode);
    [['padModeDraw', 'draw'], ['padModeType', 'type']].forEach(([id, m]) => { $(id).classList.toggle('on', padMode === m); $(id).setAttribute('aria-selected', String(padMode === m)); });
    $('typePanel').hidden = padMode !== 'type';
    $('padUpload').hidden = padMode === 'type';
    $('padClear').hidden = padMode === 'type';
    $('padHint').textContent = padMode === 'type' ? (padKind === 'initials' ? 'Your initials, in the style you pick' : 'Your name, in the style you pick') : 'Sign with your finger in the box';
    setupPad();
    if (padMode === 'type') {
      if (!$('typeName').value.trim()) $('typeName').value = typedDefault();
      renderTypeFonts(); drawTyped();
    }
  }
  $('padModeDraw').onclick = () => setPadMode('draw');
  $('padModeType').onclick = () => setPadMode('type');
  $('typeName').oninput = () => { renderTypeFonts(); drawTyped(); };

  // kind 'initials': the pad draws initials for a guided init_ field (saved with kind).
  let padKind = null;
  function openPad(editId, returnTo, replaceItem = null, kind = null) {
    padEditId = editId; padReturn = returnTo; padReplace = replaceItem; padKind = kind;
    if (!kind) guideWaiting = null;
    const s = editId ? getSigs().find((x) => x.id === editId) : null;
    $('padTitle').textContent = s ? 'Redraw signature' : kind === 'initials' ? 'Draw your initials' : 'New signature';
    $('sigName').value = s ? s.name : kind === 'initials' ? 'Initials' : '';
    if (returnTo === 'editor') editorScroll = window.scrollY;
    show('sigScreen');
    $('typeName').value = '';
    // Redrawing a saved signature starts on Draw; otherwise the way you made the last one.
    setPadMode(s ? 'draw' : (readJSON('qs.padMode') || 'draw'));
  }
  function leavePad() {
    refreshSigLists();
    show(padReturn);
    if (padReturn === 'editor') window.scrollTo(0, editorScroll);
  }

  $('padClear').onclick = setupPad;
  $('sigBack').onclick = leavePad;
  $('padUpload').onclick = () => $('sigFile').click();
  $('sigFile').onchange = async (e) => {
    const f = e.target.files[0]; e.target.value = '';
    if (!f) return;
    const img = await loadImg(URL.createObjectURL(f));
    setupPad();
    const s = Math.min(pad.width / img.width, pad.height / img.height);
    const w = img.width * s, h = img.height * s;
    padCtx.drawImage(img, (pad.width - w) / 2, (pad.height - h) / 2, w, h);
    // turn a light paper background transparent
    const d = padCtx.getImageData(0, 0, pad.width, pad.height);
    for (let i = 0; i < d.data.length; i += 4) {
      const lum = 0.299 * d.data[i] + 0.587 * d.data[i + 1] + 0.114 * d.data[i + 2];
      if (lum > 200) d.data[i + 3] = 0;
    }
    padCtx.putImageData(d, 0, 0);
    padDirty = true;
  };
  $('padSave').onclick = () => {
    if (!padDirty) { toast('Draw your signature first'); return; }
    const url = trimCanvas(pad);
    if (!url) { toast('Signature is empty'); return; }
    if (inPerson && padReturn === 'editor' && guideWaiting) {
      // Someone signing in person: their drawing fills this document and is not kept.
      const mine = { id: 'ip' + Date.now(), name: padKind === 'initials' ? 'Initials' : inPerson.name, src: url, ...(padKind === 'initials' ? { kind: 'initials' } : {}) };
      inPerson.sigs.push(mine);
      leavePad();
      const f = guideWaiting; guideWaiting = null;
      fillField(f, mine);
      return;
    }
    const list = getSigs();
    const name = $('sigName').value.trim();
    let saved = padEditId ? list.find((x) => x.id === padEditId) : null;
    const oldSrc = saved ? saved.src : null;
    if (saved) { saved.src = url; if (name) saved.name = name; }
    else {
      saved = { id: 's' + Date.now(), name: name || (padKind === 'initials' ? 'Initials' : `Signature ${list.length + 1}`), src: url };
      if (padKind === 'initials') saved.kind = 'initials';
      list.push(saved);
    }
    if (!saveSigs(list)) { toast('Could not save on this device'); return; }
    toast(padKind === 'initials' ? 'Initials saved' : 'Signature saved');
    leavePad();
    // A guided field was waiting for this signature or these initials: fill it.
    if (padReturn === 'editor' && guideWaiting && !oldSrc) {
      const f = guideWaiting; guideWaiting = null;
      fillField(f, saved);
      return;
    }
    if (padReturn === 'editor') {
      if (oldSrc) { // redrew a saved signature: update it everywhere in this document
        items.filter((it) => it.type === 'sig' && (it.sigId === saved.id || it.src === oldSrc)).forEach((it) => replaceSig(it, saved));
      } else if (padReplace && items.includes(padReplace)) replaceSig(padReplace, saved);
      else placeSig(saved);
    }
  };

  function trimCanvas(c) {
    const ctx = c.getContext('2d');
    const { data, width, height } = ctx.getImageData(0, 0, c.width, c.height);
    let x0 = width, y0 = height, x1 = -1, y1 = -1;
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] > 10) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    }
    if (x1 < 0) return null;
    const m = 6; x0 = Math.max(0, x0 - m); y0 = Math.max(0, y0 - m);
    x1 = Math.min(width - 1, x1 + m); y1 = Math.min(height - 1, y1 + m);
    const out = document.createElement('canvas');
    out.width = x1 - x0 + 1; out.height = y1 - y0 + 1;
    out.getContext('2d').drawImage(c, x0, y0, out.width, out.height, 0, 0, out.width, out.height);
    return out.toDataURL('image/png');
  }

  // ---------- open & render PDF ----------
  // saved: an existing document record to resume (with its items); otherwise a new one is created.
  async function openPdf(bytes, name, saved, inboxMeta = null, signMeta = null) {
    busy('Opening PDF…');
    // A password-protected PDF: ask for the password and open an unlocked copy
    // (pdf-lib, which writes the export, cannot read a locked file).
    let doc;
    try { doc = await pdfjsLib.getDocument({ data: bytes.slice() }).promise; }
    catch (err) {
      busy('');
      if (err && err.name === 'PasswordException' && QS.hooks.unlock) {
        const open = await QS.hooks.unlock(bytes, name);
        if (open) return openPdf(open, name, saved, inboxMeta, signMeta);
        return;
      }
      console.error(err); toast('Could not open this PDF'); show('home');
      return;
    }
    try {
      pdfBytes = bytes; fileName = name || 'document.pdf';
      items = []; inks = []; selected = null; pages = []; docId = null;
      settings = { wm: (saved && saved.wm) || null, pn: (saved && saved.pn) || null };
      docInbox = saved ? (saved.inbox || null) : inboxMeta;
      docSign = saved ? (saved.sign || null) : signMeta;
      docSigners = (saved && Array.isArray(saved.signers)) ? saved.signers : [];
      signedHere = (saved && Array.isArray(saved.inPersonDone)) ? saved.inPersonDone.map((y) => y.key) : [];
      inPerson = null;
      signerFiles = [];
      refreshCompleteBtn();
      exitDraw();
      $('docName').textContent = fileName;
      const container = $('pages'); container.innerHTML = '';
      show('editor');
      busy('Opening PDF…');
      const dpr = window.devicePixelRatio || 1;
      for (let n = 1; n <= doc.numPages; n++) {
        const page = await doc.getPage(n);
        const vp1 = page.getViewport({ scale: 1 });
        const pageEl = el('div', 'page');
        const canvas = el('canvas');
        const layer = el('div', 'layer');
        const extra = el('div', 'extras');
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.setAttribute('class', 'ink');
        svg.setAttribute('viewBox', `0 0 ${vp1.width} ${vp1.height}`);
        svg.setAttribute('preserveAspectRatio', 'none');
        pageEl.append(canvas, extra, svg, layer); container.append(pageEl);
        bindDraw(pageEl, n - 1);
        const cssW = pageEl.clientWidth || 360;
        let scale = (cssW / vp1.width) * dpr;
        const maxPx = 5e6; if (vp1.width * vp1.height * scale * scale > maxPx) scale = Math.sqrt(maxPx / (vp1.width * vp1.height));
        const vp = page.getViewport({ scale });
        canvas.width = Math.floor(vp.width); canvas.height = Math.floor(vp.height);
        await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
        pages.push({ el: pageEl, layer, svg, extra, w: vp1.width, h: vp1.height, pdfPage: page });
      }
      renderExtras();
      if (saved) {
        docId = saved.id;
        for (const it of saved.items || []) if (it.page < pages.length) addItem(it, false);
        inks = (saved.inks || []).filter((k) => k.page < pages.length);
        pages.forEach((_, i) => renderInk(i));
        select(null);
      } else {
        const id = 'd' + Date.now();
        try {
          const rec = { id, name: fileName, pdf: new Blob([bytes], { type: 'application/pdf' }), items: [], created: Date.now(), updated: Date.now() };
          if (inboxMeta) rec.inbox = inboxMeta;
          if (signMeta) rec.sign = signMeta;
          await DB.put(rec);
          docId = id;
        } catch (e) { console.error(e); toast('Auto-save unavailable on this device'); }
      }
      await setupGuide();
      refreshCompleteBtn();
      if (docSign) signBanner();
    } catch (err) {
      console.error(err);
      toast('Could not open this PDF'); show('home');
    } finally { busy(''); }
  }

  async function resumeDoc(id) {
    try {
      const d = await DB.get(id);
      if (!d) { toast('Document not found'); return; }
      const bytes = new Uint8Array(await d.pdf.arrayBuffer());
      await openPdf(bytes, d.name, d);
    } catch (e) { console.error(e); toast('Could not open saved document'); }
  }

  async function loadShared() {
    const q = new URLSearchParams(location.search);
    if (!q.has('shared')) return;
    // ?scanned=share: the app's scanner sent it (sw.js read its tag), so it gets the scan look.
    const scanned = q.has('scanned'), got = q.get('got') || '', inDownloads = q.get('dl') === '1';
    const code = (q.get('code') || '').replace(/[^\w=,. -]/g, '').slice(0, 60);
    const withCode = (t) => code ? `${t} (code ${code})` : t;
    history.replaceState(null, '', location.pathname);
    // Which step lost the file, in plain words (sw.js sets got=), so a screenshot says it.
    const why = {
      nofile: 'Quick Sign was opened, but no file came with it',
      empty: 'the file came, but it was empty',
      unreadable: 'what came could not be read'
    }[got] || 'the file arrived but could not be found afterwards';
    try {
      const cache = await caches.open(SHARE_CACHE);
      const key = new URL('shared.pdf', location.href).href;
      const res = await cache.match(key);
      let held = [];
      if (!res) { try { held = (await cache.keys()).map((r) => new URL(r.url).pathname); } catch (e) { held = ['?']; } }
      QS.report(scanned ? 'scan-share-arrived' : 'share-arrived', { found: !!res, got, key: new URL(key).pathname, held, at: location.pathname });
      if (!res) {
        // The app also saved the scan to Downloads > Quick Sign: open the file picker on it
        // rather than lose the scan (2026-12-08).
        if (scanned && inDownloads) {
          QS.report('scan-offered-downloads', {});
          toast(withCode('Your scan is saved in Downloads › Quick Sign. Tap Open your scan and pick it (it is at the top).'), 30000,
            { label: 'Open your scan', fn: () => { pickingScan = true; $('fileInput').click(); } });
        } else if (scanned && QS.hooks.noScan) QS.hooks.noScan(withCode(why));
        else toast('The shared PDF did not come through: ' + why + '.', 12000);
        return;
      }
      const name = decodeURIComponent(res.headers.get('x-file-name') || 'document.pdf');
      const bytes = new Uint8Array(await res.arrayBuffer());
      await cache.delete(key);
      await openPdf(bytes, name);
      QS.report(scanned ? 'scan-opened' : 'share-opened', { bytes: bytes.length });
      if (scanned && QS.hooks.scanArrived) await QS.hooks.scanArrived();
    } catch (err) { console.error(err); QS.report('share-failed', { error: String(err && err.message || err).slice(0, 200) }); toast('Could not read shared file'); }
  }

  // ---------- items on pages ----------
  function visiblePageIndex() {
    const mid = window.innerHeight / 2;
    let best = 0, bestDist = Infinity;
    pages.forEach((p, i) => {
      const r = p.el.getBoundingClientRect();
      const d = mid < r.top ? r.top - mid : mid > r.bottom ? mid - r.bottom : 0;
      if (d < bestDist) { bestDist = d; best = i; }
    });
    return best;
  }

  function centerSpot(pi, w, h) {
    const r = pages[pi].el.getBoundingClientRect();
    const cy = clamp((window.innerHeight / 2 - r.top) / r.height, 0, 1);
    return { x: clamp(0.5 - w / 2, 0, 1 - w), y: clamp(cy - h / 2, 0, Math.max(0, 1 - h)) };
  }

  // Signature picker. replaceItem = a placed signature to swap; null = place a new one.
  let pickerReplace = null;
  function openPicker(replaceItem = null) {
    if (needsConsent()) { askConsent().then((ok) => { if (ok) openPicker(replaceItem); }); return; }
    if (!pages.length) return;
    const sigs = getSigs();
    if (!sigs.length) { toast('Draw a signature first'); openPad(null, 'editor', replaceItem); return; }
    pickerReplace = replaceItem;
    $('pickerTitle').textContent = replaceItem ? 'Change this signature to…' : 'Choose a signature';
    const list = $('pickerList'); list.innerHTML = '';
    sigs.forEach((s) => {
      const card = el('div', 'sig-card');
      const pick = el('button', 'pick');
      const im = el('img'); im.src = s.src; im.alt = s.name;
      pick.append(el('div', 'name', s.name), im);
      pick.onclick = () => { $('picker').hidden = true; if (pickerReplace) replaceSig(pickerReplace, s); else placeSig(s); };
      const acts = el('div', 'acts');
      acts.append(btn('✎ Redraw', () => { $('picker').hidden = true; openPad(s.id, 'editor'); }));
      card.append(pick, acts); list.append(card);
    });
    $('picker').hidden = false;
  }
  $('addSig').onclick = () => openPicker(null);
  $('pickerClose').onclick = () => { $('picker').hidden = true; };
  $('pickerNew').onclick = () => { $('picker').hidden = true; openPad(null, 'editor', pickerReplace); };

  async function placeSig(s) {
    if (!pages.length) return;
    const img = await loadImg(s.src);
    const pi = visiblePageIndex(), pg = pages[pi];
    const ratio = img.height / img.width;
    const w = 0.3, h = (w * pg.w * ratio) / pg.h;
    addItem({ page: pi, type: 'sig', sigId: s.id, w, h, src: s.src, ratio, ...centerSpot(pi, w, h) });
  }

  // Swap a placed signature for another saved one (keeps its position and width).
  async function replaceSig(it, s) {
    const img = await loadImg(s.src);
    const pg = pages[it.page];
    it.src = s.src; it.sigId = s.id; it.ratio = img.height / img.width;
    it.h = (it.w * pg.w * it.ratio) / pg.h;
    it.el.querySelector('img').src = s.src;
    layoutItem(it); select(it); scheduleSave();
  }

  function addTextItem(text) {
    if (!pages.length || !text) return;
    const pi = visiblePageIndex();
    addItem({ page: pi, type: 'text', text, fs: 0.022, ...centerSpot(pi, 0.25, 0.03) });
  }
  $('addText').onclick = () => { const t = prompt('Text to add:'); if (t && t.trim()) addTextItem(t); };
  $('addDate').onclick = () => addTextItem(today());

  // ---------- guided signing (2026-12-26) ----------
  // DocuSign-style: a PDF with fields marked for a signature, initials or a date opens on the
  // first one, and each one filled scrolls to the next until all are done. The fields are
  // AcroForm fields named by kind (the last part of the name, case ignored):
  //   sig_*  (or signature_*)   your signature
  //   init_* (or initial_*, initials_*)   your initials
  //   date_*   today's date
  // Found with pdf.js, in the page as shown (rotation and crop included), and taken in reading
  // order: page by page, top to bottom, left to right. What fills a field is an ordinary item
  // (moved, resized or deleted like any other) that remembers its field; deleting it opens the
  // field again. The signed copy drops the fields that were filled, so an empty field box never
  // prints over the signature; a field left empty (someone else's) stays in the PDF.
  // Other signers on the same PDF (2026-12-26, his ask: "send to next signer ... so all
  // signatures end up on one PDF"): <who>_sig_*, <who>_init_*, <who>_date_* are that person's,
  // e.g. remi_sig_1. Whose turn it is decides which fields are guided: yours (no prefix) on a
  // PDF you opened, the signer's own on a signing link. Everyone else's are shown, not filled.
  // More kinds (2026-12-26, SignWell parity): text_*, check_*, choice_* (also dropdown_,
  // select_), for you or, with a name in front, for another signer. These need the "_" (a
  // plain "Text1" from a form maker is not a guided field), unlike sig/init/date.
  // BlueKeys' own SignWell names work as they are, as numbered signers (signer1, signer2 ...):
  // a field or a hidden text tag {{s:1}}, {{i:2}}, {{d:1}}, {{t:1:r}}, {{text:2:y}}, {{c:1}},
  // or [sig|req|signer1], [text|req|signer0]. tenant_* and landlord_* read as signer 1 and 2
  // on a document that has numbered signers.
  const KIND = '(sig|signature|init|initial|initials|date)(?:[_\\-\\s.]|\\d|$)';
  const KIND2 = '(text|txt|check|checkbox|choice|select|dropdown)';
  const OWN_RE = new RegExp('^' + KIND), OTHER_RE = new RegExp('^([a-z0-9]{1,24})[_\\-]' + KIND);
  const OWN2_RE = new RegExp('^' + KIND2 + '[_\\-]'), OTHER2_RE = new RegExp('^([a-z0-9]{1,24})[_\\-]' + KIND2 + '(?:[_\\-\\s.]|\\d|$)');
  // Words that start ordinary field names (start_date, birth_date) and are never a signer.
  const NOT_A_SIGNER = new Set(['start', 'end', 'birth', 'due', 'issue', 'effective', 'expiration', 'expiry', 'exp', 'signed', 'sign',
    'move', 'lease', 'today', 'current', 'print', 'full', 'first', 'last', 'middle', 'company', 'business', 'home', 'work', 'cell',
    'mobile', 'email', 'phone', 'contact', 'hire', 'closing', 'payment', 'pay', 'rent', 'notice', 'renewal', 'inspection', 'other', 'form']);
  const kindOf = (word) => /^sig/.test(word) ? 'sig' : /^init/.test(word) ? 'init' : word === 'date' ? 'date'
    : /^(text|txt)$/.test(word) ? 'text' : /^check/.test(word) ? 'check' : 'choice';
  // A SignWell or Dropbox Sign tag, as a field name or as text on the page.
  const SW_TYPES = { s: 'sig', sig: 'sig', signature: 'sig', i: 'init', initial: 'init', initials: 'init', d: 'date', date: 'date',
    t: 'text', text: 'text', c: 'check', check: 'check', checkbox: 'check', dropdown: 'choice', select: 'choice', l: 'choice' };
  function tagOf(str) {
    const t = String(str || '').trim();
    let m = t.match(/^\{\{\s*([^{}]{1,120}?)\s*\}\}/);
    if (m) {
      // {{type:signer:required:label:prefill:api_id:width:height}}; a size is the last two numbers.
      const parts = m[1].split(':').map((x) => x.trim());
      const type = SW_TYPES[(parts[0] || '').toLowerCase()];
      if (type && /^\d+$/.test(parts[1] || '')) {
        const n = parts.length >= 8 && /^\d+$/.test(parts[parts.length - 1]) && /^\d+$/.test(parts[parts.length - 2]);
        return { kind: type, n: Number(parts[1]), optional: /^n/i.test(parts[2] || ''), label: parts[3] || '',
          w: n ? Number(parts[parts.length - 2]) : 0, h: n ? Number(parts[parts.length - 1]) : 0 };
      }
    }
    m = t.match(/^\[\s*([a-z]+)\s*\|\s*([a-z]*)\s*\|\s*signer(\d+)\s*(?:\|[^\]]*)?\]/i);
    if (m && SW_TYPES[m[1].toLowerCase()]) return { kind: SW_TYPES[m[1].toLowerCase()], n: Number(m[3]), zero: true, optional: /^no/i.test(m[2]), label: '', w: 0, h: 0 };
    return null;
  }
  const fieldOf = (name) => {
    const raw = String(name || '').split('.').pop().trim();
    const tg = tagOf(raw.replace(/_\d+$/, ''));
    if (tg) return { kind: tg.kind, who: 'signer' + tg.n, tag: tg };
    const n = raw.toLowerCase();
    let m = n.match(OWN_RE) || n.match(OWN2_RE);
    if (m) return { kind: kindOf(m[1]), who: '' };
    m = n.match(OTHER_RE) || n.match(OTHER2_RE);
    if (m && !NOT_A_SIGNER.has(m[1])) return { kind: kindOf(m[2]), who: m[1] };
    return null;
  };
  // In person (2026-12-26): someone signs on this phone; their fields are the guided ones.
  let inPerson = null; // { key, name, sigs: [signatures drawn for this document only] }
  const guideWho = () => (docSign ? docSign.who : inPerson ? inPerson.key : '');
  // The signer's screens in their language (v16): the sender's choice, else the phone's if it is
  // Spanish or Portuguese, else English. The sender's own screens stay in English.
  const R = window.QSRules;
  let linkLang = null; // set while a signing or public link is being opened
  const lang = () => (docSign || linkLang !== null) ? R.pickLang(docSign ? docSign.lang : linkLang, navigator.language) : 'en';
  const tw = (key, vars) => R.word(lang(), key, vars);
  // A signer's own details, kept on this phone only, for boxes that ask for them (v16 autofill).
  const DETAILS_KEY = 'qs.myDetails';
  const myDetail = (k) => {
    if (!k) return '';
    if (inPerson) return k === 'name' ? inPerson.name || '' : ''; // someone else signing on this phone
    const d = readJSON(DETAILS_KEY, {}) || {};
    if (k === 'name') return (docSign && docSign.name) || d.name || readJSON('qs.myName', '') || '';
    if (k === 'email') return (docSign && docSign.email) || d.email || '';
    return d[k] || '';
  };
  const saveDetail = (k, v) => { if (!k || !v || inPerson) return; const d = readJSON(DETAILS_KEY, {}) || {}; d[k] = String(v).slice(0, 200); writeJSON(DETAILS_KEY, d); };
  // A signing date on a signing link is the day they sign, on Google's clock, and is locked
  // unless the sender made it editable (v16).
  const isLockedDate = (f) => f.kind === 'date' && !!docSign && !f.ed && !docSign.dateEditable;
  const fmtDay = (ms) => { const d = new Date(ms); const a = String(d.getMonth() + 1).padStart(2, '0'), b = String(d.getDate()).padStart(2, '0');
    return lang() === 'en' ? `${a}/${b}/${d.getFullYear()}` : `${b}/${a}/${d.getFullYear()}`; };
  const signingDate = () => fmtDay(docSign && docSign.now ? docSign.now + Math.max(0, Date.now() - (docSign.nowAt || Date.now())) : Date.now());
  const guideKind = (name) => { const f = fieldOf(name); return f && f.who === guideWho() ? f.kind : null; };
  let otherFields = [];     // fields for other signers, in reading order
  const GUIDE_WORDS = { sig: ['Signature', 'Sign'], init: ['Initials', 'Initial'], date: ['Date', 'Date'], text: ['Text', 'Type'], check: ['Checkbox', 'Check'], choice: ['Choice', 'Pick'] };
  let guide = null;        // { fields: [{ key, name, kind, page, x, y, w, h, skipped, el }], cur, active }
  let guideWaiting = null; // a field waiting for a signature or initials to be drawn
  const isInitials = (s) => s.kind === 'initials' || /^init/i.test(s.name || '') || /initials/i.test(s.name || '');

  const TAG_SIZE = { sig: [200, 28], init: [60, 22], date: [110, 20], text: [160, 20], check: [14, 14], choice: [140, 20] };
  async function findGuideFields() {
    const out = [];
    let zeroBased = false;
    const seenTags = [];
    for (let pi = 0; pi < pages.length; pi++) {
      let anns = [];
      try { anns = await pages[pi].pdfPage.getAnnotations(); } catch (e) { anns = []; }
      const vp = pages[pi].pdfPage.getViewport({ scale: 1 });
      anns.forEach((a, n) => {
        if (a.subtype !== 'Widget' || !a.rect) return;
        const fo = fieldOf(a.fieldName);
        if (!fo) return;
        const [x1, y1, x2, y2] = vp.convertToViewportRectangle(a.rect);
        const L = Math.min(x1, x2), T = Math.min(y1, y2), W = Math.abs(x2 - x1), H = Math.abs(y2 - y1);
        if (W < 2 || H < 2) return;
        // Already filled in (BlueKeys fills a tenant's details before it goes out): left as it is.
        const v = a.fieldValue;
        const prefilled = a.checkBox ? (v && v !== 'Off') : (typeof v === 'string' ? v.trim() !== '' && !tagOf(v) : Array.isArray(v) ? v.length > 0 : false);
        if (fo.tag && fo.tag.zero) zeroBased = true;
        const kind = a.checkBox ? 'check' : (a.fieldType === 'Ch' && fo.kind === 'text') ? 'choice' : fo.kind;
        const options = Array.isArray(a.options) ? a.options.map((o) => String(o.displayValue || o.exportValue || '')).filter(Boolean) : [];
        out.push({ key: `${a.fieldName}@${pi}:${n}`, name: a.fieldName, kind, who: fo.who, page: pi, prefilled: !!prefilled, options,
          optional: !!(fo.tag && fo.tag.optional), label: fo.tag ? fo.tag.label : '', tagged: !!fo.tag, af: R.guessAutofill(fo.tag ? fo.tag.label : ''),
          x: L / vp.width, y: T / vp.height, w: W / vp.width, h: H / vp.height });
        if (fo.tag) seenTags.push({ page: pi, x: L / vp.width, y: T / vp.height, w: W / vp.width, h: H / vp.height });
      });
      // Text tags on the page (BlueKeys writes them in white, flattened): SignWell's top-left
      // corner is the tag's, and the box runs down from there, its size from the tag or the kind.
      let tc = null;
      try { tc = await pages[pi].pdfPage.getTextContent(); } catch (e) { tc = null; }
      ((tc && tc.items) || []).forEach((it, n) => {
        const str = String(it.str || '');
        if (!/\{\{|\[[a-z]+\|/i.test(str)) return;
        const re = /\{\{[^}]{1,120}\}\}|\[[a-z]+\|[^\]]{0,60}\]/gi;
        let m;
        while ((m = re.exec(str))) {
          const tg = tagOf(m[0]);
          if (!tg) continue;
          if (tg.zero) zeroBased = true;
          const tr = it.transform || [1, 0, 0, 1, 0, 0];
          const size = Math.hypot(tr[0], tr[1]) || 10;
          const before = str.slice(0, m.index).length / Math.max(1, str.length) * (it.width || 0);
          const [dw, dh] = TAG_SIZE[tg.kind];
          const w = tg.w || dw, h = tg.h || dh;
          const top = tr[5] + size * 0.8, left = tr[4] + before;
          const [x1, y1, x2, y2] = vp.convertToViewportRectangle([left, top - h, left + w, top]);
          const L = Math.min(x1, x2) / vp.width, T = Math.min(y1, y2) / vp.height, W = Math.abs(x2 - x1) / vp.width, H = Math.abs(y2 - y1) / vp.height;
          // A field named with the same tag at that spot is the same thing.
          if (seenTags.some((f) => f.page === pi && Math.abs(f.x - L) < 0.03 && Math.abs(f.y - T) < 0.06)) continue;
          out.push({ key: `tag:${m[0]}@${pi}:${n}:${m.index}`, name: '', kind: tg.kind, who: 'signer' + tg.n, page: pi, prefilled: false, options: [],
            optional: tg.optional, label: tg.label, tagged: true, af: R.guessAutofill(tg.label), x: clamp(L, 0, 1), y: clamp(T, 0, 1), w: Math.min(W, 1), h: Math.min(H, 1) });
        }
      });
    }
    // Fields placed by position (v13, BlueKeys parity): page 1 = first, points from the top-left
    // corner of the page as shown, signer 1 = first in the order. Not tags, so never shifted.
    const PLACED = { sig: 'sig', init: 'init', date: 'date', text: 'text', check: 'check', choice: 'choice' };
    ((docSign && Array.isArray(docSign.fields)) ? docSign.fields : []).forEach((f, n) => {
      const pi = (Number(f && f.p) | 0) - 1, kind = PLACED[f && f.k];
      if (!kind || pi < 0 || pi >= pages.length || !(Number(f.s) >= 1)) return;
      const pg = pages[pi], W = Number(f.w) / pg.w, H = Number(f.h) / pg.h;
      if (!(W > 0 && H > 0)) return;
      out.push({ key: `pos:${n}`, name: '', kind, who: 'signer' + Number(f.s), page: pi, prefilled: false,
        options: Array.isArray(f.n) ? f.n.map(String) : [], optional: !!f.o, label: String(f.l || ''), tagged: false, placed: true,
        value: f.v === true || typeof f.v === 'string' ? f.v : null,
        // v16: an id, show-if and required-if rules, a checkbox group, a check on what is
        // typed, autofill, and a date the signer may change.
        id: String(f.id || ''), sh: f.sh || null, rq: f.rq || null, gr: String(f.gr || ''), va: f.va || null, af: String(f.af || '') || R.guessAutofill(f.l), ed: !!f.ed,
        x: clamp(Number(f.x) / pg.w, 0, 1), y: clamp(Number(f.y) / pg.h, 0, 1), w: Math.min(W, 1), h: Math.min(H, 1) });
    });
    // Dropbox Sign counts signers from 0 when a document uses signer0.
    if (zeroBased) out.forEach((f) => { const m = f.tagged && f.who.match(/^signer(\d+)$/); if (m) f.who = 'signer' + (Number(m[1]) + 1); });
    // tenant_* and landlord_* beside numbered signers are signer 1 and signer 2.
    if (out.some((f) => /^signer\d+$/.test(f.who))) out.forEach((f) => { if (f.who === 'tenant') f.who = 'signer1'; else if (f.who === 'landlord') f.who = 'signer2'; });
    // Reading order. Fields on one line (tops within 1% of the page) go left to right.
    out.sort((a, b) => a.page - b.page || (Math.abs(a.y - b.y) > 0.01 ? a.y - b.y : a.x - b.x));
    return out;
  }

  // A field is done when an item placed for it is still there, or anything was put inside it.
  function fieldDone(f) {
    return items.some((it) => {
      if (it.field) return it.field === f.key;
      if (it.page !== f.page || (it.type !== 'sig' && it.type !== 'text')) return false;
      const cx = it.x + (it.type === 'sig' ? it.w / 2 : 0.01), cy = it.y + (it.type === 'sig' ? it.h / 2 : 0.01);
      return cx >= f.x - 0.01 && cx <= f.x + f.w + 0.01 && cy >= f.y - 0.01 && cy <= f.y + f.h + 0.01;
    });
  }

  // What a field holds now, and which fields show under the sender's rules (v16).
  const fieldText = (f) => { const it = items.find((x) => x.field === f.key); return it ? String(it.text || '') : ''; };
  let shownMap = new Map();
  const isShown = (f) => shownMap.get(f) !== false;
  const byFieldId = (id) => guide && guide.fields.find((x) => x.id === id);
  const valueOf = (id) => { const t = byFieldId(id); return t && isShown(t) ? { done: fieldDone(t), text: fieldText(t) } : { done: false, text: '' }; };
  const groupOf = (f) => f.gr && docSign && Array.isArray(docSign.groups) ? docSign.groups.find((g) => g.i === f.gr) : null;
  const groupCount = (g) => (guide ? guide.fields.filter((x) => x.gr === g.i && isShown(x) && fieldDone(x)).length : 0);
  // A checkbox of a group that has what it needs asks nothing more.
  const groupSettled = (f) => { const g = groupOf(f); if (!g) return false; const c = groupCount(g); return c >= Math.max(1, Number(g.mn) || 0) || c >= (Number(g.mx) || 1); };
  const fieldOk = (f) => !isShown(f) || fieldDone(f) || (!fieldDone(f) && groupSettled(f));
  function applyRules() {
    if (!guide) return;
    shownMap = R.visibility(guide.fields, (f) => ({ done: fieldDone(f), text: fieldText(f) }));
    let dropped = false;
    guide.fields.forEach((f) => {
      const on = isShown(f);
      if (f.el) f.el.hidden = !on;
      // A field a rule hides is empty: what was put in it comes out, so the copy never carries it.
      if (!on) items.filter((x) => x.field === f.key).forEach((x) => { x.el.remove(); items = items.filter((y) => y !== x); dropped = true; });
    });
    if (dropped) { shownMap = R.visibility(guide.fields, (f) => ({ done: fieldDone(f), text: fieldText(f) })); scheduleSave(); }
  }
  const groupWords = (g) => {
    const label = g.l || tw('choices'), mn = Number(g.mn) || 0, mx = Number(g.mx) || 1;
    return mx === 1 ? tw('groupOne', { label }) : mn === 0 ? tw('groupUpTo', { label, max: mx }) : mn === mx ? tw('groupExactly', { label, n: mn }) : tw('groupRange', { label, min: mn, max: mx });
  };

  async function setupGuide() {
    endGuide(true);
    const all = await findGuideFields();
    const me = guideWho();
    const fields = all.filter((f) => f.who === me && !f.prefilled);
    // On a link, the signers before this one have signed already: their boxes are not drawn
    // again over what they put in (tags stay in the page; placed fields come with every link).
    const before = new Set(docSign && Array.isArray(docSign.signers) ? docSign.signers.slice(0, Math.max(0, (docSign.step || 1) - 1)).map((x) => x.key) : []);
    otherFields = all.filter((f) => f.who && f.who !== me && !before.has(f.who) && !f.prefilled && !fieldDone(f));
    drawOtherFields();
    if (!fields.length) return;
    guide = { fields, cur: -1, active: false };
    fields.forEach((f) => {
      const pg = pages[f.page];
      if (!pg.guides) { pg.guides = el('div', 'guides'); pg.el.append(pg.guides); }
      // A div acting as a button: its tag sits above it, wider than a small initials box.
      const node = el('div', 'gfield ' + f.kind);
      node.setAttribute('role', 'button'); node.tabIndex = 0;
      node.setAttribute('aria-label', tw('here', { kind: tw('k_' + f.kind) }));
      node.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); node.onclick(e); } };
      node.append(el('span', 'gtag', tw('t_' + f.kind)));
      node.style.left = f.x * 100 + '%'; node.style.top = f.y * 100 + '%';
      node.style.width = f.w * 100 + '%'; node.style.height = f.h * 100 + '%';
      node.onclick = (e) => { e.stopPropagation(); guide.active = true; guide.cur = guide.fields.indexOf(f); fillCurrent(); };
      f.el = node; pg.guides.append(node);
    });
    // A placed field the sender gave a value (a name, a choice, a box ticked) starts filled; the
    // signer can still change it like anything else on the page.
    for (const f of fields) {
      if (f.value == null || fieldDone(f)) continue;
      if (f.kind === 'check' && f.value === true) fieldItem(f, 'X');
      else if ((f.kind === 'text' || f.kind === 'choice') && typeof f.value === 'string' && f.value) fieldItem(f, f.value);
    }
    // A box asking for the signer's name, email or phone starts with what is known (v16), and a
    // signing date on a link fills itself with the day they sign; both before anything is asked.
    for (const f of fields) {
      if (fieldDone(f)) continue;
      if (isLockedDate(f)) { fieldItem(f, signingDate(), { locked: true }); continue; }
      if (f.kind === 'text' && f.af) { const v = myDetail(f.af); if (v) fieldItem(f, v); }
    }
    applyRules();
    select(null);
    const left = fields.filter((f) => !fieldOk(f)).length;
    refreshGuide();
    if (left) { guide.active = true; goField(nextOpen(-1), false); }
  }

  // Who the other signers are, in signing order, read from a line in the email the PDF came
  // in on, e.g. "Signers: Remi Gill <remi@example.com>, Tom <tom@example.com>". The first word
  // of each name is the prefix of that person's fields (remi_sig_1). One with no address can
  // be given one on the phone; one left blank is skipped and their fields stay empty.
  const capWord = (w) => { const m = String(w || '').match(/^signer(\d+)$/); return m ? `Signer ${m[1]}` : String(w || '').charAt(0).toUpperCase() + String(w || '').slice(1); };
  // A US mobile number, as ten digits, or '' (texting the signing link, 2026-12-26).
  const PHONE_IN_TEXT = /(?:\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}/;
  function usMobile(v) {
    let d = String(v || '').replace(/\D/g, '');
    if (d.length === 11 && d[0] === '1') d = d.slice(1);
    return /^[2-9]\d{2}[2-9]\d{6}$/.test(d) ? d : '';
  }
  const phoneWords = (d) => d ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : '';
  function parseSigners(text) {
    const m = String(text || '').match(/^[ \t>*-]*signers?(?:\s+after\s+me)?\s*[:\-]\s*(.+)$/im);
    if (!m) return [];
    return m[1].split(/\s*[,;]\s*|\s+and\s+/i).map((part) => {
      const em = part.match(/<?([^\s<>@,;"']+@[^\s<>@,;"']+\.[a-z]{2,})>?/i);
      // A mobile number after the address (2026-12-26): "Remi <remi@x.com> (973) 555-0123".
      let rest = part.replace(em ? em[0] : '', ' ');
      const ph = rest.match(PHONE_IN_TEXT);
      const phone = ph ? usMobile(ph[0]) : '';
      if (ph && phone) rest = rest.replace(ph[0], ' ');
      let name = rest.replace(/[:()"<>]/g, ' ').replace(/\s+/g, ' ').trim();
      // A number in front is a numbered signer (BlueKeys' signer 1, 2, 3): "1 Tagesia Rhodes <...>".
      const num = name.match(/^(?:signer\s*)?#?(\d{1,2})[.)]?\s*(.*)$/i);
      if (num) { name = num[2].trim(); return { key: 'signer' + Number(num[1]), name: name || `Signer ${Number(num[1])}`, email: em ? em[1] : '', phone }; }
      const key = (name.split(' ')[0] || (em ? em[1].split('@')[0] : '')).toLowerCase().replace(/[^a-z0-9]/g, '');
      return key ? { key, name: name || capWord(key), email: em ? em[1] : '', phone } : null;
    }).filter(Boolean);
  }
  // People who only get the finished copy (2026-12-26): a "Copies:" (or "CC:") line in the email.
  function parseCopies(text) {
    const m = String(text || '').match(/^[ \t>*-]*(?:copies|copy to|cc)\s*[:\-]\s*(.+)$/im);
    if (!m) return [];
    return m[1].split(/\s*[,;]\s*|\s+and\s+/i).map((part) => {
      const em = part.match(/<?([^\s<>@,;"']+@[^\s<>@,;"']+\.[a-z]{2,})>?/i);
      if (!em) return null;
      const name = part.replace(em[0], ' ').replace(/[:()"<>]/g, ' ').replace(/\s+/g, ' ').trim();
      return { name: name || em[1], email: em[1] };
    }).filter(Boolean);
  }
  // Bulk send (2026-12-26, his list: "bulk send"): one person per line, each gets their own copy.
  // "Jose Alvarez, jose@example.com, (973) 555-0123" or "Jose Alvarez <jose@example.com>".
  const BULK_MAX = 25;
  function parseBulk(text) {
    const people = [], bad = [], seen = new Set();
    let dupes = 0;
    String(text || '').split(/\r?\n/).forEach((line, i) => {
      if (!line.trim()) return;
      const em = line.match(/<?([^\s<>@,;"']+@[^\s<>@,;"']+\.[a-z]{2,})>?/i);
      if (!em) { bad.push({ n: i + 1, line: line.trim().slice(0, 60) }); return; }
      let rest = line.replace(em[0], ' ');
      const ph = rest.match(PHONE_IN_TEXT);
      const phone = ph ? usMobile(ph[0]) : '';
      if (ph && phone) rest = rest.replace(ph[0], ' ');
      const email = em[1];
      if (seen.has(email.toLowerCase())) { dupes++; return; }
      seen.add(email.toLowerCase());
      const name = rest.replace(/[,;:()"<>\t]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || email.split('@')[0];
      people.push({ name, email, phone });
    });
    return { people, bad, dupes };
  }
  const listedSigners = () => (docSign ? (docSign.signers || []) : parseSigners(docInbox && docInbox.note));
  function signerNames() {
    const out = {};
    [...docSigners, ...listedSigners()].forEach((x) => { if (!out[x.key]) out[x.key] = x.name; });
    return out;
  }
  const SLOT_WORDS = { sig: 'Sign', init: 'Initial', date: 'Date', text: 'Text', check: 'Check' };
  const slotName = (who) => { const n = signerNames()[who]; return n ? n.split(' ')[0] : capWord(who); };
  // A signer added in the app gets a field prefix from their first name, never one that reads
  // as your own field (sig_..., date_...) and never one already used.
  function signerKey(name, taken) {
    let k = String(name || '').trim().split(/\s+/)[0].toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 20) || 'signer';
    if (OWN_RE.test(k + '_sig_1') || NOT_A_SIGNER.has(k) || /^signer\d+$/.test(k)) k = 'p' + k;
    let out = k, i = 2;
    while (taken.has(out)) out = k + i++;
    return out;
  }
  const canRoute = () => { const c = getInbox(); return !!(c && !viaGmail(c)); };
  // Complete (an Inbox document), Finish (a signing link), or Send (any other PDF with signers).
  const sendable = () => !docInbox && !docSign && canRoute() && signersToAsk().length > 0;
  function refreshCompleteBtn() {
    const on = !!(docInbox || docSign || sendable()) && !inPerson;
    $('edComplete').hidden = !on; $('edSpacer').hidden = on;
    $('edComplete').textContent = docSign ? tw('finish') : docInbox ? '✓ Complete' : '✉ Send';
    $('edBack').textContent = docSign ? tw('close') : '‹ Close';
  }
  // The people with fields of their own here, in the order the email lists them (then the
  // order their fields appear), each with an address if one is known.
  function signersToAsk() {
    const counts = new Map();
    const bump = (who) => counts.set(who, (counts.get(who) || 0) + 1);
    otherFields.forEach((f) => bump(f.who));
    items.forEach((it) => { if (it.type === 'slot') bump(it.who); });
    const listed = listedSigners(), byKey = new Map(listed.map((x) => [x.key, x]));
    const remembered = readJSON('qs.signerEmails', {}) || {};
    const phones = readJSON('qs.signerPhones', {}) || {};
    const seen = new Set(), out = [];
    // set: someone added in the app, who signs even with no spot marked for them.
    const add = (who, name, email, set) => {
      if (seen.has(who) || (!set && !counts.has(who))) return;
      seen.add(who);
      const l = byKey.get(who) || {};
      const addr = email || l.email || remembered[who] || '';
      // A number is remembered by its email address, never by signer slot: "signer 1" is a
      // different tenant on every lease, and a text must not go to last month's tenant.
      out.push({ key: who, name: name || l.name || capWord(who), email: addr, phone: l.phone || phones[addr.toLowerCase()] || '', count: counts.get(who) || 0, set: !!set });
    };
    (signedHere || []).forEach((k) => seen.add(k)); // signed in person on this phone
    docSigners.forEach((x) => add(x.key, x.name, x.email, true));
    listed.forEach((x) => add(x.key, x.name, x.email, false));
    const num = (k) => { const m = k.match(/^signer(\d+)$/); return m ? Number(m[1]) : Infinity; };
    [...counts.keys()].sort((a, b) => num(a) - num(b)).forEach((who) => add(who, '', '', false));
    return out;
  }


  // Someone else's field: a quiet outline with their name, never filled from this phone.
  function drawOtherFields() {
    const names = signerNames();
    otherFields.forEach((f) => {
      const pg = pages[f.page];
      if (!pg.guides) { pg.guides = el('div', 'guides'); pg.el.append(pg.guides); }
      const node = el('div', 'gfield other');
      node.append(el('span', 'gtag', names[f.who] ? names[f.who].split(' ')[0] : capWord(f.who)));
      node.style.left = f.x * 100 + '%'; node.style.top = f.y * 100 + '%';
      node.style.width = f.w * 100 + '%'; node.style.height = f.h * 100 + '%';
      node.title = 'For ' + (names[f.who] || capWord(f.who));
      pg.guides.append(node);
    });
  }

  function endGuide(clear) {
    // Cleared even with no guided fields of one's own: other signers' outlines live there too.
    if (clear) pages.forEach((pg) => { if (pg.guides) { pg.guides.remove(); pg.guides = null; } });
    if (clear) { guide = null; guideWaiting = null; otherFields = []; }
    else if (guide) guide.active = false;
    $('guideBar').hidden = true; $('tools').hidden = false;
    document.body.classList.remove('guiding');
    refreshGuidePill();
  }

  function nextOpen(from) {
    if (!guide) return -1;
    const n = guide.fields.length;
    for (let k = 1; k <= n; k++) {
      const i = (from + k + n) % n;
      const f = guide.fields[i];
      if (!fieldOk(f) && !f.skipped) return i;
    }
    return -1;
  }

  function goField(i, smooth = true) {
    if (!guide) return;
    exitDraw();
    guide.cur = i;
    refreshGuide();
    if (i < 0) return;
    const f = guide.fields[i], pg = pages[f.page];
    const r = pg.el.getBoundingClientRect();
    const top = window.scrollY + r.top + (f.y + f.h / 2) * r.height - window.innerHeight * 0.4;
    window.scrollTo({ top: Math.max(0, top), behavior: smooth ? 'smooth' : 'auto' });
  }

  function refreshGuide() {
    if (!guide) { refreshGuidePill(); return; }
    applyRules();
    const live = guide.fields.filter(isShown);
    const total = live.length;
    const done = live.filter(fieldOk).length;
    guide.fields.forEach((f, i) => {
      if (!f.el) return;
      f.el.classList.toggle('done', fieldDone(f));
      f.el.classList.toggle('settled', !fieldDone(f) && groupSettled(f));
      f.el.classList.toggle('current', guide.active && i === guide.cur);
      f.el.classList.toggle('skipped', !!f.skipped && !fieldDone(f));
    });
    const bar = $('guideBar');
    if (!guide.active) { bar.hidden = true; $('tools').hidden = false; document.body.classList.remove('guiding'); refreshGuidePill(); return; }
    bar.hidden = false; $('tools').hidden = true; document.body.classList.add('guiding');
    $('guidePill').hidden = true;
    const f = guide.fields[guide.cur];
    const allDone = done === total;
    $('guideProgress').style.width = (total ? done / total * 100 : 0) + '%';
    $('guideFill').hidden = !f || fieldDone(f) || !isShown(f);
    $('guideSkip').hidden = !f || fieldDone(f);
    $('guideSkip').textContent = tw('skip');
    $('guideFinish').hidden = !(allDone || guide.cur < 0);
    if (allDone) {
      $('guideStep').textContent = docSign ? tw('allDone', { n: total }) : `All ${total} field${total === 1 ? '' : 's'} done`;
      $('guideHint').textContent = inPerson ? `Tap Done to hand the phone back.` : docSign ? tw('tapFinish') : docInbox ? (signersToAsk().length ? 'Tap Complete to send it to the next signer.' : 'Tap Complete to send the signed copy back.') : sendable() ? 'Tap Send to send it to the signers.' : 'Tap Save to make the signed PDF.';
    } else if (guide.cur < 0) {
      const skipped = guide.fields.filter((x) => x.skipped && !fieldOk(x)).length;
      $('guideStep').textContent = tw('doneOf', { d: done, n: total });
      $('guideHint').textContent = skipped ? tw('skippedHint', { n: skipped }) : '';
    } else {
      const words = (f.label && f.kind !== 'sig' && f.kind !== 'init') ? f.label : tw('k_' + f.kind);
      const need = !f.optional || (f.rq && R.ruleMet(f.rq, valueOf));
      const g = groupOf(f);
      $('guideStep').textContent = `${words}${need || g ? '' : ' ' + tw('optional')} · ${tw('nOf', { i: live.indexOf(f) + 1, n: total })}`;
      $('guideHint').textContent = g ? groupWords(g) : f.kind === 'date' ? (isLockedDate(f) ? tw('hintDateLocked', { d: signingDate() }) : tw('hintDate', { d: today() })) : f.kind === 'text' ? tw('hintText')
        : f.kind === 'check' ? tw('hintCheck') : f.kind === 'choice' ? tw('hintChoice') : tw('hintSig');
      $('guideFill').textContent = tw('f_' + f.kind);
    }
    $('guideFinish').textContent = inPerson ? '✓ Done, hand it back' : docSign ? tw('finish') : docInbox ? '✓ Complete' : sendable() ? '✉ Send' : '⬇ Save PDF';
  }

  // Shown while not guiding and fields are left: one tap goes back to the next one.
  function refreshGuidePill() {
    const pill = $('guidePill');
    if (!guide || guide.active) { pill.hidden = true; return; }
    const left = guide.fields.filter((f) => !fieldOk(f)).length;
    pill.hidden = !left;
    pill.textContent = docSign ? tw('left', { n: left }) : `${left} field${left === 1 ? '' : 's'} left · Continue ›`;
  }

  async function fillCurrent() {
    if (!guide || guide.cur < 0) return;
    if (needsConsent() && !(await askConsent())) return;
    const f = guide.fields[guide.cur];
    if (!isShown(f)) { goField(nextOpen(guide.cur)); return; }
    // A checked box is unchecked by tapping it again (v16).
    if (f.kind === 'check' && fieldDone(f)) {
      items.filter((x) => x.field === f.key).forEach((x) => removeItem(x));
      refreshGuide();
      return;
    }
    if (fieldDone(f)) { goField(nextOpen(guide.cur)); return; }
    if (f.kind === 'check') {
      // A group: picking one of a pick-one group takes the other out; past its most, refused.
      const g = groupOf(f);
      if (g) {
        const mx = Number(g.mx) || 1;
        const ticked = guide.fields.filter((x) => x.gr === g.i && x !== f && isShown(x) && fieldDone(x));
        if (mx === 1) ticked.forEach((x) => items.filter((y) => y.field === x.key).forEach((y) => removeItem(y)));
        else if (ticked.length >= mx) { toast(tw('groupMax', { label: g.l || tw('choices'), max: mx }), 5000); return; }
      }
      fillField(f, null);
      return;
    }
    if (f.kind === 'date') { fillField(f, null); return; }
    if (f.kind === 'text') {
      let t = myDetail(f.af) || '', problem = '';
      for (;;) {
        t = prompt((problem ? problem + '\n' : '') + (f.label || tw('typeIt')), t);
        if (t === null || !t.trim()) return;
        problem = R.check(f.va, t, lang());
        if (!problem) break;
      }
      if (f.af) saveDetail(f.af, t.trim());
      fillField(f, null, t.trim());
      return;
    }
    if (f.kind === 'choice') {
      const v = await pickOption(f);
      if (v) fillField(f, null, v);
      return;
    }
    const sigs = inPerson ? inPerson.sigs : getSigs();
    let s = null;
    if (f.kind === 'init') s = sigs.find(isInitials) || null;
    else {
      const own = sigs.filter((x) => !isInitials(x));
      const pref = readJSON('qs.guideSig', null);
      s = own.find((x) => x.id === pref) || own[0] || null;
    }
    if (!s) {
      guideWaiting = f;
      toast(inPerson ? `${inPerson.name}: draw your ${f.kind === 'init' ? 'initials' : 'signature'}. It is used on this document only, not kept on this phone.`
        : tw(f.kind === 'init' ? 'drawInit' : 'drawSig'), 5000);
      openPad(null, 'editor', null, f.kind === 'init' ? 'initials' : 'signature');
      return;
    }
    fillField(f, s);
  }

  // The item that fills a check, date, text or choice field: an X in the middle of a box, or
  // words on the field's line.
  function fieldItem(f, text, extra) {
    const pg = pages[f.page];
    const W = f.w * pg.w, H = f.h * pg.h; // field size in page points
    if (f.kind === 'check') {
      // An X filling the box (Helvetica has no check mark), in the middle.
      const size = clamp(Math.min(W, H) * 1.05, 6, 18);
      addItem({ page: f.page, type: 'text', text: 'X', fs: size / pg.w, x: clamp((f.x * pg.w + (W - size * 0.67) / 2) / pg.w, 0, 1), y: clamp((f.y * pg.h + (H - size) / 2) / pg.h, 0, 1), field: f.key });
      return;
    }
    const size = clamp(H * 0.7, 7, 14);
    const T = f.y * pg.h + Math.max(0, (H - size * 1.2) / 2);
    addItem({ page: f.page, type: 'text', text: String(text || ''), fs: size / pg.w, x: clamp(f.x + 2 / pg.w, 0, 1), y: clamp(T / pg.h, 0, 1), field: f.key, ...(extra || {}) });
  }
  // Boxes with the same label (or the same form field) fill together (v16).
  const sameBox = (a, b) => a !== b && a.kind === b.kind && ((a.label && b.label && a.label.trim().toLowerCase() === b.label.trim().toLowerCase()) || (a.name && a.name === b.name));
  async function fillField(f, s, value) {
    if (!guide || !pages[f.page]) return;
    const pg = pages[f.page];
    const W = f.w * pg.w, H = f.h * pg.h; // field size in page points
    if (f.kind === 'check') fieldItem(f, 'X');
    else if (f.kind === 'date') fieldItem(f, isLockedDate(f) ? signingDate() : today(), isLockedDate(f) ? { locked: true } : null);
    else if (f.kind === 'text' || f.kind === 'choice') {
      fieldItem(f, String(value || ''));
      guide.fields.filter((x) => sameBox(x, f) && isShown(x) && !fieldDone(x)).forEach((x) => fieldItem(x, String(value || '')));
    }
    else {
      const img = await loadImg(s.src);
      const ratio = img.height / img.width;
      // Inside the field, on its bottom edge, scaled to fit (2026-12-26: a 200x28 field let a
      // signature stand 1.6 times taller and cover the words above the line).
      let iw = W, ih = iw * ratio;
      if (ih > H) { ih = H; iw = ih / ratio; }
      const B = (f.y + f.h) * pg.h;
      addItem({ page: f.page, type: 'sig', sigId: s.id, src: s.src, ratio, w: iw / pg.w, h: ih / pg.h,
        x: clamp(f.x, 0, 1 - iw / pg.w), y: clamp((B - ih) / pg.h, 0, 1 - ih / pg.h), field: f.key });
      if (f.kind === 'sig') writeJSON('qs.guideSig', s.id);
    }
    select(null);
    guide.active = true;
    applyRules(); // a rule may show a field this one controls
    const next = nextOpen(guide.fields.indexOf(f));
    refreshGuide();
    setTimeout(() => goField(next), 350);
  }

  // A dropdown's choices, as buttons; a dropdown with none listed asks for the words.
  function pickOption(f) {
    if (!f.options || !f.options.length) {
      const t = prompt(f.label || tw('typeChoice'), '');
      return Promise.resolve(t && t.trim() ? t.trim() : null);
    }
    return new Promise((resolve) => {
      const wrap = el('div', 'sheet route-sheet');
      const cardEl = el('div', 'sheet-card');
      const done = (v) => { wrap.remove(); resolve(v); };
      cardEl.append(el('p', null, f.label || tw('pickOne')));
      const col = el('div', 'col');
      f.options.slice(0, 30).forEach((o) => col.append(btn(o, () => done(o), 'big option-btn')));
      col.append(btn(tw('cancel'), () => done(null), 'ghost'));
      cardEl.append(col); wrap.append(cardEl);
      wrap.onclick = (e) => { if (e.target === wrap) done(null); };
      document.body.append(wrap);
    });
  }

  $('guideFill').onclick = () => fillCurrent();
  $('guideSkip').onclick = () => {
    if (!guide || guide.cur < 0) return;
    guide.fields[guide.cur].skipped = true;
    goField(nextOpen(guide.cur));
  };
  $('guideClose').onclick = () => { endGuide(false); select(null); };
  $('guidePill').onclick = () => {
    if (!guide) return;
    guide.fields.forEach((f) => { f.skipped = false; });
    guide.active = true;
    goField(nextOpen(guide.cur < 0 ? -1 : guide.cur - 1));
  };
  $('guideFinish').onclick = () => { if (inPerson) { finishInPerson(); return; } endGuide(false); ((docInbox || docSign || sendable()) ? $('edComplete') : $('expPdf')).click(); };
  // The fields the signed copy can drop: every widget of that field name is filled.
  function filledFieldNames() {
    if (!guide) return new Set();
    const by = new Map();
    guide.fields.forEach((f) => { if (!f.name) return; const v = by.get(f.name); by.set(f.name, (v === undefined ? true : v) && fieldDone(f)); });
    return new Set([...by].filter(([, ok]) => ok).map(([n]) => n));
  }

  // ---------- mark-up: highlight, box, circle, arrow, redact, blur, stamp ----------
  // A 'box' item is a free-size rectangle on the page; its kind says how it is drawn.
  // Redact and blur are applied when exporting: that page is turned into a picture with
  // the covered part blacked out or pixelated, so the hidden text is gone for good.
  const MARK_COLORS = {
    highlight: ['#facc15', '#4ade80', '#f472b6', '#60a5fa'],
    rect: ['#000000', '#1d4ed8', '#dc2626'],
    ellipse: ['#000000', '#1d4ed8', '#dc2626'],
    arrow: ['#000000', '#1d4ed8', '#dc2626'],
    stamp: ['#dc2626', '#1d4ed8', '#16a34a', '#000000']
  };
  const ARROW_DIRS = ['→', '↘', '↓', '↙', '←', '↖', '↑', '↗'];
  const strokeW = (pgW) => Math.max(1.5, 0.004 * pgW); // shape line width, PDF points
  const STAMP_PAD_X = 0.35, STAMP_PAD_Y = 0.25, STAMP_BORDER = 0.08; // in font sizes
  // Arrow from one side/corner of its box to the other: [x1, y1, x2, y2] in the box's units.
  function arrowEnds(dir, L, T, W, H) {
    const cx = L + W / 2, cy = T + H / 2, R = L + W, B = T + H;
    switch (dir) {
      case '←': return [R, cy, L, cy];
      case '↓': return [cx, T, cx, B];
      case '↑': return [cx, B, cx, T];
      case '↘': return [L, T, R, B];
      case '↖': return [R, B, L, T];
      case '↗': return [L, B, R, T];
      case '↙': return [R, T, L, B];
      default: return [L, cy, R, cy];
    }
  }
  // The two short lines of the arrowhead, ending at (x2, y2).
  function arrowHead(x1, y1, x2, y2, sw) {
    const a = Math.atan2(y2 - y1, x2 - x1), len = Math.hypot(x2 - x1, y2 - y1);
    const hl = Math.min(Math.max(sw * 5, len * 0.18), len * 0.5), sp = 0.5;
    return [[x2 - hl * Math.cos(a - sp), y2 - hl * Math.sin(a - sp)], [x2 - hl * Math.cos(a + sp), y2 - hl * Math.sin(a + sp)]];
  }

  function placeMark(kind, color) {
    if (!pages.length) return;
    const pi = visiblePageIndex(), pg = pages[pi];
    const size = {
      highlight: [0.35, 0.025], rect: [0.3, 0.1], ellipse: [0.22, 0.22 * pg.w / pg.h], arrow: [0.25, 0.06],
      redact: [0.35, 0.025], blur: [0.35, 0.05]
    }[kind] || [0.3, 0.1];
    const [w, h] = size;
    addItem({ page: pi, type: 'box', kind, color: color || (MARK_COLORS[kind] || ['#000000'])[0], dir: kind === 'arrow' ? '→' : undefined, w, h, ...centerSpot(pi, w, h) });
  }
  function placeStamp(text, color) {
    if (!pages.length || !text) return;
    const pi = visiblePageIndex();
    addItem({ page: pi, type: 'stamp', text: text.toUpperCase(), color: color || '#dc2626', fs: 0.028, ...centerSpot(pi, 0.3, 0.045) });
  }

  // Options sheet for a placed mark (color, arrow direction, stamp words).
  function openItemOptions(it) {
    const body = $('optBody'); body.innerHTML = '';
    const title = { highlight: 'Highlight', rect: 'Box', ellipse: 'Circle', arrow: 'Arrow', redact: 'Redact', blur: 'Blur' }[it.kind] || 'Stamp';
    $('optTitle').textContent = title;
    const colors = MARK_COLORS[it.type === 'stamp' ? 'stamp' : it.kind];
    if (it.type === 'stamp') {
      const inp = el('input'); inp.type = 'text'; inp.value = it.text; inp.className = 'opt-input'; inp.maxLength = 40;
      inp.oninput = () => { const v = inp.value.trim(); if (v) { it.text = v.toUpperCase(); layoutItem(it); scheduleSave(); } };
      body.append(el('div', 'opt-label', 'Words'), inp);
    }
    if (colors) {
      const row = el('div', 'opt-row');
      colors.forEach((c) => {
        const b = el('button', 'dot' + (it.color === c ? ' on' : '')); b.style.setProperty('--c', c); b.setAttribute('aria-label', 'Color ' + c);
        b.onclick = () => { it.color = c; layoutItem(it); scheduleSave(); row.querySelectorAll('.dot').forEach((d) => d.classList.toggle('on', d === b)); };
        row.append(b);
      });
      body.append(el('div', 'opt-label', 'Color'), row);
    }
    if (it.kind === 'arrow') {
      const row = el('div', 'opt-row dirs');
      ARROW_DIRS.forEach((d) => {
        const b = el('button', 'dir' + (it.dir === d ? ' on' : ''), d); b.setAttribute('aria-label', 'Point ' + d);
        b.onclick = () => { it.dir = d; layoutItem(it); scheduleSave(); row.querySelectorAll('.dir').forEach((x) => x.classList.toggle('on', x === b)); };
        row.append(b);
      });
      body.append(el('div', 'opt-label', 'Points'), row);
    }
    if (it.kind === 'redact' || it.kind === 'blur') {
      body.append(el('p', 'muted small', it.kind === 'redact'
        ? 'When you export, this part is blacked out and the words under it are removed for good. That page becomes a picture.'
        : 'When you export, this part is pixelated so it can\'t be read. That page becomes a picture.'));
    }
    $('optSheet').hidden = false;
  }
  $('optClose').onclick = () => { $('optSheet').hidden = true; };

  function addItem(props, isNew = true) {
    const it = { ...props, id: nextId++ };
    const node = el('div', 'item ' + it.type + (it.kind && it.type !== 'slot' ? ' ' + it.kind : '') + (it.locked ? ' locked' : ''));
    if (it.type === 'sig') { const im = el('img'); im.src = it.src; im.alt = ''; node.append(im); }
    else if (it.type === 'slot') node.append(el('span', 'slot-tag'));
    else if (it.type === 'box') {
      node.append(el('div', 'box-in'));
      if (it.kind === 'arrow') { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); s.setAttribute('class', 'arrow-svg'); node.append(s); }
    }
    else node.append(el('span'));
    const del = el('div', 'h del', '×');
    const rs = el('div', 'h rs', '⤡');
    node.append(del, rs);
    const ed = el('div', 'h ed', '✎');
    ed.addEventListener('pointerdown', (e) => { e.stopPropagation(); editItem(it); });
    node.append(ed);
    it.el = node;
    pages[it.page].layer.append(node);
    items.push(it);
    layoutItem(it);
    bindDrag(it, del, rs);
    if (isNew) { select(it); scheduleSave(); }
  }

  function layoutItem(it) {
    const s = it.el.style, pg = pages[it.page];
    s.left = it.x * 100 + '%'; s.top = it.y * 100 + '%';
    if (it.type === 'sig') { s.width = it.w * 100 + '%'; s.height = it.h * 100 + '%'; }
    else if (it.type === 'slot') {
      s.width = it.w * 100 + '%'; s.height = it.h * 100 + '%';
      it.el.querySelector('.slot-tag').textContent = `${slotName(it.who)} · ${SLOT_WORDS[it.kind] || 'Sign'}`;
    }
    else if (it.type === 'box') {
      s.width = it.w * 100 + '%'; s.height = it.h * 100 + '%';
      const k = pg.el.clientWidth / pg.w; // CSS px per PDF point
      const sw = strokeW(pg.w) * k;
      const inner = it.el.querySelector('.box-in');
      s.setProperty('--c', it.color || '#000');
      inner.style.borderWidth = (it.kind === 'rect' || it.kind === 'ellipse') ? sw + 'px' : '';
      if (it.kind === 'arrow') {
        const W = it.w * pg.el.clientWidth, H = it.h * pg.el.clientHeight;
        const svg = it.el.querySelector('svg');
        svg.setAttribute('viewBox', `0 0 ${Math.max(W, 1)} ${Math.max(H, 1)}`);
        const [x1, y1, x2, y2] = arrowEnds(it.dir, sw, sw, Math.max(W - 2 * sw, 1), Math.max(H - 2 * sw, 1));
        const [h1, h2] = arrowHead(x1, y1, x2, y2, sw);
        svg.innerHTML = `<path d="M${x1} ${y1}L${x2} ${y2}M${h1[0]} ${h1[1]}L${x2} ${y2}L${h2[0]} ${h2[1]}" fill="none" stroke="${it.color}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round"/>`;
      }
    }
    else {
      it.el.querySelector('span').textContent = it.text;
      s.fontSize = it.fs * pg.el.clientWidth + 'px';
      if (it.type === 'stamp') s.setProperty('--c', it.color || '#dc2626');
    }
  }

  function editItem(it) {
    if (it.locked) { toast(tw('dateLocked'), 4000); return; }
    if (it.type === 'slot') { toast(`${slotName(it.who)} signs here. Drag it to move it, ⤡ to resize, × to remove it.`, 4000); return; }
    if (it.type === 'text') editText(it);
    else if (it.type === 'box' || it.type === 'stamp') openItemOptions(it);
    else openPicker(it);
  }

  function editText(it) {
    const t = prompt('Edit text:', it.text);
    if (t === null) return;
    if (!t.trim()) { removeItem(it); return; }
    it.text = t; layoutItem(it); scheduleSave();
  }

  function removeItem(it) {
    it.el.remove(); items = items.filter((x) => x !== it);
    if (selected === it) selected = null;
    scheduleSave();
    refreshGuide();
  }

  function select(it) {
    if (selected && selected !== it) selected.el.classList.remove('selected');
    selected = it;
    if (it) it.el.classList.add('selected');
  }

  function bindDrag(it, del, rs) {
    if (it.locked) { it.el.addEventListener('pointerdown', (e) => { e.stopPropagation(); e.preventDefault(); toast(tw('dateLocked'), 4000); }); return; }
    del.addEventListener('pointerdown', (e) => { e.stopPropagation(); removeItem(it); });

    // move
    it.el.addEventListener('pointerdown', (e) => {
      if (e.target === del || e.target === rs || e.target.classList.contains('ed')) return;
      e.preventDefault();
      const wasSelected = selected === it;
      select(it);
      const r = pages[it.page].el.getBoundingClientRect();
      const sx = e.clientX, sy = e.clientY, ox = it.x, oy = it.y;
      let moved = false;
      it.el.setPointerCapture(e.pointerId);
      const move = (ev) => {
        const dx = (ev.clientX - sx) / r.width, dy = (ev.clientY - sy) / r.height;
        if (Math.abs(ev.clientX - sx) + Math.abs(ev.clientY - sy) > 4) moved = true;
        const ir = it.el.getBoundingClientRect();
        it.x = clamp(ox + dx, 0, Math.max(0, 1 - ir.width / r.width));
        it.y = clamp(oy + dy, 0, Math.max(0, 1 - ir.height / r.height));
        layoutItem(it);
      };
      const up = () => {
        it.el.removeEventListener('pointermove', move);
        it.el.removeEventListener('pointerup', up);
        it.el.removeEventListener('pointercancel', up);
        if (moved) scheduleSave();
        else if (wasSelected) editItem(it);
      };
      it.el.addEventListener('pointermove', move);
      it.el.addEventListener('pointerup', up);
      it.el.addEventListener('pointercancel', up);
    });

    // resize
    rs.addEventListener('pointerdown', (e) => {
      e.stopPropagation(); e.preventDefault();
      const pg = pages[it.page], r = pg.el.getBoundingClientRect();
      const sx = e.clientX, sy = e.clientY, ow = it.w, oh = it.h, ofs = it.fs, startW = it.el.getBoundingClientRect().width;
      rs.setPointerCapture(e.pointerId);
      const move = (ev) => {
        const dx = ev.clientX - sx;
        if (it.type === 'box' || it.type === 'slot') {
          it.w = clamp(ow + dx / r.width, 0.02, 1 - it.x);
          it.h = clamp(oh + (ev.clientY - sy) / r.height, 0.008, 1 - it.y);
        } else if (it.type === 'sig') {
          it.w = clamp(ow + dx / r.width, 0.05, 1 - it.x);
          it.h = (it.w * pg.w * it.ratio) / pg.h;
        } else {
          const k = Math.max(0.2, (startW + dx) / startW);
          it.fs = clamp(ofs * k, 0.006, 0.2);
        }
        layoutItem(it);
      };
      const up = () => { rs.removeEventListener('pointermove', move); rs.removeEventListener('pointerup', up); rs.removeEventListener('pointercancel', up); scheduleSave(); };
      rs.addEventListener('pointermove', move); rs.addEventListener('pointerup', up); rs.addEventListener('pointercancel', up);
    });
  }

  $('pages').addEventListener('pointerdown', (e) => { if (!e.target.closest('.item')) select(null); });
  window.addEventListener('resize', () => items.forEach(layoutItem));

  // ---------- freehand drawing ----------
  const NS = 'http://www.w3.org/2000/svg';
  const pathD = (pts) => pts.length === 1
    ? `M${pts[0][0]} ${pts[0][1]}l0.01 0`
    : 'M' + pts.map((p) => `${p[0].toFixed(2)} ${p[1].toFixed(2)}`).join('L');
  function strokeEl(k) {
    const pth = document.createElementNS(NS, 'path');
    pth.setAttribute('fill', 'none'); pth.setAttribute('stroke', k.color); pth.setAttribute('stroke-width', k.w);
    pth.setAttribute('stroke-linecap', 'round'); pth.setAttribute('stroke-linejoin', 'round');
    pth.setAttribute('d', pathD(k.pts));
    return pth;
  }
  function renderInk(pi) {
    const svg = pages[pi].svg; svg.innerHTML = '';
    inks.filter((k) => k.page === pi).forEach((k) => svg.append(strokeEl(k)));
  }
  function bindDraw(pageEl, pi) {
    pageEl.addEventListener('pointerdown', (e) => {
      if (!drawMode) return;
      e.preventDefault();
      const pg = pages[pi], r = pageEl.getBoundingClientRect();
      const pt = (ev) => [clamp((ev.clientX - r.left) / r.width, 0, 1) * pg.w, clamp((ev.clientY - r.top) / r.height, 0, 1) * pg.h];
      const k = { page: pi, color: penColor, w: penWidth, pts: [pt(e)] };
      inks.push(k);
      const pth = strokeEl(k); pg.svg.append(pth);
      pageEl.setPointerCapture(e.pointerId);
      const move = (ev) => {
        const evs = ev.getCoalescedEvents ? ev.getCoalescedEvents() : [ev];
        for (const x of (evs.length ? evs : [ev])) k.pts.push(pt(x));
        pth.setAttribute('d', pathD(k.pts));
      };
      const up = () => {
        pageEl.removeEventListener('pointermove', move); pageEl.removeEventListener('pointerup', up); pageEl.removeEventListener('pointercancel', up);
        scheduleSave();
      };
      pageEl.addEventListener('pointermove', move); pageEl.addEventListener('pointerup', up); pageEl.addEventListener('pointercancel', up);
    });
  }
  function enterDraw() {
    if (!pages.length) return;
    drawMode = true; select(null);
    $('pages').classList.add('drawing'); $('drawBar').hidden = false; $('tools').hidden = true;
  }
  function exitDraw() {
    drawMode = false;
    $('pages').classList.remove('drawing'); $('drawBar').hidden = true; $('tools').hidden = false;
  }
  function markPen() {
    document.querySelectorAll('#drawBar [data-color]').forEach((b) => b.classList.toggle('on', b.dataset.color === penColor));
    document.querySelectorAll('#drawBar [data-size]').forEach((b) => b.classList.toggle('on', +b.dataset.size === penWidth));
  }
  $('addDraw').onclick = () => { penColor = '#000000'; markPen(); enterDraw(); };
  $('drawDone').onclick = exitDraw;
  $('drawUndo').onclick = () => { const k = inks.pop(); if (k) { renderInk(k.page); scheduleSave(); } };
  document.querySelectorAll('#drawBar [data-color]').forEach((b) => { b.onclick = () => { penColor = b.dataset.color; markPen(); }; });
  document.querySelectorAll('#drawBar [data-size]').forEach((b) => { b.onclick = () => { penWidth = +b.dataset.size; markPen(); }; });
  const hexRgb = (h) => { const n = parseInt(h.slice(1), 16); return PDFLib.rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255); };

  // Item geometry in displayed PDF points (y down from top-left of the page as shown).
  function geom(it) {
    const pg = pages[it.page];
    const L = it.x * pg.w, T = it.y * pg.h;
    if (it.type === 'sig' || it.type === 'box' || it.type === 'slot') return { L, T, W: it.w * pg.w, H: it.h * pg.h };
    return { L, T, size: it.fs * pg.w, lines: it.text.split('\n') };
  }
  // Stamp box in displayed page points, given the width of its words at that size.
  function stampGeom(it, textW) {
    const g = geom(it), s = g.size;
    return { L: g.L, T: g.T, size: s, W: textW + 2 * STAMP_PAD_X * s + 2 * STAMP_BORDER * s, H: s + 2 * STAMP_PAD_Y * s + 2 * STAMP_BORDER * s, bw: STAMP_BORDER * s };
  }

  async function closeEditor() {
    await saveNow();
    exitDraw();
    endGuide(true);
    pdfBytes = null; pages = []; items = []; inks = []; docId = null; selected = null; docInbox = null; docSign = null; docSigners = []; signedHere = []; inPerson = null; signerFiles = [];
    settings = { wm: null, pn: null };
    $('pages').innerHTML = '';
    show('home');
  }
  $('edBack').onclick = closeEditor;

  // ---------- phone Back button ----------
  window.addEventListener('popstate', () => {
    const openSheetEl = document.querySelector('.sheet:not([hidden])');
    if (QS.hooks.back && QS.hooks.back()) { /* a tools screen or the QR camera closed */ }
    else if (drawMode) exitDraw();
    else if (openSheetEl) openSheetEl.hidden = true;
    else {
      const cur = currentScreen();
      if (cur === 'sigScreen') leavePad();
      else if (cur === 'editor') closeEditor();
      else if (cur !== 'home') show('home');
    }
    if (currentScreen() !== 'home' && !history.state) history.pushState({ qs: 1 }, '');
  });

  // ---------- export PDF ----------
  const safeText = (s) => s.replace(/[^\x20-\x7E\xA0-\xFF]/g, '?');

  // Map a point on the displayed page (points, y down) into the PDF's own coordinates.
  function toPdf(px, py, box, rot) {
    const { x: x0, y: y0, width: W, height: H } = box;
    switch (rot) {
      case 90: return { x: x0 + py, y: y0 + px };
      case 180: return { x: x0 + W - px, y: y0 + py };
      case 270: return { x: x0 + W - py, y: y0 + H - px };
      default: return { x: x0 + px, y: y0 + H - py };
    }
  }

  // An axis-aligned rectangle given in displayed points, drawn on a page with any /Rotate.
  function rectPdf(page, L, T, W, H, box, rot, style) {
    const a = toPdf(L, T, box, rot), b = toPdf(L + W, T + H, box, rot);
    page.drawRectangle({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(b.x - a.x), height: Math.abs(b.y - a.y), ...style });
  }
  const isHider = (it) => it.type === 'box' && (it.kind === 'redact' || it.kind === 'blur');
  // Scale for turning a page into a picture: about 280 dpi, at most ~9 megapixels.
  const rasterScale = (pg) => Math.min(3.9, Math.sqrt(9e6 / (pg.w * pg.h)));
  const canvasBytes = (c, type = 'image/jpeg', q = 0.9) => new Promise((res, rej) => c.toBlob(async (b) => {
    if (!b) { rej(new Error('Could not create the image')); return; }
    res(new Uint8Array(await b.arrayBuffer()));
  }, type, q));

  // Takes the named form fields out of a PDF: their widgets off every page, the fields out of
  // the form (and its calculation order). Deletes no object, so nothing is left pointing at
  // a missing one.
  function detachFields(doc, names) {
    const { PDFRef, PDFName, PDFArray } = PDFLib;
    const form = doc.getForm();
    const fields = form.getFields().filter((f) => names.has(f.getName()));
    const gone = new Set();
    for (const fld of fields) {
      gone.add(String(fld.ref));
      for (const w of fld.acroField.getWidgets()) { const r = doc.context.getObjectRef(w.dict); if (r) gone.add(String(r)); }
    }
    if (!gone.size) return 0;
    const strip = (arr) => {
      if (!(arr instanceof PDFArray)) return;
      for (let i = arr.size() - 1; i >= 0; i--) { const v = arr.get(i); if (v instanceof PDFRef && gone.has(String(v))) arr.remove(i); }
    };
    for (const pg of doc.getPages()) strip(pg.node.lookup(PDFName.of('Annots')));
    for (const fld of fields) { try { form.acroForm.removeField(fld.acroField); } catch (e) { /* not listed there */ } }
    const acro = doc.catalog.lookup(PDFName.of('AcroForm'));
    if (acro) { strip(acro.lookup(PDFName.of('Fields'))); strip(acro.lookup(PDFName.of('CO'))); }
    return fields.length;
  }

  // Builds the PDF: the original pages plus everything placed on them.
  // opts.onlyPages: a Set of page indexes whose marks are drawn (page tools use it to fix
  // marks into the pages they rotate or split); otherwise all pages, plus the watermark and
  // page numbers. Pages with Redact or Blur become pictures, so what they cover is gone.
  async function buildPdf(opts = {}) {
    const only = opts.onlyPages || null, extras = !only;
    const { PDFDocument, StandardFonts, rgb, degrees, BlendMode } = PDFLib;
    const want = (pi) => !only || only.has(pi);
    const doc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
    const font = await doc.embedFont(StandardFonts.Helvetica);
    let bold = null;
    const getBold = async () => bold || (bold = await doc.embedFont(StandardFonts.HelveticaBold));
    const hidden = [...new Set(items.filter((it) => isHider(it) && want(it.page)).map((it) => it.page))].sort((a, b) => a - b);
    for (const pi of hidden) {
      const pg = pages[pi];
      const c = await composePage(pi, rasterScale(pg), { marks: false, extras: false });
      const img = await doc.embedJpg(await canvasBytes(c, 'image/jpeg', 0.9));
      c.width = c.height = 0;
      const np = doc.insertPage(pi, [pg.w, pg.h]);
      np.drawImage(img, { x: 0, y: 0, width: pg.w, height: pg.h });
      doc.removePage(pi + 1);
    }
    // Guided fields that were filled leave the signed copy, so their empty boxes never print
    // over what fills them. Taken off each page and out of the form, and nothing deleted:
    // pdf-lib's removeField deleted the widgets but left pages listing them, which readers
    // report as "cannot find object in xref" (seen 2026-12-26 in his first signed copy).
    if (extras && guide) {
      const done = filledFieldNames();
      if (done.size && doc.catalog.lookup(PDFLib.PDFName.of('AcroForm'))) {
        try { detachFields(doc, done); } catch (e) { console.warn('Quick Sign: could not remove filled fields', e); }
      }
    }
    const imgCache = new Map();
    const docPages = doc.getPages();
    for (const it of items) {
      if (!want(it.page)) continue;
      const page = docPages[it.page];
      const rot = ((page.getRotation().angle % 360) + 360) % 360;
      const box = page.getCropBox();
      const pgW = pages[it.page].w;
      const g = geom(it);
      if (it.type === 'sig') {
        if (!imgCache.has(it.src)) imgCache.set(it.src, await doc.embedPng(it.src));
        const p = toPdf(g.L, g.T + g.H, box, rot);
        page.drawImage(imgCache.get(it.src), { x: p.x, y: p.y, width: g.W, height: g.H, rotate: degrees(rot) });
      } else if (it.type === 'text') {
        g.lines.forEach((line, i) => {
          if (!line) return;
          const p = toPdf(g.L, g.T + g.size * (BASELINE + i), box, rot);
          page.drawText(safeText(line), { x: p.x, y: p.y, size: g.size, font, color: rgb(0, 0, 0), rotate: degrees(rot) });
        });
      } else if (it.type === 'stamp') {
        const B = await getBold(), t = safeText(it.text), s = it.fs * pgW;
        const sg = stampGeom(it, B.widthOfTextAtSize(t, s)), col = hexRgb(it.color || '#dc2626');
        rectPdf(page, sg.L + sg.bw / 2, sg.T + sg.bw / 2, sg.W - sg.bw, sg.H - sg.bw, box, rot, { borderColor: col, borderWidth: sg.bw });
        const p = toPdf(sg.L + sg.bw + STAMP_PAD_X * s, sg.T + sg.bw + STAMP_PAD_Y * s + s * BASELINE, box, rot);
        page.drawText(t, { x: p.x, y: p.y, size: s, font: B, color: col, rotate: degrees(rot) });
      } else if (it.type === 'box' && !isHider(it)) {
        const sw = strokeW(pgW), col = hexRgb(it.color || '#000000');
        if (it.kind === 'highlight') rectPdf(page, g.L, g.T, g.W, g.H, box, rot, { color: col, opacity: 0.4, blendMode: BlendMode.Multiply });
        else if (it.kind === 'rect') rectPdf(page, g.L + sw / 2, g.T + sw / 2, g.W - sw, g.H - sw, box, rot, { borderColor: col, borderWidth: sw });
        else if (it.kind === 'ellipse') {
          const c = toPdf(g.L + g.W / 2, g.T + g.H / 2, box, rot), swap = rot === 90 || rot === 270;
          const rx = Math.max(g.W / 2 - sw / 2, 1), ry = Math.max(g.H / 2 - sw / 2, 1);
          page.drawEllipse({ x: c.x, y: c.y, xScale: swap ? ry : rx, yScale: swap ? rx : ry, borderColor: col, borderWidth: sw });
        } else if (it.kind === 'arrow') {
          const [x1, y1, x2, y2] = arrowEnds(it.dir, g.L + sw, g.T + sw, Math.max(g.W - 2 * sw, 1), Math.max(g.H - 2 * sw, 1));
          const [h1, h2] = arrowHead(x1, y1, x2, y2, sw);
          const line = (a, b) => page.drawLine({ start: toPdf(a[0], a[1], box, rot), end: toPdf(b[0], b[1], box, rot), thickness: sw, color: col, lineCap: PDFLib.LineCapStyle.Round });
          line([x1, y1], [x2, y2]); line(h1, [x2, y2]); line(h2, [x2, y2]);
        }
      }
    }
    // Spots marked for other signers become their fields (remi_sig_1 ...) in the copy that is
    // sent on, so their link guides them there. Not drawn; left out of other exports.
    if (opts.slots) {
      const slots = items.filter((it) => it.type === 'slot' && want(it.page));
      if (slots.length) {
        const form = doc.getForm();
        const used = new Set(form.getFields().map((f) => f.getName()));
        const count = {};
        for (const it of slots) {
          const page = docPages[it.page];
          const rot = ((page.getRotation().angle % 360) + 360) % 360;
          const box = page.getCropBox(), g = geom(it);
          const a = toPdf(g.L, g.T, box, rot), b = toPdf(g.L + g.W, g.T + g.H, box, rot);
          const base = `${it.who}_${it.kind}`;
          let name;
          do { count[base] = (count[base] || 0) + 1; name = `${base}_${count[base]}`; } while (used.has(name));
          used.add(name);
          const f = form.createTextField(name);
          f.addToPage(page, { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(b.x - a.x), height: Math.abs(b.y - a.y), borderWidth: 1, borderColor: rgb(0.6, 0.6, 0.6) });
          // No white fill over what is printed under the spot.
          for (const w of f.acroField.getWidgets()) { const mk = w.getAppearanceCharacteristics(); if (mk) mk.dict.delete(PDFLib.PDFName.of('BG')); }
        }
      }
    }
    for (const k of inks) {
      if (!want(k.page)) continue;
      const page = docPages[k.page];
      const rot = ((page.getRotation().angle % 360) + 360) % 360;
      const box = page.getCropBox();
      const color = hexRgb(k.color);
      const P = k.pts.map(([x, y]) => toPdf(x, y, box, rot));
      if (P.length === 1) { page.drawCircle({ x: P[0].x, y: P[0].y, size: k.w / 2, color }); continue; }
      for (let i = 1; i < P.length; i++) {
        page.drawLine({ start: P[i - 1], end: P[i], thickness: k.w, color, lineCap: PDFLib.LineCapStyle.Round });
      }
    }
    if (extras && (settings.wm || settings.pn)) {
      const B = await getBold();
      docPages.forEach((page, pi) => {
        const pg = pages[pi];
        const rot = ((page.getRotation().angle % 360) + 360) % 360;
        const box = page.getCropBox();
        const wm = settings.wm;
        if (wm && wm.text) {
          const t = safeText(wm.text), L = wmLayout(wm, pg.w, pg.h, B.widthOfTextAtSize(t, 1));
          const p = toPdf(L.x, L.y, box, rot);
          page.drawText(t, { x: p.x, y: p.y, size: L.size, font: B, color: hexRgb(WM_COLORS[wm.color] || WM_COLORS.gray), opacity: wm.opacity, rotate: degrees(rot + L.ang * 180 / Math.PI) });
        }
        if (settings.pn) {
          const t = pnText(settings.pn, pi, pages.length), L = pnLayout(settings.pn, pg.w, pg.h, font.widthOfTextAtSize(t, 1));
          const p = toPdf(L.x, L.y, box, rot);
          page.drawText(t, { x: p.x, y: p.y, size: L.size, font, color: rgb(0.2, 0.2, 0.2), rotate: degrees(rot) });
        }
      });
    }
    return doc.save();
  }

  // ---------- watermark & page numbers ----------
  const WM_COLORS = { gray: '#64748b', red: '#dc2626', blue: '#1d4ed8' };
  // Where the watermark goes on a w x h page (points, y down). widthAt1 = width of the
  // words at size 1. Returns the start of the baseline and the angle (counter-clockwise).
  function wmLayout(wm, w, h, widthAt1) {
    const diag = wm.diagonal !== false;
    let size = ({ s: 0.07, m: 0.11, l: 0.16 }[wm.size] || 0.11) * Math.min(w, h) * (diag ? 1.3 : 1);
    const maxLen = (diag ? Math.hypot(w, h) : w) * 0.82;
    if (widthAt1 * size > maxLen) size = maxLen / widthAt1;
    const ang = diag ? Math.atan2(h, w) : 0, tw = widthAt1 * size;
    const d = [Math.cos(ang), -Math.sin(ang)], down = [Math.sin(ang), Math.cos(ang)];
    return { size, ang, x: w / 2 - d[0] * tw / 2 + down[0] * size * 0.35, y: h / 2 - d[1] * tw / 2 + down[1] * size * 0.35 };
  }
  function pnText(pn, i, n) {
    const s = pn.start || 1, k = i + s, N = n + s - 1;
    return pn.fmt === 'n' ? String(k) : pn.fmt === 'page' ? `Page ${k} of ${N}` : `${k} of ${N}`;
  }
  function pnLayout(pn, w, h, widthAt1) {
    const size = Math.max(8, 0.017 * w), tw = widthAt1 * size, m = Math.max(18, 0.035 * h);
    const top = pn.pos === 'tr';
    const x = pn.pos === 'bc' ? (w - tw) / 2 : w - m - tw;
    return { size, x, y: top ? m + size * 0.8 : h - m };
  }
  let measureCtx = null;
  const measureAt1 = (text, isBold) => {
    measureCtx = measureCtx || document.createElement('canvas').getContext('2d');
    measureCtx.font = `${isBold ? 'bold ' : ''}100px Helvetica, Arial, sans-serif`;
    return measureCtx.measureText(text).width / 100;
  };
  // Show the watermark and page numbers over the pages, as they will print.
  function renderExtras() {
    pages.forEach((pg, i) => {
      const box = pg.extra; if (!box) return;
      box.innerHTML = '';
      const k = pg.el.clientWidth / pg.w;
      const wm = settings.wm;
      if (wm && wm.text) {
        const L = wmLayout(wm, pg.w, pg.h, measureAt1(wm.text, true));
        const d = el('div', 'wm', wm.text);
        d.style.fontSize = L.size * k + 'px'; d.style.color = WM_COLORS[wm.color] || WM_COLORS.gray; d.style.opacity = wm.opacity;
        d.style.transform = `translate(-50%, -50%) rotate(${-L.ang}rad)`;
        box.append(d);
      }
      if (settings.pn) {
        const t = pnText(settings.pn, i, pages.length), L = pnLayout(settings.pn, pg.w, pg.h, measureAt1(t, false));
        const d = el('div', 'pn', t);
        d.style.fontSize = L.size * k + 'px'; d.style.left = L.x / pg.w * 100 + '%'; d.style.top = (L.y - L.size * BASELINE) / pg.h * 100 + '%';
        box.append(d);
      }
    });
  }
  window.addEventListener('resize', renderExtras);

  // Average each block of a region so it can't be read (Blur).
  function pixelate(ctx, X, Y, W, H, block) {
    const cw = ctx.canvas.width, ch = ctx.canvas.height;
    X = Math.max(0, X); Y = Math.max(0, Y); W = Math.min(W, cw - X); H = Math.min(H, ch - Y);
    if (W <= 0 || H <= 0) return;
    const img = ctx.getImageData(X, Y, W, H), d = img.data;
    for (let by = 0; by < H; by += block) for (let bx = 0; bx < W; bx += block) {
      const ex = Math.min(bx + block, W), ey = Math.min(by + block, H);
      let r = 0, g = 0, b = 0, n = 0;
      for (let y = by; y < ey; y++) for (let x = bx; x < ex; x++) { const o = (y * W + x) * 4; r += d[o]; g += d[o + 1]; b += d[o + 2]; n++; }
      r /= n; g /= n; b /= n;
      for (let y = by; y < ey; y++) for (let x = bx; x < ex; x++) { const o = (y * W + x) * 4; d[o] = r; d[o + 1] = g; d[o + 2] = b; d[o + 3] = 255; }
    }
    ctx.putImageData(img, X, Y);
  }

  // One page as a picture at scale S (1 = 72 dpi). Redact and Blur are always applied;
  // o.marks: signatures, text, shapes and drawing; o.extras: watermark and page numbers.
  async function composePage(pi, S, o = {}) {
    const marks = o.marks !== false, extras = o.extras !== false;
    const pg = pages[pi];
    const vp = pg.pdfPage.getViewport({ scale: S });
    const c = el('canvas');
    c.width = Math.floor(vp.width); c.height = Math.floor(vp.height);
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
    await pg.pdfPage.render({ canvasContext: ctx, viewport: vp }).promise;
    const mine = items.filter((x) => x.page === pi);
    for (const it of mine.filter(isHider)) {
      const g = geom(it);
      const X = Math.floor(g.L * S), Y = Math.floor(g.T * S), W = Math.ceil(g.W * S), H = Math.ceil(g.H * S);
      if (it.kind === 'redact') { ctx.fillStyle = '#000'; ctx.fillRect(X, Y, W, H); }
      else pixelate(ctx, X, Y, W, H, Math.max(8, Math.round(c.width / 40)));
    }
    if (marks) {
      const imgCache = new Map();
      for (const it of mine) {
        const g = geom(it);
        if (it.type === 'sig') {
          if (!imgCache.has(it.src)) imgCache.set(it.src, await loadImg(it.src));
          ctx.drawImage(imgCache.get(it.src), g.L * S, g.T * S, g.W * S, g.H * S);
        } else if (it.type === 'text') {
          ctx.fillStyle = '#000'; ctx.textBaseline = 'alphabetic';
          ctx.font = `${g.size * S}px Helvetica, Arial, sans-serif`;
          g.lines.forEach((line, k) => ctx.fillText(line, g.L * S, (g.T + g.size * (BASELINE + k)) * S));
        } else if (it.type === 'stamp') {
          const s = it.fs * pg.w;
          ctx.font = `bold ${s * S}px Helvetica, Arial, sans-serif`; ctx.textBaseline = 'alphabetic';
          const sg = stampGeom(it, ctx.measureText(it.text).width / S);
          ctx.strokeStyle = ctx.fillStyle = it.color || '#dc2626'; ctx.lineWidth = sg.bw * S;
          ctx.strokeRect((sg.L + sg.bw / 2) * S, (sg.T + sg.bw / 2) * S, (sg.W - sg.bw) * S, (sg.H - sg.bw) * S);
          ctx.fillText(it.text, (sg.L + sg.bw + STAMP_PAD_X * s) * S, (sg.T + sg.bw + STAMP_PAD_Y * s + s * BASELINE) * S);
        } else if (it.type === 'box' && !isHider(it)) {
          const sw = strokeW(pg.w);
          ctx.save();
          ctx.strokeStyle = ctx.fillStyle = it.color || '#000'; ctx.lineWidth = sw * S; ctx.lineCap = ctx.lineJoin = 'round';
          if (it.kind === 'highlight') { ctx.globalAlpha = 0.4; ctx.globalCompositeOperation = 'multiply'; ctx.fillRect(g.L * S, g.T * S, g.W * S, g.H * S); }
          else if (it.kind === 'rect') ctx.strokeRect((g.L + sw / 2) * S, (g.T + sw / 2) * S, (g.W - sw) * S, (g.H - sw) * S);
          else if (it.kind === 'ellipse') {
            ctx.beginPath();
            ctx.ellipse((g.L + g.W / 2) * S, (g.T + g.H / 2) * S, Math.max(g.W / 2 - sw / 2, 1) * S, Math.max(g.H / 2 - sw / 2, 1) * S, 0, 0, Math.PI * 2);
            ctx.stroke();
          } else if (it.kind === 'arrow') {
            const [x1, y1, x2, y2] = arrowEnds(it.dir, g.L + sw, g.T + sw, Math.max(g.W - 2 * sw, 1), Math.max(g.H - 2 * sw, 1));
            const [h1, h2] = arrowHead(x1, y1, x2, y2, sw);
            ctx.beginPath(); ctx.moveTo(x1 * S, y1 * S); ctx.lineTo(x2 * S, y2 * S);
            ctx.moveTo(h1[0] * S, h1[1] * S); ctx.lineTo(x2 * S, y2 * S); ctx.lineTo(h2[0] * S, h2[1] * S);
            ctx.stroke();
          }
          ctx.restore();
        }
      }
      ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      for (const k of inks.filter((x) => x.page === pi)) {
        ctx.strokeStyle = k.color; ctx.lineWidth = k.w * S;
        ctx.beginPath(); ctx.moveTo(k.pts[0][0] * S, k.pts[0][1] * S);
        if (k.pts.length === 1) ctx.lineTo(k.pts[0][0] * S + 0.01, k.pts[0][1] * S);
        for (const [x, y] of k.pts.slice(1)) ctx.lineTo(x * S, y * S);
        ctx.stroke();
      }
    }
    if (extras) {
      const wm = settings.wm;
      if (wm && wm.text) {
        const L = wmLayout(wm, pg.w, pg.h, measureAt1(wm.text, true));
        ctx.save();
        ctx.translate(L.x * S, L.y * S); ctx.rotate(-L.ang);
        ctx.globalAlpha = wm.opacity; ctx.fillStyle = WM_COLORS[wm.color] || WM_COLORS.gray;
        ctx.font = `bold ${L.size * S}px Helvetica, Arial, sans-serif`; ctx.textBaseline = 'alphabetic';
        ctx.fillText(wm.text, 0, 0);
        ctx.restore();
      }
      if (settings.pn) {
        const t = pnText(settings.pn, pi, pages.length), L = pnLayout(settings.pn, pg.w, pg.h, measureAt1(t, false));
        ctx.fillStyle = '#333'; ctx.font = `${L.size * S}px Helvetica, Arial, sans-serif`; ctx.textBaseline = 'alphabetic';
        ctx.fillText(t, L.x * S, L.y * S);
      }
    }
    return c;
  }

  $('expPdf').onclick = async () => {
    if (!pdfBytes) return;
    exitDraw();
    select(null); busy('Creating PDF…');
    try {
      const out = await buildPdf();
      await saveNow({ exported: Date.now() });
      const file = new File([out], baseName() + '-signed.pdf', { type: 'application/pdf' });
      openSheet([file], 'PDF ready');
      if (QS.hooks.afterExport) QS.hooks.afterExport(file, { source: 'export', docId });
    } catch (err) { console.error(err); toast('PDF export failed: ' + (err.message || err)); }
    finally { busy(''); }
  };

  // ---------- export JPEG ----------
  $('expJpg').onclick = async () => {
    if (!pages.length) return;
    select(null); busy('Creating images…');
    try {
      const files = [];
      const S = 2; // ~144 dpi
      for (let i = 0; i < pages.length; i++) {
        busy(`Creating image ${i + 1} of ${pages.length}…`);
        const c = await composePage(i, S);
        const blob = await new Promise((res) => c.toBlob(res, 'image/jpeg', 0.92));
        const suffix = pages.length > 1 ? `-p${i + 1}` : '';
        files.push(new File([blob], `${baseName()}-signed${suffix}.jpg`, { type: 'image/jpeg' }));
      }
      saveNow({ exported: Date.now() });
      openSheet(files, files.length > 1 ? `${files.length} JPEGs ready` : 'JPEG ready');
    } catch (err) { console.error(err); toast('JPEG export failed'); }
    finally { busy(''); }
  };

  // ---------- Complete: send the signed PDF back on the same email thread ----------
  // Sends once (2026-12-26: his first real test sent the signed reply twice, a minute
  // apart). The button is off while a send is under way; a document already sent asks
  // before sending again; and a send that seems to fail is checked against the Inbox
  // first, because the reply may have gone and only the answer been lost: a completed
  // email leaves the Inbox list. The key lets a script that has the update ignore a repeat.
  let completing = false;
  const scriptUrl = (dep) => `https://script.google.com/macros/s/${dep}/exec`;
  $('edComplete').onclick = async () => {
    // Taken before anything waits: a second tap that lands while the first is still
    // reading the record or asking must not start a second send (2026-12-26: one reply
    // went out twice).
    if (!pdfBytes || !(docInbox || docSign || sendable()) || completing) return;
    completing = true; $('edComplete').disabled = true;
    let out = null, to = docInbox ? docInbox.from : '';
    try {
      exitDraw(); select(null);
      if (docSign) { await finishAsSigner(); return; }
      const rec = await getRecord().catch(() => null);
      const sentAt = rec && rec.completed;
      if (sentAt && !confirm(`You already sent this back on ${when(sentAt)}. Send it again?`)) return;
      if (!items.length && !inks.length && !confirm('Nothing has been added yet. Send it back anyway?')) return;
      // Other people have fields here: ask who signs next (or send it back as it is).
      const inbox = docInbox; // null for a PDF from anywhere else (shared, scanned, opened)
      const others = signersToAsk();
      if (!inbox && !others.length) return;
      let route = null;
      if (others.length) {
        const pick = await chooseNextSigner(others, inbox ? shortFrom(inbox.from) : null);
        if (!pick) return;
        if (pick.inPerson) { startInPerson(pick.inPerson); return; }
        if (pick.bulk) { await sendBulk(pick, inbox, sentAt); return; }
        if (pick.publicLink) { await makePublicLink(pick); return; }
        route = pick.next.length ? pick : null;
        if (!route && !inbox) return;
      } else if (!sentAt && !confirm(`Send the signed PDF back to ${shortFrom(inbox.from)}?`)) return;
      const key = (docId || (inbox && inbox.id) || 'doc') + (route ? ':route' : '') + (sentAt ? '#r' + Date.now() : '');
      busy(route ? `Sending to ${route.next[0].name}…` : 'Sending back…');
      out = await buildPdf(route ? { slots: true } : {});
      // Sent straight back through the Gmail script: sealed too, when the script can (v7).
      let sealIt = false;
      if (!route && inbox && !viaGmail(getInbox())) {
        try { sealIt = !!(await api('ping')).seal; } catch (e) { sealIt = false; }
        if (sealIt) { try { out = await prepareSeal(out); } catch (e) { sealIt = false; console.warn('Quick Sign: no seal slot', e); } }
      }
      const body = route
        ? { action: 'route', inPerson: await inPersonDoneNow(), id: inbox ? inbox.id : '', title: fileName, url: getInbox().url, by: route.by, name: baseName() + '-signed.pdf', pdf: toB64(out), key, next: route.next.map((x) => routeNext(x, route.opts)), ...(route.cc && route.cc.length ? { cc: route.cc } : {}), folder: (QS.drive && QS.drive.target(fileName, inbox && inbox.subject)) || null, ...routeOptsBody(route.opts), ...(await clientInfo()) }
        : { action: 'complete', id: inbox.id, name: baseName() + '-signed.pdf', pdf: toB64(out), key, ...(sealIt ? { seal: true } : {}), inPerson: await inPersonDoneNow() };
      let ref = '', upOld = false;
      try {
        const j = await apiPost(body);
        to = j.to || to; ref = j.ref || '';
        // A script from before uploads keeps no ask: say so rather than let it vanish.
        if (route && !j.up && route.next.some((x) => x.ask)) upOld = true;
        // A script from before v16 ignores the new options: say so rather than let them vanish.
        if (route && usesV16(route.opts) && j.needsEmailCode === undefined) upOld = true;
      } catch (e) {
        // An older script cannot send to other signers: nothing went, and Settings says how.
        if (route && /unknown action/i.test(String(e.message))) {
          writeJSON('qs.inboxOld', Date.now());
          throw new Error('your Gmail script needs one update to send PDFs to other signers. Settings → Gmail Inbox shows how');
        }
        // Did it go anyway? A completed email is no longer listed. (A PDF from anywhere else
        // has no email to look for.)
        if (!inbox) throw Object.assign(e, { unsure: true });
        let gone = false, known = false;
        try { const { items: now } = await api('list'); known = true; gone = !now.some((x) => x.id === inbox.id); } catch (e2) { /* still unknown */ }
        if (!gone) throw Object.assign(e, { unsure: !known });
      }
      if (route) {
        await saveNow({ completed: Date.now(), exported: Date.now(), routed: { to: route.next.map((x) => x.name), at: Date.now(), ref, title: inbox ? itemTitle(inbox) : baseName() } });
        const rest = route.next.length > 1 ? ` then ${route.next.slice(1).map((x) => x.name).join(', ')}` : '';
        busy(''); toast(`Sent to ${route.next[0].name}${rest}. When everyone has signed, ` + (inbox ? `the signed copy goes back to ${shortFrom(inbox.from)} on the same email.` : 'you and each signer get the signed copy by email.') + (upOld ? ' Your Gmail script is older, so some of what you chose (attached files, the email code, how long it works, language, passing it on) does not apply: paste the latest script (Settings → Gmail Inbox) for that.' : ''), upOld ? 14000 : 8000);
        closeEditor();
        return;
      }
      await saveNow({ completed: Date.now(), exported: Date.now() });
      busy(''); toast('Sent back to ' + shortFrom(to) + ' ✓', 3500);
      const done = { file: new File([out], baseName() + '-signed.pdf', { type: 'application/pdf' }), docId };
      closeEditor();
      if (QS.hooks.afterExport) QS.hooks.afterExport(done.file, { source: 'complete', docId: done.docId });
    } catch (e) {
      busy('');
      toast('Could not send: ' + e.message + (e.unsure ? '. It may have gone: check your email before trying again.' : '. It was not sent; you can try again.'), 9000);
    }
    finally { completing = false; $('edComplete').disabled = false; }
  };

  // Bulk send (2026-12-26): the same PDF as a separate request for each person in the first
  // signer's place, one route call each (no script change). The key per address means a send
  // tried again never asks anyone twice: the script answers a repeat with the first request.
  // The copies are kept on this document as one group, shown as one row in Out for signing.
  // From the Inbox, each copy is its own request (not a reply on that email, which would get
  // one reply per person), and the email leaves Waiting for you on this phone.
  const routeNext = (x, o) => ({ key: x.key, name: x.name, email: x.email, ...(x.phone ? { phone: x.phone } : {}), ...(x.code ? { code: x.code } : {}), ...(x.ask ? { ask: x.ask } : {}), ...(o && o.verify ? { verify: 'email' } : {}) });
  // The options of the send sheet as the script reads them (v16).
  const routeOptsBody = (o) => !o ? {} : { ...(o.expiresInDays ? { expiresInDays: o.expiresInDays } : {}), ...(o.reassign ? { reassign: true } : {}), ...(o.lang ? { lang: o.lang } : {}), ...(o.redirect ? { redirect: { done: o.redirect } } : {}) };
  const usesV16 = (o) => !!(o && (o.expiresInDays || o.verify || o.reassign || o.lang || o.redirect));
  // One public link (v16): made once, kept in a list on this phone (Settings → Public links),
  // where it can be copied again or turned off.
  async function makePublicLink(pick) {
    busy('Making the public link…');
    let j;
    try {
      const out = await buildPdf({ slots: true });
      const body = { action: 'publish', title: fileName, url: getInbox().url, by: pick.by, name: baseName() + '-signed.pdf', pdf: toB64(out),
        next: [{ public: true, key: pick.first.key, ...(pick.first.ask ? { ask: pick.first.ask } : {}), ...(pick.opts && pick.opts.lang ? { lang: pick.opts.lang } : {}) }, ...pick.rest.map((x) => routeNext(x, pick.opts))],
        ...(pick.cc && pick.cc.length ? { cc: pick.cc } : {}), folder: (QS.drive && QS.drive.target(fileName, null)) || null, ...routeOptsBody(pick.opts) };
      j = await apiPost(body);
    } catch (e) {
      busy('');
      if (/unknown action/i.test(String(e.message))) toast('Public links need the latest Gmail script (version 16). Settings shows how to update it.', 10000);
      else toast('Could not make the link: ' + e.message, 9000);
      return;
    }
    busy('');
    const links = readJSON('qs.publicLinks', []) || [];
    links.unshift({ pid: j.pid, link: j.link, title: baseName(), at: Date.now(), perDay: j.perDay || 20 });
    writeJSON('qs.publicLinks', links.slice(0, 30));
    await saveNow({ published: { pid: j.pid, link: j.link, at: Date.now() } });
    showPublicLink(j.link, baseName(), j.perDay || 20);
  }
  function showPublicLink(link, title, perDay) {
    const wrap = el('div', 'sheet route-sheet public-made');
    const cardEl = el('div', 'sheet-card');
    const close = () => wrap.remove();
    cardEl.append(el('p', null, 'Your public link for ' + title),
      el('p', 'muted small route-note', `Anyone who opens it types their name and email, confirms the email with a code, and signs their own copy. Up to ${perDay} copies a day. Turn it off any time in Settings → Public links.`));
    const box = el('p', 'public-link-text', link); box.id = 'publicLinkText';
    cardEl.append(box);
    const col = el('div', 'col');
    const cp = btn('Copy the link', async () => { try { await navigator.clipboard.writeText(link); toast('Copied'); } catch (e) { toast('Could not copy: select the link and copy it.'); } }, 'primary big');
    cp.id = 'publicLinkCopy';
    col.append(cp);
    if (navigator.share) col.append(btn('Share', async () => { try { await navigator.share({ title, url: link }); } catch (e) { /* cancelled */ } }));
    col.append(btn('Done', () => { close(); closeEditor(); }, 'ghost'));
    cardEl.append(col); wrap.append(cardEl); document.body.append(wrap);
  }
  async function sendBulk(pick, inbox, sentAt) {
    const { role, people } = pick.bulk;
    busy(`Getting ${people.length} copies ready…`);
    const out = await buildPdf({ slots: true });
    const pdf = toB64(out), inP = await inPersonDoneNow(), info = await clientInfo();
    const folder = (QS.drive && QS.drive.target(fileName, inbox && inbox.subject)) || null;
    const base = (docId || (inbox && inbox.id) || 'doc') + ':bulk' + (sentAt ? '#r' + Date.now() : '');
    const group = { at: Date.now(), title: inbox ? itemTitle(inbox) : baseName(), copies: [] };
    let upOld = false;
    const sendSome = async (list) => {
      const failed = [];
      for (let i = 0; i < list.length; i++) {
        const p = list[i];
        busy(`Sending ${group.copies.length + failed.length + 1} of ${people.length}: ${p.name}…`);
        const next = [routeNext({ key: role.key, name: p.name, email: p.email, phone: p.phone, ask: role.ask }, pick.opts), ...pick.next.map((x) => routeNext(x, pick.opts))];
        const body = { action: 'route', inPerson: inP, id: '', title: fileName, url: getInbox().url, by: pick.by, name: baseName() + '-signed.pdf', pdf, key: base + ':' + p.email.toLowerCase(), next, ...(pick.cc && pick.cc.length ? { cc: pick.cc } : {}), folder, ...routeOptsBody(pick.opts), ...info };
        try {
          const j = await apiPost(body);
          if (role.ask && !j.up) upOld = true;
          group.copies.push({ ref: j.ref || '', name: p.name, email: p.email, to: next.map((x) => x.name), at: Date.now() });
        } catch (e) {
          if (/unknown action/i.test(String(e.message))) {
            writeJSON('qs.inboxOld', Date.now());
            throw new Error('your Gmail script needs one update to send PDFs to other signers. Settings → Gmail Inbox shows how');
          }
          failed.push({ ...p, error: e.message });
        }
      }
      return failed;
    };
    let failed = await sendSome(people);
    while (failed.length) {
      busy('');
      // Tried again with the same keys: one that went after all is answered, never sent twice.
      const again = await bulkFailedSheet(failed, group.copies.length);
      if (!again) break;
      failed = await sendSome(failed);
    }
    if (group.copies.length) {
      const rec = await getRecord().catch(() => null);
      await saveNow({ completed: Date.now(), exported: Date.now(), bulk: [...((rec && rec.bulk) || []), group] });
      if (inbox && !isHidden(inbox.id)) { writeJSON(HIDDEN_KEY, [...getHidden(), { id: inbox.id, at: Date.now() }].slice(-400)); inboxChanged(); }
    }
    busy('');
    const n = group.copies.length;
    if (!n) { toast('Nothing was sent. You can try again.', 7000); return; }
    const after = pick.next.length ? ` then ${pick.next.map((x) => x.name).join(', ')}` : '';
    toast(`Sent ${n} separate cop${n === 1 ? 'y' : 'ies'}${failed.length ? ` (${failed.length} not sent)` : ''}. Each person signs their own${after}; you get each finished copy by email. Out for signing on the home screen shows them.` +
      (upOld ? ' Your Gmail script is older, so they will not be asked to attach files: paste the latest script (Settings → Gmail Inbox) for that.' : ''), upOld ? 14000 : 9000);
    closeEditor();
  }
  function bulkFailedSheet(failed, sentCount) {
    return new Promise((resolve) => {
      const wrap = el('div', 'sheet route-sheet bulk-failed');
      const cardEl = el('div', 'sheet-card');
      const close = (v) => { wrap.remove(); resolve(v); };
      cardEl.append(el('p', null, `${failed.length} could not be sent`));
      cardEl.append(el('p', 'muted small route-note', `${sentCount} went. These did not (or the answer was lost): trying again never sends anyone a second request.`));
      failed.slice(0, 25).forEach((f) => { const r = el('div', 'out-signer'); r.append(el('b', null, f.name), el('span', 'muted small', f.email), el('span', 'small err', f.error)); cardEl.append(r); });
      const col = el('div', 'col');
      col.append(btn('Try them again', () => close(true), 'primary big'), btn('Leave them', () => close(false), 'ghost'));
      cardEl.append(col); wrap.append(cardEl);
      document.body.append(wrap);
    });
  }

  // Who signs next (2026-12-26). Each person with fields here, in order, with an address; a
  // blank address skips them. Through Sign in with Google there is no script to carry the PDF
  // between signers yet, so that only sends it back as it is.
  function chooseNextSigner(others, sender) {
    return new Promise((resolve) => {
      const wrap = el('div', 'sheet route-sheet');
      const cardEl = el('div', 'sheet-card');
      const viaG = viaGmail(getInbox());
      const fieldsWord = (n) => `${n} field${n === 1 ? '' : 's'}`;
      const close = (v) => { wrap.remove(); resolve(v); };
      cardEl.append(el('p', null, 'Who signs next'));
      const inputs = [];
      const bulk = { on: false, area: null, count: null };
      let refresh = () => {};
      if (viaG) {
        cardEl.append(el('p', 'muted small route-note', `${others.map((x) => `${x.name} (${fieldsWord(x.count)})`).join(', ')} ${others.length === 1 ? 'has' : 'have'} fields here too. Sending to other signers needs the Gmail script for now, so their fields stay empty.`));
      } else {
        cardEl.append(el('p', 'muted small route-note', `Your part is done. Quick Sign emails each person a link in turn. They sign on their phone or computer, no account needed. ` +
          (sender ? `The finished copy goes back to ${sender} on the same email, and each signer gets one.` : 'When everyone has signed, you and each signer get the finished copy.')));
        others.forEach((x) => {
          const row = el('label', 'route-row');
          const inp = el('input');
          inp.type = 'email'; inp.placeholder = 'Email address'; inp.value = x.email; inp.autocomplete = 'off';
          inp.setAttribute('aria-label', 'Email for ' + x.name);
          const me = String((getInbox() || {}).email || '').toLowerCase();
          const you = me && x.email.toLowerCase() === me ? ' (you)' : '';
          // A mobile number too (optional): they are also texted the link from your BlueKeys number.
          const tel = el('input');
          tel.type = 'tel'; tel.placeholder = 'Mobile, to text the link too (optional)'; tel.value = phoneWords(x.phone); tel.autocomplete = 'off';
          tel.className = 'route-tel'; tel.setAttribute('aria-label', 'Mobile number for ' + x.name);
          const code = el('input');
          code.placeholder = 'Access code they must type (optional)'; code.autocomplete = 'off'; code.autocapitalize = 'off'; code.spellcheck = false;
          code.className = 'route-code'; code.setAttribute('aria-label', 'Access code for ' + x.name);
          const ask = el('input');
          ask.placeholder = 'Ask them to attach (optional): photo ID, 2 pay stubs'; ask.maxLength = 200; ask.autocomplete = 'off';
          ask.className = 'route-ask'; ask.setAttribute('aria-label', 'What ' + x.name + ' should attach');
          const here = btn('They are here: sign in person on this phone', () => close({ inPerson: x }), 'ghost small route-inperson');
          row.append(el('span', 'route-who', `${x.name}${you} · ${x.count ? fieldsWord(x.count) : 'no spot marked'}`), inp, tel, code, ask, here);
          // The first signer can be many people, each with their own copy (bulk send).
          if (!inputs.length) {
            const area = el('textarea', 'route-bulk');
            area.rows = 5; area.placeholder = 'One person per line:\nJose Alvarez, jose@example.com, (973) 555-0123\nRasheed Brown <rasheed@example.com>';
            area.setAttribute('aria-label', 'People who each get their own copy, one per line'); area.hidden = true;
            const count = el('p', 'muted small route-bulk-count'); count.hidden = true;
            const toggle = btn('Send separate copies to several people', () => {
              bulk.on = !bulk.on;
              [inp, tel, code, here].forEach((n) => { n.hidden = bulk.on; });
              area.hidden = count.hidden = !bulk.on;
              toggle.textContent = bulk.on ? 'Back to one person' : 'Send separate copies to several people';
              if (bulk.on) area.focus();
              refresh();
            }, 'ghost small route-bulk-on');
            area.oninput = () => refresh();
            bulk.area = area; bulk.count = count;
            row.insertBefore(count, ask); row.insertBefore(area, count); row.insertBefore(toggle, area);
          }
          cardEl.append(row);
          inputs.push({ x, inp, tel, code, ask });
        });
        // Copies: people who get the finished PDF and never sign (his CPA, a housing authority).
        const copies = el('div', 'route-copies');
        const copyRows = [];
        const addCopy = (c = { name: '', email: '' }) => {
          const r = el('div', 'route-row route-copy');
          const nm = el('input'); nm.placeholder = 'Name'; nm.value = c.name || ''; nm.setAttribute('aria-label', 'Name of the person who gets a copy');
          const em = el('input'); em.type = 'email'; em.placeholder = 'Email address'; em.value = c.email || ''; em.autocomplete = 'off'; em.setAttribute('aria-label', 'Email of the person who gets a copy');
          const rm = el('button', 'row-del'); rm.type = 'button'; rm.innerHTML = ICONS.x; rm.setAttribute('aria-label', 'Remove this copy');
          const entry = { nm, em, r };
          rm.onclick = () => { r.remove(); copyRows.splice(copyRows.indexOf(entry), 1); };
          const line = el('div', 'route-copy-line'); line.append(nm, rm);
          r.append(line, em); copies.append(r); copyRows.push(entry);
        };
        cardEl.append(el('span', 'route-who', 'Copies (they get the finished PDF, they do not sign)'), copies);
        parseCopies(docInbox && docInbox.note).forEach(addCopy);
        cardEl.append(btn('+ Add someone who gets a copy', () => addCopy(), 'ghost small route-add-copy'));
        inputs.copies = copyRows;
        cardEl.append(el('p', 'muted small route-note', 'Anyone left blank is skipped, and their fields stay empty.' +
          (readJSON('qs.textOn') ? ' A mobile number gets the link by text too, from your BlueKeys number.' : ' A mobile number is texted the link once the BlueKeys code is in Settings → Text signing links.')));
        const byRow = el('label', 'route-row');
        const by = el('input'); by.id = 'routeBy'; by.placeholder = 'Your name'; by.value = readJSON('qs.myName', '') || '';
        byRow.append(el('span', 'route-who', 'Your name, as they see it'), by);
        cardEl.append(byRow);
        inputs.by = by;
        // More options (v16, the free SignWell features): how long the link works, a code by
        // email first, passing it on, their language, a page to open after. Remembered here.
        const saved = readJSON('qs.routeOpts', {}) || {};
        const more = el('details', 'route-more'); more.id = 'routeMore';
        more.append(el('summary', null, 'More options: how long it works, email code, language'));
        const sel = (id, label, opts, val) => {
          const r = el('label', 'route-row'); const sl = el('select'); sl.id = id;
          opts.forEach(([v, t]) => { const o = el('option', null, t); o.value = v; sl.append(o); });
          sl.value = val; r.append(el('span', 'route-who', label), sl); more.append(r); return sl;
        };
        const tick = (id, label, on) => { const r = el('label', 'route-tick'); const c = el('input'); c.type = 'checkbox'; c.id = id; c.checked = !!on; r.append(c, el('span', null, label)); more.append(r); return c; };
        const exp = sel('routeExpiry', 'The link works for', [['', '30 days'], ['14', '14 days'], ['7', '7 days'], ['3', '3 days'], ['1', '1 day']], String(saved.exp || ''));
        const ver = tick('routeVerify', 'Each signer first confirms their email with a code we email them (free)', saved.verify);
        const pass = tick('routePass', 'A signer may pass it to someone else to sign', saved.pass);
        const lng = sel('routeLang', 'Their emails and signing screens in', [['', 'Automatic (emails English, screens their phone\'s language)'], ['en', 'English'], ['es', 'Spanish (Español)'], ['pt', 'Portuguese (Português)']], saved.lang || '');
        const rdRow = el('label', 'route-row');
        const rd = el('input'); rd.id = 'routeRedirect'; rd.type = 'url'; rd.placeholder = 'https://… (optional)'; rd.value = saved.rd || ''; rd.autocomplete = 'off';
        rdRow.append(el('span', 'route-who', 'After they finish, open this page'), rd); more.append(rdRow);
        cardEl.append(more);
        inputs.opts = { exp, ver, pass, lng, rd };
      }
      const okEmail = (v) => /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/.test(v.trim());
      // The options as chosen, or why not (a page to open must be https).
      const readOpts = () => {
        const o = inputs.opts;
        if (!o) return {};
        const rd = o.rd.value.trim();
        if (rd && !/^https:\/\/[^\s"<>]+$/.test(rd)) { toast('The page to open after must start with https://'); return null; }
        writeJSON('qs.routeOpts', { exp: o.exp.value, verify: o.ver.checked, pass: o.pass.checked, lang: o.lng.value, rd });
        return { expiresInDays: o.exp.value ? Number(o.exp.value) : 0, verify: o.ver.checked, reassign: o.pass.checked, lang: o.lng.value, redirect: rd };
      };
      const col = el('div', 'col');
      const send = btn('', () => {
        const rows = bulk.on ? inputs.slice(1) : inputs;
        const badTel = rows.find(({ tel }) => tel && tel.value.trim() && !usMobile(tel.value));
        if (badTel) { toast(`That is not a US mobile number: ${badTel.tel.value.trim()}`); return; }
        const badCode = rows.find(({ code }) => code && code.value.trim() && !/^[A-Za-z0-9-]{4,20}$/.test(code.value.trim()));
        if (badCode) { toast('An access code is 4 to 20 letters or numbers, no spaces.'); return; }
        const cc = (inputs.copies || []).filter((c) => c.em.value.trim()).map((c) => ({ name: c.nm.value.trim().slice(0, 80) || c.em.value.trim(), email: c.em.value.trim() }));
        const badCc = cc.find((c) => !okEmail(c.email));
        if (badCc) { toast(`That is not an email address: ${badCc.email}`); return; }
        const next = rows.filter(({ inp }) => okEmail(inp.value)).map(({ x, inp, tel, code, ask }) => ({ ...x, email: inp.value.trim(), phone: usMobile(tel ? tel.value : ''), code: code ? code.value.trim() : '', ask: ask ? ask.value.trim().slice(0, 200) : '' }));
        const bad = rows.find(({ inp }) => inp.value.trim() && !okEmail(inp.value));
        if (bad) { toast(`That is not an email address: ${bad.inp.value.trim()}`); return; }
        let many = null;
        if (bulk.on) {
          const b = parseBulk(bulk.area.value);
          if (b.bad.length) { toast(`Line ${b.bad[0].n} has no email address: "${b.bad[0].line}"`, 6000); return; }
          if (!b.people.length) { toast('Add one person per line, each with an email address.'); return; }
          if (b.people.length > BULK_MAX) { toast(`At most ${BULK_MAX} at a time (Gmail lets a script send about 100 emails a day).`, 7000); return; }
          const first = inputs[0];
          many = { role: { key: first.x.key, ask: first.ask ? first.ask.value.trim().slice(0, 200) : '' }, people: b.people };
        } else if (!next.length) return;
        const remembered = readJSON('qs.signerEmails', {}) || {};
        const phones = readJSON('qs.signerPhones', {}) || {};
        next.forEach((x) => { remembered[x.key] = x.email; const a = x.email.toLowerCase(); if (x.phone) phones[a] = x.phone; else delete phones[a]; });
        if (many) many.people.forEach((x) => { if (x.phone) phones[x.email.toLowerCase()] = x.phone; });
        writeJSON('qs.signerEmails', remembered);
        writeJSON('qs.signerPhones', phones);
        const opts = readOpts();
        if (!opts) return;
        const byName = inputs.by.value.trim().slice(0, 80);
        writeJSON('qs.myName', byName);
        close({ next, by: byName, cc, opts, ...(many ? { bulk: many } : {}) });
      }, 'primary big');
      // One public link (v16): the first signer is whoever opens it; each gets their own copy,
      // confirms their email with a code, and the signers after them sign each copy.
      const pub = btn('Make one public link anyone can sign', () => {
        const rest = inputs.slice(1);
        const bad = rest.find(({ inp }) => !okEmail(inp.value));
        if (bad) { toast(`${bad.x.name} signs each copy after them: add their email address.`, 6000); return; }
        const cc = (inputs.copies || []).filter((c) => c.em.value.trim()).map((c) => ({ name: c.nm.value.trim().slice(0, 80) || c.em.value.trim(), email: c.em.value.trim() }));
        const badCc = cc.find((c) => !okEmail(c.email));
        if (badCc) { toast(`That is not an email address: ${badCc.email}`); return; }
        const opts = readOpts();
        if (!opts) return;
        const byName = inputs.by.value.trim().slice(0, 80);
        writeJSON('qs.myName', byName);
        const first = inputs[0];
        close({ publicLink: true, first: { key: first.x.key, name: first.x.name, ask: first.ask ? first.ask.value.trim().slice(0, 200) : '' },
          rest: rest.map(({ x, inp, tel, code, ask }) => ({ ...x, email: inp.value.trim(), phone: usMobile(tel ? tel.value : ''), code: code ? code.value.trim() : '', ask: ask ? ask.value.trim().slice(0, 200) : '' })), by: byName, cc, opts });
      }, 'ghost route-public');
      pub.id = 'routePublic';
      refresh = () => {
        if (bulk.on) {
          const b = parseBulk(bulk.area.value), n = b.people.length;
          const said = [];
          if (n) said.push(`${n} ${n === 1 ? 'person' : 'people'}, each gets their own copy to sign` + (b.dupes ? ` (${b.dupes} repeated address${b.dupes === 1 ? '' : 'es'} left out)` : ''));
          else said.push(`Up to ${BULK_MAX} people. Each gets their own copy; nobody sees the others`);
          if (b.bad.length) said.push(`Line ${b.bad[0].n} has no email address`);
          if (n > BULK_MAX) said.push(`At most ${BULK_MAX} at a time`);
          if (n && inputs.length > 1) said.push(`Then ${inputs.slice(1).map((y) => y.x.name).join(', ')} sign${inputs.length === 2 ? 's' : ''} each copy`);
          if (n && sender) said.push(`Each finished copy comes to you and that person by email, not as a reply on ${sender}'s email`);
          bulk.count.textContent = said.join('. ') + '.';
          send.disabled = !n || n > BULK_MAX || b.bad.length > 0;
          send.textContent = n ? `Send ${n} separate cop${n === 1 ? 'y' : 'ies'}` : 'Add people, one per line';
          return;
        }
        const first = inputs.find(({ inp }) => okEmail(inp.value));
        send.disabled = !first;
        send.textContent = first ? `Send to ${first.x.name}` : 'Add an email address';
      };
      inputs.forEach(({ inp }) => { inp.oninput = refresh; });
      if (!viaG) { refresh(); col.append(send); if (!sender) col.append(pub); }
      if (sender) col.append(btn(`Send back to ${sender} now`, () => close({ next: [] }), viaG ? 'primary big' : 'big'));
      if (!viaG) col.append(btn('Change the order or add signers', () => { close(null); openSigners(); }, 'ghost'));
      col.append(btn('Cancel', () => close(null), 'ghost'));
      cardEl.append(col);
      wrap.append(cardEl);
      wrap.onclick = (e) => { if (e.target === wrap) close(null); };
      document.body.append(wrap);
    });
  }

  // Signers, in order (2026-12-26, his ask: "add first signer, second signer, third signer,
  // fourth signer etc", for PDFs from anywhere, not only ones prepared with field names).
  // Everyone after you, in order, each with an email; each can have spots marked on the
  // pages (Sign, Initial, Date), which become their fields in the copy sent to them. People
  // named in the PDF's own fields (remi_sig_1) or the email's Signers line are listed too.
  function openSigners() {
    if (!pages.length) return;
    if (docSign) { toast(`Only ${docSign.by} can change who signs this.`); return; }
    const wrap = el('div', 'sheet route-sheet signers-sheet');
    const cardEl = el('div', 'sheet-card');
    wrap.append(cardEl);
    const save = () => { saveNow({ signers: docSigners }); refreshCompleteBtn(); };
    // The list as shown, written back in full so its order is the order.
    const take = () => signersToAsk().map(({ key, name, email }) => ({ key, name, email }));
    const close = () => { wrap.remove(); save(); refreshGuide(); };
    const render = () => {
      cardEl.innerHTML = '';
      const list = signersToAsk();
      cardEl.append(el('p', null, 'Signers, in order'));
      cardEl.append(el('p', 'muted small route-note', 'You sign your own spots first. Then Quick Sign emails this PDF to each person below, in this order. They sign from a link on their phone or computer, no account needed. ' +
        (docInbox ? 'The finished copy goes back on the email it came in on, and each signer gets one.' : 'When everyone has signed, you and each signer get the finished copy.')));
      if (!canRoute()) cardEl.append(el('p', 'small route-note set-text err', viaGmail(getInbox())
        ? 'Sending to other signers needs the Gmail script for now (you are connected with Sign in with Google). You can still mark their spots.'
        : 'To send it to them, connect your Gmail Inbox first (Settings → Gmail Inbox, the Gmail script). You can mark their spots now.'));
      if (!list.length) cardEl.append(el('p', 'muted small route-note', 'No one yet. Add the first person below.'));
      list.forEach((x, i) => {
        const c = el('div', 'signer-card');
        const head = el('div', 'signer-head');
        head.append(el('span', 'signer-name', `${i + 1}. ${x.name}`));
        const acts = el('span', 'signer-acts');
        const move = (d) => { const l = take(); const [m] = l.splice(i, 1); l.splice(i + d, 0, m); docSigners = l; save(); render(); };
        const up = btn('↑', () => move(-1), 'small'); up.disabled = i === 0; up.setAttribute('aria-label', `Move ${x.name} up`);
        const dn = btn('↓', () => move(1), 'small'); dn.disabled = i === list.length - 1; dn.setAttribute('aria-label', `Move ${x.name} down`);
        const rm = btn('✕', () => {
          if (otherFields.some((f) => f.who === x.key)) { toast(`${x.name} has places to sign in this PDF itself. To skip them, leave their email blank when you send.`, 6000); return; }
          const spots = items.filter((it) => it.type === 'slot' && it.who === x.key);
          if (spots.length && !confirm(`Remove ${x.name} and the ${spots.length} spot${spots.length === 1 ? '' : 's'} marked for them?`)) return;
          spots.forEach(removeItem);
          docSigners = take().filter((y) => y.key !== x.key); save(); render();
        }, 'small'); rm.setAttribute('aria-label', `Remove ${x.name}`);
        acts.append(up, dn, rm);
        head.append(acts);
        const em = el('input'); em.type = 'email'; em.placeholder = 'Email address'; em.value = x.email; em.autocomplete = 'off';
        em.setAttribute('aria-label', 'Email for ' + x.name);
        em.onchange = () => { docSigners = take().map((y) => (y.key === x.key ? { ...y, email: em.value.trim() } : y)); save(); };
        const spots = el('div', 'signer-spots');
        spots.append(el('span', 'muted small', x.count ? `${x.count} spot${x.count === 1 ? '' : 's'} · add:` : 'Mark where they sign:'));
        [['sig', 'Sign'], ['init', 'Initial'], ['date', 'Date'], ['text', 'Text'], ['check', 'Check']].forEach(([k, w]) => spots.append(btn(w, () => {
          docSigners = take().map((y) => (y.key === x.key ? { ...y, email: em.value.trim() } : y));
          wrap.remove(); save(); placeSlot(x.key, k);
        }, 'small')));
        const here = btn('They are here: sign in person on this phone', () => { wrap.remove(); save(); startInPerson(x); }, 'ghost small route-inperson');
        c.append(head, em, spots, here);
        cardEl.append(c);
      });
      // Add someone.
      const addBox = el('div', 'signer-add');
      addBox.append(el('span', 'route-who', list.length ? `Add signer ${list.length + 1}` : 'Add the first signer'));
      const nm = el('input'); nm.placeholder = 'Name'; nm.autocomplete = 'off'; nm.setAttribute('aria-label', 'Name of the new signer');
      const ne = el('input'); ne.type = 'email'; ne.placeholder = 'Email address'; ne.autocomplete = 'off'; ne.setAttribute('aria-label', 'Email of the new signer');
      const addBtn = btn('Add signer', () => {
        const name = nm.value.trim().replace(/[<>"\r\n]/g, ' ').slice(0, 80), email = ne.value.trim();
        if (!name) { toast('Type their name'); nm.focus(); return; }
        if (email && !/^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/.test(email)) { toast('That is not an email address'); ne.focus(); return; }
        const l = take();
        const keys = new Set([...l.map((y) => y.key), ...otherFields.map((f) => f.who)]);
        l.push({ key: signerKey(name, keys), name, email });
        docSigners = l; save(); render();
      }, 'wide');
      addBox.append(nm, ne, addBtn);
      cardEl.append(addBox);
      cardEl.append(btn('Done', close, 'primary big wide'));
    };
    wrap.onclick = (e) => { if (e.target === wrap) close(); };
    render();
    document.body.append(wrap);
  }
  // A spot for one signer, in the middle of the page on screen, to drag where they sign.
  function placeSlot(who, kind) {
    const pi = visiblePageIndex(), pg = pages[pi];
    const [wp, hp] = TAG_SIZE[kind] || [160, 20];
    const w = Math.min(0.9, wp / pg.w), h = Math.min(0.2, hp / pg.h);
    addItem({ page: pi, type: 'slot', who, kind, w, h, ...centerSpot(pi, w, h) });
    refreshCompleteBtn();
    toast(`Drag it to where ${slotName(who)} ${{ date: 'dates it', init: 'initials', text: 'types', check: 'checks' }[kind] || 'signs'}.`, 4000);
  }
  QS.hooks.openSigners = openSigners;

  // On a signing link: send this person's signed copy back to the script that sent it.
  async function finishAsSigner() {
    const sign = docSign;
    const rec = await getRecord().catch(() => null);
    if (rec && rec.completed) { toast(tw('alreadySent', { when: when(rec.completed) }), 5000); return; }
    if (rec && rec.declined) { toast(tw('youDeclined'), 5000); return; }
    if (rec && rec.passed) { toast(tw('passedOn'), 5000); return; }
    if (needsConsent() && !(await askConsent())) return;
    if (guide) applyRules();
    const open = guide ? guide.fields.filter((f) => isShown(f) && !fieldDone(f)) : [];
    // Required fields must be filled (v13, as SignWell does); optional ones can be left empty.
    // A plain check_ box from a form is never required. A required-if rule (v16) makes a field
    // required while its rule is met; a group's boxes are counted as a group.
    const must = open.filter((f) => R.required(f, valueOf) && !(f.kind === 'check' && !f.tagged && !f.placed));
    if (must.length) {
      toast(tw(must.length === 1 ? 'fillRequired1' : 'fillRequiredN', { n: must.length }), 7000);
      guide.active = true; goField(guide.fields.indexOf(must[0]));
      return;
    }
    const short = guide ? R.groupShort(sign.groups, guide.fields, isShown, fieldDone) : [];
    if (short.length) {
      toast(groupWords(short[0].g), 7000);
      guide.active = true; goField(guide.fields.indexOf(short[0].members[0]));
      return;
    }
    // A value given by the sender, or one typed before a check existed, is checked again.
    const bad = guide ? guide.fields.filter((f) => isShown(f) && f.va && fieldDone(f) && R.check(f.va, fieldText(f), lang())) : [];
    if (bad.length) {
      toast(tw('fixField', { label: bad[0].label || tw('k_text'), msg: R.check(bad[0].va, fieldText(bad[0]), lang()) }), 7000);
      guide.active = true; goField(guide.fields.indexOf(bad[0]));
      return;
    }
    const left = open.filter((f) => !fieldOk(f)).length;
    if (left && !confirm(tw(left === 1 ? 'emptyLeft1' : 'emptyLeftN', { n: left }))) return;
    if (sign.up && sign.ask && !signerFiles.length && !confirm(tw('askAttachConfirm', { by: sign.by, ask: sign.ask }))) return;
    if (!left && !confirm(signerFiles.length ? tw('sendBackFiles', { by: sign.by, n: signerFiles.length }) : tw('sendBack', { by: sign.by }))) return;
    // The signing date is the day it is sent back (v16): a locked date is written again now.
    items.filter((it) => it.locked && it.type === 'text').forEach((it) => { it.text = signingDate(); layoutItem(it); });
    busy(tw(signerFiles.length ? 'sendingFiles' : 'sending'));
    const me = await clientInfo();
    let out = await buildPdf();
    // A test document (v13): marked on every page by the first signer, so every copy says so.
    if (sign.test && (sign.step || 1) === 1) { try { out = await stampTest(out); } catch (e) { console.warn('Quick Sign: no test mark', e); } }
    // The last signature: the signing certificate goes on as the last page.
    if (sign.step >= sign.of && sign.log) {
      try { out = await addCertificate(out, sign, me); } catch (e) { console.warn('Quick Sign: no certificate page', e); }
      // The tamper seal (2026-12-26): an empty signature slot the sender's script fills.
      if (sign.seal) { try { out = await prepareSeal(out); } catch (e) { console.warn('Quick Sign: no seal slot', e); } }
    }
    let j = null;
    try {
      const res = await fetch(scriptUrl(sign.dep), { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ action: 'sdone', t: sign.key, pdf: toB64(out), ip: me.ip, ua: me.ua, ...(sign.code ? { code: sign.code } : {}), ...(sign.vt ? { vt: sign.vt } : {}), ...(signerFiles.length ? { files: await signerFilesBody() } : {}) }) });
      j = await res.json();
    } catch (e) {
      // No answer: once it went, the link is used up.
      let gone = false, known = false;
      try { const k = await (await fetch(scriptUrl(sign.dep) + '?' + new URLSearchParams({ action: 'sget', t: sign.key, ...(sign.code ? { code: sign.code } : {}), ...(sign.vt ? { vt: sign.vt } : {}) }))).json(); known = true; gone = !k.ok && /used/.test(k.error || ''); }
      catch (e2) { /* still unknown */ }
      if (!gone) throw Object.assign(new Error('no answer'), { unsure: !known });
      j = { ok: true };
    }
    if (!j.ok) throw new Error(j.error || 'it was refused');
    await saveNow({ completed: Date.now(), exported: Date.now() });
    busy('');
    toast(j.done ? tw('doneAll', { by: sign.by }) : j.next ? tw('doneNext', { next: j.next }) : tw('doneBack', { by: sign.by }), 9000);
    await closeEditor();
    goOnTo(j.redirect || (sign.redirect && sign.redirect.done) || '', sign);
  }
  // The page the sender chose for after finishing or declining (v16): https only (the script
  // checks too), a moment after the toast so the signer reads it.
  function goOnTo(url, sign) {
    if (!/^https:\/\/[^\s"<>]+$/.test(String(url || ''))) return;
    let host = '';
    try { host = new URL(url).host; } catch (e) { return; }
    const was = linkLang; linkLang = sign ? (sign.lang || '') : linkLang;
    toast(tw('going', { host }), 3000);
    linkLang = was;
    setTimeout(() => location.assign(url), 2600);
  }

  // "TEST DOCUMENT" across the top of every page and faintly across the middle (v13).
  async function stampTest(bytes) {
    const { PDFDocument, StandardFonts, rgb, degrees } = PDFLib;
    const doc = await PDFDocument.load(bytes);
    const bold = await doc.embedFont(StandardFonts.HelveticaBold);
    const red = rgb(0.75, 0.1, 0.1);
    const line = 'TEST DOCUMENT - NOT A REAL AGREEMENT';
    for (const page of doc.getPages()) {
      const { width: W, height: H } = page.getSize();
      const size = Math.max(7, Math.min(11, W / 55));
      page.drawText(line, { x: (W - bold.widthOfTextAtSize(line, size)) / 2, y: H - size - 6, size, font: bold, color: red, opacity: 0.9 });
      const big = Math.min(W, H) / 5;
      page.drawText('TEST', { x: W * 0.2, y: H * 0.35, size: big, font: bold, color: red, opacity: 0.12, rotate: degrees(35) });
    }
    return doc.save();
  }

  // What a signer's browser says about itself, for the signing record: its IP address (looked
  // up at ipify.org; Google's script cannot see it) and its device. Nothing else.
  let clientCache = null;
  async function clientInfo() {
    if (clientCache) return clientCache;
    let ip = '';
    try {
      const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 2500);
      const j = await (await fetch('https://api.ipify.org?format=json', { signal: ctl.signal, cache: 'no-store' })).json();
      clearTimeout(t);
      ip = /^[0-9a-fA-F:.]{3,45}$/.test(String(j.ip || '')) ? String(j.ip) : '';
    } catch (e) { /* not available */ }
    clientCache = { ip, ua: String(navigator.userAgent || '').slice(0, 100) };
    return clientCache;
  }
  function deviceOf(ua) {
    const u = String(ua || '');
    const br = /Edg\/(\d+)/.test(u) ? 'Edge ' + RegExp.$1 : /Chrome\/(\d+)/.test(u) ? 'Chrome ' + RegExp.$1 : /Firefox\/(\d+)/.test(u) ? 'Firefox ' + RegExp.$1 : /Version\/(\d+)[^ ]* .*Safari/.test(u) ? 'Safari ' + RegExp.$1 : '';
    const os = /Android ([\d.]+)/.test(u) ? 'Android ' + RegExp.$1 : /iPhone OS ([\d_]+)/.test(u) ? 'iOS ' + RegExp.$1.replace(/_/g, '.') : /Windows NT/.test(u) ? 'Windows' : /Mac OS X/.test(u) ? 'macOS' : /Linux/.test(u) ? 'Linux' : '';
    return [br, os].filter(Boolean).join(' on ') || (u ? u.slice(0, 40) : '');
  }
  const utc = (ms) => (ms ? new Date(ms).toISOString().replace('T', ' ').slice(0, 19) + ' UTC' : '');

  // The signing certificate (2026-12-26, SignWell parity): a last page listing everyone who
  // signed, their email, when they were sent it, opened it and signed, the IP and device their
  // browser reported, and the original document's SHA-256. The times come from the sender's
  // Gmail script (Google's clock); the last signature is timed from this device, and the
  // finished file's own SHA-256 goes out in the email with it.
  async function addCertificate(bytes, sign, me) {
    const { PDFDocument, StandardFonts, rgb } = PDFLib;
    // The fingerprint of the signed pages, before this page is added (2026-12-26).
    let signedHash = '';
    try { signedHash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map((b) => b.toString(16).padStart(2, '0')).join(''); } catch (e) { /* no WebCrypto */ }
    const doc = await PDFDocument.load(bytes);
    const before = doc.getPageCount();
    const font = await doc.embedFont(StandardFonts.Helvetica), bold = await doc.embedFont(StandardFonts.HelveticaBold), mono = await doc.embedFont(StandardFonts.Courier);
    const W = 612, H = 792, M = 48, CW = W - 2 * M;
    const navy = rgb(0.118, 0.227, 0.541), ink = rgb(0.06, 0.09, 0.16), grey = rgb(0.39, 0.45, 0.55), rule = rgb(0.886, 0.91, 0.94), soft = rgb(0.973, 0.98, 0.988), white = rgb(1, 1, 1);
    const okBg = rgb(0.863, 0.988, 0.906), okInk = rgb(0.086, 0.396, 0.204);
    // The same time zone as the email certificate (the sender's script), else this device's.
    let tz = String(sign.tz || '');
    try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); } catch (e) { tz = ''; }
    if (!tz) { try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch (e) { tz = 'UTC'; } }
    const fmt = new Intl.DateTimeFormat('en-US', { timeZone: tz, month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit', timeZoneName: 'short' });
    const when = (ms) => (ms ? fmt.format(new Date(ms)).replace(/[\u202f\u00a0]/g, ' ') : '');
    const T = (s) => safeText(String(s == null ? '' : s));
    const wrap = (text, f, size, width) => {
      const out = []; let line = '';
      for (const w of T(text).split(/\s+/)) {
        const t = line ? line + ' ' + w : w;
        if (f.widthOfTextAtSize(t, size) > width && line) { out.push(line); line = w; } else line = t;
      }
      if (line) out.push(line);
      return out;
    };
    // A box with round corners, its top-left corner at (x, top).
    const box = (x, top, w, h, fill, border) => {
      const r = Math.min(8, h / 2);
      const d = `M ${r} 0 H ${w - r} A ${r} ${r} 0 0 1 ${w} ${r} V ${h - r} A ${r} ${r} 0 0 1 ${w - r} ${h} H ${r} A ${r} ${r} 0 0 1 0 ${h - r} V ${r} A ${r} ${r} 0 0 1 ${r} 0 Z`;
      page.drawSvgPath(d, { x, y: top, color: fill || undefined, borderColor: border || undefined, borderWidth: border ? 0.8 : 0 });
    };
    const pill = (word, x, base) => {
      const w = bold.widthOfTextAtSize(T(word), 8) + 14;
      box(x, base + 10, w, 14, okBg, null);
      page.drawText(T(word), { x: x + 7, y: base + 0.5, size: 8, font: bold, color: okInk });
      return w;
    };
    let page, y;
    const newPage = (first) => {
      page = doc.addPage([W, H]);
      if (first) {
        page.drawRectangle({ x: 0, y: H - 88, width: W, height: 88, color: navy });
        page.drawText('QUICK SIGN', { x: M, y: H - 36, size: 9, font: bold, color: rgb(0.78, 0.82, 0.99) });
        page.drawText(sign.test ? 'Certificate of completion (test)' : 'Certificate of completion', { x: M, y: H - 64, size: 24, font: bold, color: white });
        y = H - 110;
      } else {
        page.drawText('Certificate of completion (continued)', { x: M, y: H - 44, size: 9, font: bold, color: grey });
        y = H - 68;
      }
    };
    const ensure = (h) => { if (y - h < 64) newPage(false); };
    newPage(true);

    const log = sign.log || [];
    const started = log.find((x) => x.e === 'started');
    const firstSent = log.find((x) => x.e === 'sent' && x.h);
    // The document: what, which, when.
    const facts = [['Document', sign.title || ''], ['Status', 'Completed, ' + when(Date.now())]];
    // The sender's own step goes here, not in a card of its own: it is one line.
    if (started) facts.push(['Sent by', `${started.name || sign.by}${started.email ? ' <' + started.email + '>' : ''}`], ['Sent', when(started.at), [started.ip ? 'IP ' + started.ip : '', started.ua ? deviceOf(started.ua) : ''].filter(Boolean).join('  ·  ')]);
    facts.push(['Reference', sign.ref || ''], ['Pages', `${before} signed page${before === 1 ? '' : 's'}, then this certificate`]);
    if (sign.test) facts.push(['Test', 'A test document: not a real agreement.']);
    const factRows = facts.map(([k, v, sub]) => ({ k, lines: wrap(v, k === 'Document' ? bold : font, 10.5, CW - 130), sub: sub ? wrap(sub, font, 8.5, CW - 130) : [] }));
    const rowH = (r) => r.lines.length * 14 + r.sub.length * 11 + 4;
    const factH = 14 + factRows.reduce((n, r) => n + rowH(r), 0) + 10;
    box(M, y, CW, factH, soft, rule);
    pill('Completed', M + CW - 86, y - 24);
    let fy = y - 24;
    for (const r of factRows) {
      page.drawText(T(r.k), { x: M + 16, y: fy, size: 9.5, font, color: grey });
      r.lines.forEach((l, i) => page.drawText(l, { x: M + 120, y: fy - i * 14, size: 10.5, font: r.k === 'Document' ? bold : font, color: ink }));
      const sy = fy - (r.lines.length - 1) * 14 - 12;
      r.sub.forEach((l, j) => page.drawText(l, { x: M + 120, y: sy - j * 11, size: 8.5, font, color: grey }));
      fy -= rowH(r);
    }
    y -= factH + 18;

    // Everyone, with each step: when, from which IP, on which device.
    const parties = [];
    log.filter((x) => x.e === 'inperson').forEach((x) => parties.push({ role: 'Signed in person', name: x.name, email: '', state: 'Signed', rows: [["Signed on the sender's phone", x.at, x.ip, x.ua]] }));
    (sign.signers || []).forEach((s, i) => {
      const mine = log.filter((x) => x.name === s.name && (x.e === 'sent' || x.e === 'opened' || x.e === 'consented' || x.e === 'signed'));
      const email = (mine.find((x) => x.email) || {}).email || (i === sign.step - 1 ? sign.email : '');
      const rows = mine.map((x) => [{ sent: 'Sent the link', opened: 'Opened', consented: 'Agreed to e-sign', signed: 'Signed' }[x.e], x.at, x.ip, x.ua]);
      if (i === sign.step - 1 && sign.agreed && !mine.some((x) => x.e === 'consented')) rows.push(['Agreed to e-sign', sign.agreed, me.ip, me.ua]);
      if (i === sign.step - 1) rows.push(['Signed', Date.now(), me.ip, me.ua]);
      parties.push({ role: `Signer ${i + 1}`, name: s.name, email, state: rows.some((r) => r[0] === 'Signed') ? 'Signed' : '', rows });
    });
    page.drawText('SIGNATURES', { x: M, y, size: 9, font: bold, color: grey });
    y -= 14;
    for (const pt of parties) {
      const rows = pt.rows.map(([what, at, ip, ua]) => ({ what, at: when(at), sub: wrap([ip ? 'IP ' + ip : '', ua ? deviceOf(ua) : ''].filter(Boolean).join('  ·  '), font, 8.5, CW - 150) }));
      const h = 14 + 11 + 17 + (pt.email ? 13 : 0) + 6 + rows.reduce((n, r) => n + 14 + r.sub.length * 11 + 4, 0) + 6;
      ensure(h);
      box(M, y, CW, h, null, rule);
      let cy = y - 22;
      page.drawText(T(pt.role.toUpperCase()), { x: M + 16, y: cy, size: 8, font: bold, color: grey });
      cy -= 17;
      page.drawText(T(pt.name), { x: M + 16, y: cy, size: 13, font: bold, color: ink });
      if (pt.state) pill(pt.state, M + 16 + bold.widthOfTextAtSize(T(pt.name), 13) + 8, cy + 1);
      if (pt.email) { cy -= 13; page.drawText(T(pt.email), { x: M + 16, y: cy, size: 9.5, font, color: grey }); }
      cy -= 8;
      for (const r of rows) {
        cy -= 12;
        page.drawText(T(r.what), { x: M + 16, y: cy, size: 9, font, color: grey });
        page.drawText(T(r.at), { x: M + 134, y: cy, size: 9.5, font, color: ink });
        r.sub.forEach((l) => { cy -= 11; page.drawText(l, { x: M + 134, y: cy, size: 8.5, font, color: grey }); });
        cy -= 4;
      }
      y -= h + 8;
    }

    // Fingerprints and the seal.
    const prints = [];
    if (firstSent) prints.push(['Original document', firstSent.h]);
    if (signedHash) prints.push(['Signed pages', signedHash]);
    if (prints.length || sign.seal) {
      ensure(34 + prints.length * 18 + (sign.seal ? 30 : 0));
      y -= 10;
      page.drawText('FINGERPRINTS (SHA-256)', { x: M, y, size: 9, font: bold, color: grey });
      y -= 16;
      for (const [k, v] of prints) {
        page.drawText(T(k), { x: M, y, size: 9, font, color: grey });
        page.drawText(T(v), { x: M + 120, y, size: 7.5, font: mono, color: ink });
        y -= 16;
      }
      if (sign.seal) {
        for (const l of wrap('Tamper seal: the finished file carries a digital signature over the whole file, so Adobe Reader shows it as altered if anything is changed after signing.', font, 9, CW)) { page.drawText(l, { x: M, y, size: 9, font, color: ink }); y -= 12; }
        y -= 6;
      }
    }
    const foot = `Times are in ${tz}, recorded by the sender's Gmail script on Google's clock, except the last signature, timed from the signer's device as it was sent. IP addresses were looked up by each signer's own browser. Any change to a file changes its fingerprint; the finished file's fingerprint is in the email it comes with. Made by Quick Sign.`;
    const footLines = wrap(foot, font, 8, CW);
    ensure(footLines.length * 10 + 16);
    page.drawLine({ start: { x: M, y: y + 2 }, end: { x: M + CW, y: y + 2 }, thickness: 0.6, color: rule });
    y -= 12;
    for (const l of footLines) { page.drawText(l, { x: M, y, size: 8, font, color: grey }); y -= 10; }
    return doc.save();
  }

  // The tamper seal's empty slot (2026-12-26, his pick: the free, self-made certificate). A
  // certification signature (DocMDP, no changes allowed) with room for the signature, which the
  // sender's Gmail script fills with its own key: the key never comes to this phone. Invisible
  // (no box on the page). Saved without object streams, so the script finds the slot as text.
  const SEAL_HEX = 16384, SEAL_PLACE = 9999999999;
  async function prepareSeal(bytes) {
    const { PDFDocument, PDFName, PDFNumber, PDFHexString, PDFString, PDFArray, PDFRef } = PDFLib;
    const doc = await PDFDocument.load(bytes);
    const ctx = doc.context;
    // References to objects that are gone (a form flattened elsewhere leaves them in a page's
    // annotation list): dropped, so the sealed file reads cleanly in strict checkers too.
    const live = (arr) => {
      if (!(arr instanceof PDFArray)) return;
      for (let i = arr.size() - 1; i >= 0; i--) { const v = arr.get(i); if (v instanceof PDFRef && !ctx.lookup(v)) arr.remove(i); }
    };
    doc.getPages().forEach((pg) => live(pg.node.lookup(PDFName.of('Annots'))));
    const af = doc.catalog.lookup(PDFName.of('AcroForm'));
    if (af) live(af.lookup(PDFName.of('Fields')));
    const range = PDFArray.withContext(ctx);
    [0, SEAL_PLACE, SEAL_PLACE, SEAL_PLACE].forEach((n) => range.push(PDFNumber.of(n)));
    const params = ctx.obj({ Type: 'TransformParams', P: 1, V: PDFName.of('1.2') });
    const sigRef = ctx.obj({ Type: 'SigRef', TransformMethod: 'DocMDP', TransformParams: params });
    const sig = ctx.obj({ Type: 'Sig', Filter: 'Adobe.PPKLite', SubFilter: 'adbe.pkcs7.detached' });
    sig.set(PDFName.of('ByteRange'), range);
    sig.set(PDFName.of('Contents'), PDFHexString.of('0'.repeat(SEAL_HEX)));
    sig.set(PDFName.of('Reference'), ctx.obj([sigRef]));
    sig.set(PDFName.of('M'), PDFString.fromDate(new Date()));
    sig.set(PDFName.of('Name'), PDFString.of('Quick Sign'));
    sig.set(PDFName.of('Reason'), PDFString.of('Sealed when everyone had signed: any change after this shows'));
    const sigObj = ctx.register(sig);
    const last = doc.getPage(doc.getPageCount() - 1);
    const widget = ctx.obj({ Type: 'Annot', Subtype: 'Widget', FT: 'Sig', Rect: [0, 0, 0, 0], F: 132 });
    widget.set(PDFName.of('V'), sigObj);
    widget.set(PDFName.of('T'), PDFString.of('Quick Sign seal'));
    widget.set(PDFName.of('P'), last.ref);
    const widgetRef = ctx.register(widget);
    last.node.addAnnot(widgetRef);
    const form = doc.getForm();
    form.acroForm.addField(widgetRef);
    form.acroForm.dict.set(PDFName.of('SigFlags'), PDFNumber.of(3));
    doc.catalog.set(PDFName.of('Perms'), ctx.obj({ DocMDP: sigObj }));
    return doc.save({ useObjectStreams: false, updateFieldAppearances: false });
  }
  QS.prepareSeal = prepareSeal;

  // ---------- in-person signing (2026-12-26, his list: "hand his phone to someone and they sign
  // right there") ----------
  // Their fields become the guided ones; what they draw fills this document only and is never
  // kept among this phone's signatures. Done hands the phone back: the time, the IP this phone
  // reports and the device go into the document's record, and the signing record says they
  // signed in person.
  async function startInPerson(x) {
    if (docSign) return;
    exitDraw(); select(null);
    inPerson = { key: x.key, name: x.name, sigs: [] };
    await setupGuide();
    inPersonBanner();
    refreshCompleteBtn();
    toast(`Hand the phone to ${x.name}. Their places to sign are yellow.`, 6000);
  }
  function inPersonBanner() {
    const old = $('pages').querySelector('.inperson-banner'); if (old) old.remove();
    if (!inPerson) return;
    const b = el('div', 'sign-banner inperson-banner');
    b.append(el('span', 'sign-banner-text', `${inPerson.name} is signing in person, on this phone`));
    b.append(btn('Done, hand it back', finishInPerson, 'small primary'), btn('Cancel', cancelInPerson, 'small ghost'));
    $('pages').prepend(b);
  }
  async function finishInPerson() {
    if (!inPerson) return;
    const left = guide ? guide.fields.filter((f) => !fieldDone(f)).length : 0;
    if (left && !confirm(`${inPerson.name} has ${left} place${left === 1 ? '' : 's'} still empty. Hand the phone back anyway?`)) return;
    const me = await clientInfo();
    const rec = await getRecord().catch(() => null);
    const done = ((rec && rec.inPersonDone) || []).filter((y) => y.key !== inPerson.key);
    done.push({ key: inPerson.key, name: inPerson.name, at: Date.now(), ip: me.ip, ua: me.ua });
    const who = inPerson.name;
    inPerson = null;
    refreshCompleteBtn();
    await saveNow({ inPersonDone: done });
    signedHere = done.map((y) => y.key);
    inPersonBanner();
    await setupGuide();
    refreshCompleteBtn();
    toast(`${who} has signed. ` + (signersToAsk().length ? 'Tap the button at the top to send it to the next signer.' : (docInbox ? 'Tap Complete to send it back.' : 'Save the PDF when you are ready.')), 7000);
  }
  async function cancelInPerson() {
    if (!inPerson) return;
    if (items.some((it) => it.field && guide && guide.fields.some((f) => f.key === it.field)) && !confirm(`Take off what ${inPerson.name} put on and hand the phone back?`)) return;
    if (guide) items.filter((it) => it.field && guide.fields.some((f) => f.key === it.field)).forEach(removeItem);
    inPerson = null;
    inPersonBanner();
    await setupGuide();
    refreshCompleteBtn();
  }
  const inPersonDoneNow = async () => { const rec = await getRecord().catch(() => null); return (rec && rec.inPersonDone) || []; };

  // On a signing link: who asked, which step, and a way to say no.
  // Files a signer attaches while signing (2026-12-26, his list: "ID, pay stubs, insurance"):
  // held on this page only, sent with the signed copy, to the sender alone.
  let signerFiles = [];
  const UP_MAX = 6, UP_EACH = 8 * 1024 * 1024, UP_TOTAL = 18 * 1024 * 1024;
  const UP_TYPES = /^(application\/pdf|image\/(jpeg|png|heic|heif|webp|gif))$/;
  function signBanner() {
    const old = $('pages').querySelector('.sign-banner:not(.inperson-banner)'); if (old) old.remove();
    const b = el('div', 'sign-banner');
    if (docSign.test) b.append(el('span', 'test-pill', 'TEST'));
    b.append(el('span', 'sign-banner-text', tw('bannerAsks', { by: docSign.by }) + (docSign.of > 1 ? ' · ' + tw('signerOf', { step: docSign.step, of: docSign.of }) : '')));
    if (needsConsent()) { const a = btn(tw('agreeToSign'), () => askConsent(), 'small'); a.id = 'bannerAgree'; b.append(a); }
    // Only a script that takes files (v10) gets an Attach button: an older one would drop them.
    if (docSign.up) b.append(btn(signerFiles.length ? tw('files', { n: signerFiles.length }) : tw('attach'), pickSignerFiles, 'small ghost sign-attach'));
    if (docSign.reassign) { const p = btn(tw('passOn'), openPassOn, 'small ghost'); p.id = 'bannerPass'; b.append(p); }
    b.append(btn(tw('decline'), declineAsSigner, 'small ghost'));
    const box = el('div', 'sign-files');
    if (docSign.ask) box.append(el('p', 'small sign-ask', tw('asksAttach', { by: docSign.by, ask: docSign.ask })));
    signerFiles.forEach((f, i) => {
      const chip = el('span', 'sign-file');
      chip.append(document.createTextNode(`📎 ${f.name} · ${fmtSize(f.size)}`));
      const x = el('button', 'row-del'); x.type = 'button'; x.innerHTML = ICONS.x; x.setAttribute('aria-label', 'Remove ' + f.name);
      x.onclick = () => { signerFiles.splice(i, 1); signBanner(); };
      chip.append(x); box.append(chip);
    });
    if (box.childNodes.length) b.append(box);
    $('pages').prepend(b);
  }
  function pickSignerFiles() {
    const inp = el('input'); inp.type = 'file'; inp.multiple = true; inp.accept = 'application/pdf,image/*';
    inp.onchange = () => {
      const add = [...(inp.files || [])];
      for (const f of add) {
        const type = (f.type || '').toLowerCase() || (/\.pdf$/i.test(f.name) ? 'application/pdf' : '');
        if (!UP_TYPES.test(type)) { toast(`${f.name}: only PDFs and pictures can be attached.`, 5000); continue; }
        if (f.size > UP_EACH) { toast(`${f.name} is over 8 MB.`, 5000); continue; }
        if (signerFiles.length >= UP_MAX) { toast(`At most ${UP_MAX} files.`, 5000); break; }
        if (signerFiles.reduce((n, x) => n + x.size, 0) + f.size > UP_TOTAL) { toast('The files must be under 18 MB together.', 5000); break; }
        signerFiles.push(Object.assign(f, { qsType: type }));
      }
      signBanner();
    };
    inp.click();
  }
  async function signerFilesBody() {
    const out = [];
    for (const f of signerFiles) out.push({ name: f.name, type: f.qsType || f.type, data: toB64(new Uint8Array(await f.arrayBuffer())) });
    return out;
  }
  async function declineAsSigner() {
    const sign = docSign;
    if (!sign || completing) return;
    const rec = await getRecord().catch(() => null);
    if (rec && (rec.completed || rec.declined)) { toast(rec.declined ? tw('alreadyDeclined') : tw('alreadySigned', { when: when(rec.completed) }), 5000); return; }
    const reason = prompt(tw('whyDecline', { by: sign.by }), '');
    if (reason === null) return;
    if (!confirm(tw('confirmDecline', { title: sign.title, by: sign.by }))) return;
    completing = true;
    busy(tw('telling', { by: sign.by }));
    try {
      const me = await clientInfo();
      const j = await (await fetch(scriptUrl(sign.dep), { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ action: 'sdecline', t: sign.key, reason: reason.trim().slice(0, 500), ip: me.ip, ua: me.ua, ...(sign.code ? { code: sign.code } : {}), ...(sign.vt ? { vt: sign.vt } : {}) }) })).json();
      if (!j.ok) throw new Error(R.serverWords(lang(), j.error || 'it was refused'));
      await saveNow({ declined: Date.now() });
      busy(''); toast(tw('declinedDone', { by: sign.by }), 7000);
      await closeEditor();
      goOnTo(j.redirect || (sign.redirect && sign.redirect.declined) || '', sign);
    } catch (e) { busy(''); toast(tw('declineFailed', { e: e.message }), 7000); }
    finally { completing = false; }
  }
  // Someone else should sign (v16), when the sender allowed it: they get their own link by
  // email, and this one stops working.
  function openPassOn() {
    const sign = docSign;
    if (!sign || !sign.reassign || completing) return;
    const wrap = el('div', 'sheet route-sheet pass-sheet');
    const cardEl = el('div', 'sheet-card');
    const close = () => wrap.remove();
    cardEl.append(el('p', null, tw('passTitle')), el('p', 'muted small route-note', tw('passText', { by: sign.by })));
    const mk = (id, ph, type) => { const i = el('input'); i.id = id; i.placeholder = ph; i.setAttribute('aria-label', ph); if (type) i.type = type; const r = el('label', 'route-row'); r.append(i); cardEl.append(r); return i; };
    const nm = mk('passName', tw('theirName')), em = mk('passEmail', tw('theirEmail'), 'email'), why = mk('passWhy', tw('why'));
    em.autocapitalize = 'off'; em.spellcheck = false;
    const problem = el('p', 'small code-problem'); problem.hidden = true; cardEl.append(problem);
    const col = el('div', 'col');
    const go = btn(tw('passSend'), async () => {
      const name = nm.value.trim(), email = em.value.trim();
      if (!name) { problem.hidden = false; problem.textContent = tw('needName'); return; }
      if (!/^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/.test(email)) { problem.hidden = false; problem.textContent = tw('needEmail'); return; }
      go.disabled = true; completing = true;
      busy(tw('passing', { name }));
      try {
        const me = await clientInfo();
        const j = await (await fetch(scriptUrl(sign.dep), { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ action: 'sreassign', t: sign.key, name, email, reason: why.value.trim().slice(0, 300), ip: me.ip, ua: me.ua, ...(sign.code ? { code: sign.code } : {}), ...(sign.vt ? { vt: sign.vt } : {}) }) })).json();
        busy('');
        if (!j.ok) { problem.hidden = false; problem.textContent = R.serverWords(lang(), j.error || 'it was refused'); go.disabled = false; return; }
        await saveNow({ passed: Date.now() });
        close();
        toast(tw('passDone', { name }), 8000);
        closeEditor();
      } catch (e) { busy(''); problem.hidden = false; problem.textContent = tw('passFailed', { e: e.message }); go.disabled = false; }
      finally { completing = false; }
    }, 'primary big');
    go.id = 'passSend';
    col.append(go, btn(tw('cancel'), close, 'ghost'));
    cardEl.append(col); wrap.append(cardEl); document.body.append(wrap);
    setTimeout(() => nm.focus(), 50);
  }

  // Out for signing (2026-12-26): where each document you sent on stands, asked of your Gmail
  // script (status), with Remind and Cancel. A finished one stays a week, then leaves the list.
  let outCache = { at: 0, docs: {} };
  const visibleGroups = (d) => (d.bulk || []).map((g, i) => ({ g, i })).filter(({ g }) => !g.hide && g.copies.some((c) => c.ref && !c.hide));
  const staleDone = (s) => s && s.status !== 'out' && Date.now() - (s.last || 0) > 7 * 86400000;
  async function refreshOut(live) {
    const wrap = $('outWrap'), list = $('outList');
    const docs = (live || []).filter((d) => (d.routed && d.routed.ref && !d.routed.hide) || visibleGroups(d).length);
    if (!docs.length || !canRoute()) { wrap.hidden = true; return; }
    if (Date.now() - outCache.at > 60000) {
      // Bulk copies too: asked 50 at a time (what the script answers in one go).
      const refs = docs.flatMap((d) => [...(d.routed && d.routed.ref && !d.routed.hide ? [d.routed.ref] : []),
        ...visibleGroups(d).flatMap(({ g }) => g.copies.filter((c) => c.ref && !c.hide).map((c) => c.ref))]);
      try {
        const got = {};
        for (let i = 0; i < refs.length; i += 50) {
          const j = await apiPost({ action: 'status', refs: refs.slice(i, i + 50) });
          (j.docs || []).forEach((x) => { got[x.ref] = x; });
        }
        outCache = { at: Date.now(), docs: got };
      } catch (e) { outCache = { at: Date.now(), docs: {}, error: e.message }; }
    }
    const rows = [];
    docs.forEach((d) => {
      if (d.routed && d.routed.ref && !d.routed.hide) {
        const s = outCache.docs[d.routed.ref];
        if (!staleDone(s)) rows.push({ at: d.routed.at || 0, d, s });
      }
      visibleGroups(d).forEach(({ g, i }) => {
        const copies = g.copies.filter((c) => c.ref && !c.hide);
        if (copies.every((c) => staleDone(outCache.docs[c.ref]))) return;
        rows.push({ at: g.at || 0, d, g, gi: i });
      });
    });
    rows.sort((a, b) => b.at - a.at);
    list.innerHTML = '';
    wrap.hidden = !rows.length;
    for (const x of rows.slice(0, 8)) {
      const row = el('div', 'drow');
      const main = el('button', 'row-main');
      const text = el('span', 'row-text');
      const meta = el('small');
      if (x.g) {
        const [label, cls] = groupLabel(x.g);
        meta.append(el('span', 'pill ' + cls, label));
        text.append(el('b', null, `${x.g.title || x.d.name} · ${x.g.copies.filter((c) => c.ref && !c.hide).length} separate copies`), meta);
        main.onclick = () => openBulkGroup(x.d, x.gi);
        main.dataset.bulk = '1';
      } else {
        const [label, cls] = outLabel(x.s, x.d.routed);
        meta.append(el('span', 'pill ' + cls, label));
        text.append(el('b', null, x.d.routed.title || x.d.name), meta);
        main.onclick = () => openOutDoc(x.d, x.s);
      }
      main.append(icon('mail', 'row-ic'), text);
      row.append(main);
      list.append(row);
    }
  }
  // A group's line: how many signed, how many are still out, any declined.
  function groupLabel(g) {
    const ss = g.copies.filter((c) => c.ref && !c.hide).map((c) => outCache.docs[c.ref]);
    if (!ss.some(Boolean)) return [outCache.error && /unknown action/i.test(outCache.error) ? 'Sent (update your script for its status)' : `Sent to ${ss.length}`, 'gray'];
    const done = ss.filter((s) => s && s.status === 'done').length, no = ss.filter((s) => s && s.status === 'declined').length;
    const out = ss.filter((s) => s && s.status === 'out').length;
    return [`${done} of ${ss.length} signed${out ? ` · ${out} waiting` : ''}${no ? ` · ${no} declined` : ''}`, done === ss.length ? 'green' : no ? 'orange' : 'blue'];
  }
  function openBulkGroup(d, gi) {
    const g = d.bulk[gi];
    const wrap = el('div', 'sheet route-sheet out-sheet bulk-sheet');
    const cardEl = el('div', 'sheet-card');
    const close = () => wrap.remove();
    const copies = g.copies.filter((c) => c.ref && !c.hide);
    cardEl.append(el('p', null, `${g.title || d.name}`));
    cardEl.append(el('p', 'muted small route-note', `${copies.length} separate copies, sent ${utc(g.at)}. Each person signs their own; tap one for its record.`));
    copies.forEach((c) => {
      const s = outCache.docs[c.ref];
      const [label, cls] = outLabel(s, { to: c.to });
      const r = el('button', 'bulk-copy');
      r.type = 'button';
      r.append(el('b', null, c.name), el('span', 'muted small', c.email), el('span', 'pill ' + cls, label));
      r.onclick = () => { close(); openOutDoc(d, s, { ref: c.ref, title: `${g.title || d.name} · ${c.name}`, to: c.to },
        async () => { const l = (await DB.get(d.id)).bulk; l[gi].copies = l[gi].copies.map((y) => (y.ref === c.ref ? { ...y, hide: true } : y)); await QS.patchDoc(d.id, { bulk: l }); }); };
      cardEl.append(r);
    });
    const col = el('div', 'col');
    const waiting = copies.filter((c) => (outCache.docs[c.ref] || {}).status === 'out');
    if (waiting.length) col.append(btn(`Remind the ${waiting.length} not signed yet`, async () => {
      let ok = 0; const why = new Set();
      for (const c of waiting) {
        busy(`Reminding ${ok + 1} of ${waiting.length}…`);
        try { await apiPost({ action: 'remind', ref: c.ref }); ok++; } catch (e) { why.add(e.message); }
      }
      busy('');
      toast(`Reminded ${ok} of ${waiting.length}` + (why.size ? `. Not sent: ${[...why].join('; ')}` : ''), 8000);
      outCache.at = 0; close(); refreshHome();
    }, 'primary big'));
    col.append(btn('Open my copy', () => { close(); resumeDoc(d.id); }, 'big'));
    col.append(btn('Remove this group from the list', async () => { const l = (await DB.get(d.id)).bulk; l[gi] = { ...l[gi], hide: true }; await QS.patchDoc(d.id, { bulk: l }); close(); refreshHome(); }, 'ghost'));
    col.append(btn('Close', close, 'ghost'));
    cardEl.append(col); wrap.append(cardEl);
    wrap.onclick = (e) => { if (e.target === wrap) close(); };
    document.body.append(wrap);
  }
  function outLabel(s, r) {
    if (!s) return [outCache.error && /unknown action/i.test(outCache.error) ? 'Sent (update your script for its status)' : `Sent to ${((r && r.to) || [])[0] || 'the next signer'}`, 'gray'];
    if (s.status === 'done') return ['Signed by everyone', 'green'];
    if (s.status === 'declined') { const x = s.signers.find((y) => y.state === 'declined'); return [`Declined by ${x ? x.name : 'a signer'}`, 'orange']; }
    if (s.status === 'void') return ['Cancelled', 'gray'];
    if (s.status === 'expired') return ['Expired', 'gray'];
    if (s.status === 'gone') return ['No longer tracked', 'gray'];
    const cur = s.signers[s.step - 1] || {};
    return [`Waiting for ${cur.name}${s.of > 1 ? ` (${s.step} of ${s.of})` : ''}${cur.state === 'opened' ? ' · opened' : ''}`, 'blue'];
  }
  // r: which request (the document's own, or one copy of a bulk send); hide removes it from the list.
  function openOutDoc(d, s, r = d.routed, hide = () => QS.patchDoc(d.id, { routed: { ...d.routed, hide: true } })) {
    const wrap = el('div', 'sheet route-sheet out-sheet');
    const cardEl = el('div', 'sheet-card');
    const close = () => wrap.remove();
    cardEl.append(el('p', null, r.title || d.name));
    if (!s) cardEl.append(el('p', 'muted small route-note', outLabel(s, r)[0]));
    else {
      s.signers.forEach((x, i) => {
        const r = el('div', 'out-signer');
        const st = x.state === 'signed' ? `✓ Signed ${utc(x.signed)}` : x.state === 'declined' ? `✕ Declined${s.reason ? ': "' + s.reason + '"' : ''}`
          : x.state === 'opened' ? `Opened ${utc(x.opened)}, not signed yet` : x.state === 'sent' ? 'Sent the link, not opened yet' : 'Waiting for the signers before';
        // Texted the link too (2026-12-26): the last 4 digits of the number, from the script.
        const tx = x.texted ? ` · texted to …${x.phone || ''} ${utc(x.texted)}` : '';
        r.append(el('b', null, `${i + 1}. ${x.name}`), el('span', 'muted small', x.email + tx), el('span', 'small', st));
        cardEl.append(r);
      });
      if (s.cc && s.cc.length) cardEl.append(el('p', 'muted small route-note', 'Copies to: ' + s.cc.map((c) => `${c.name} <${c.email}>`).join(', ') + (s.status === 'done' ? ' (sent)' : ' (when everyone has signed)')));
      if (s.locked) cardEl.append(el('p', 'small route-note code-problem', 'Locked: too many wrong access codes. Remind now sends the link again and unlocks it.'));
      if (s.status === 'done') cardEl.append(el('p', 'muted small route-note', 'Everyone has signed. The finished copy and its signing record went out by email.'));
      if (s.status === 'out' && s.reminders === false) cardEl.append(el('p', 'muted small route-note', 'Automatic reminders are off: your Gmail script could not set its timer. Remind by hand below.'));
    }
    const col = el('div', 'col');
    if (s && s.status === 'out') {
      col.append(btn('Remind now', async () => {
        try { const j = await apiPost({ action: 'remind', ref: r.ref }); toast(`Reminder sent to ${j.name}`); outCache.at = 0; close(); refreshHome(); }
        catch (e) { toast('Could not remind: ' + e.message, 6000); }
      }, 'primary big'));
      col.append(btn('Cancel this request', async () => {
        if (!confirm(`Cancel the request to sign ${r.title || d.name}? The link stops working and the person it is waiting on is told.`)) return;
        try { await apiPost({ action: 'void', ref: r.ref }); toast('Cancelled'); outCache.at = 0; close(); refreshHome(); }
        catch (e) { toast('Could not cancel: ' + e.message, 6000); }
      }, 'big'));
    }
    col.append(btn('Open my copy', () => { close(); resumeDoc(d.id); }, 'big'));
    col.append(btn('Remove from this list', async () => { await hide(); close(); refreshHome(); }, 'ghost'));
    col.append(btn('Close', close, 'ghost'));
    cardEl.append(col); wrap.append(cardEl);
    wrap.onclick = (e) => { if (e.target === wrap) close(); };
    document.body.append(wrap);
  }

  // ---------- templates ----------
  // A document saved once with its spots (who signs where), its signers and any fixed text, to
  // start the next one from. A template never keeps a signature, a drawing or a filled field:
  // those belong to one document. Stored beside the documents, marked template, never in Recent.
  const keepInTemplate = (it) => it.type !== 'sig' && !it.field;
  function templateSigners() {
    // The signers' order and names come along; their emails do not (the next lease is someone
    // else's), except your own.
    const me = String((getInbox() || {}).email || '').toLowerCase();
    return docSigners.map((x) => ({ key: x.key, name: x.name, email: me && String(x.email || '').toLowerCase() === me ? x.email : '' }));
  }
  async function saveAsTemplate() {
    if (!pdfBytes) return;
    await saveNow();
    let tpls = [];
    try { tpls = (await DB.all()).filter((d) => d.template && !d.deletedAt); } catch (e) { /* none */ }
    const rec = docId ? await DB.get(docId).catch(() => null) : null;
    const from = rec && rec.fromTemplate && tpls.find((t) => t.id === rec.fromTemplate);
    const typed = prompt('Name this template (for example "Lease, 169 Thomas"):', from ? from.name.replace(/\.pdf$/i, '') : baseName());
    if (!typed || !typed.trim()) return;
    const name = typed.trim().replace(/\.pdf$/i, '').slice(0, 120);
    const same = tpls.find((t) => t.name.replace(/\.pdf$/i, '').toLowerCase() === name.toLowerCase());
    if (same && !confirm(`Replace the template "${name}" with this one?`)) return;
    const kept = items.filter(keepInTemplate), left = items.length - kept.length;
    const t = {
      id: same ? same.id : 't' + Date.now(), template: true, name: name + '.pdf',
      pdf: new Blob([pdfBytes], { type: 'application/pdf' }), items: kept.map(serial), inks: [],
      signers: templateSigners(), wm: settings.wm || null, pn: settings.pn || null,
      created: same ? same.created : Date.now(), updated: Date.now(), used: same ? same.used : 0
    };
    try { await DB.put(t); } catch (e) { console.error(e); toast('Could not save the template on this device'); return; }
    const slots = kept.filter((it) => it.type === 'slot').length;
    toast(`${same ? 'Updated' : 'Saved'} the template "${name}"` + (slots ? `, with ${slots} signer spot${slots === 1 ? '' : 's'}` : '') +
      (left ? '. Signatures and filled-in fields are not kept in a template' : '') + '. Start from it on the home screen.', 7000);
  }
  // A new document from a template: its own copy, so the template stays as it was.
  async function useTemplate(id) {
    try {
      const t = await DB.get(id);
      if (!t) { toast('Template not found'); return; }
      const bytes = new Uint8Array(await t.pdf.arrayBuffer());
      const rec = {
        id: 'd' + Date.now(), name: t.name, pdf: new Blob([bytes], { type: 'application/pdf' }),
        items: (t.items || []).map((x) => ({ ...x })), inks: [], signers: (t.signers || []).map((x) => ({ ...x })),
        wm: t.wm || null, pn: t.pn || null, fromTemplate: t.id, created: Date.now(), updated: Date.now()
      };
      await DB.put(rec);
      t.used = Date.now(); await DB.put(t).catch(() => {});
      await openPdf(bytes, rec.name, rec);
      toast('A new document from the template. The template itself is unchanged.');
    } catch (e) { console.error(e); toast('Could not open the template'); }
  }
  function refreshTemplates(tpls) {
    const wrap = $('tplWrap'), list = $('tplList');
    if (!wrap) return;
    list.innerHTML = '';
    wrap.hidden = !tpls.length;
    tpls.sort((a, b) => (b.used || b.updated) - (a.used || a.updated));
    for (const t of tpls) {
      const row = el('div', 'drow');
      const main = el('button', 'row-main');
      const text = el('span', 'row-text');
      const slots = (t.items || []).filter((it) => it.type === 'slot').length;
      const meta = el('small');
      meta.append(el('span', 'pill gray', 'Template'), document.createTextNode(' ' + (slots ? `${slots} signer spot${slots === 1 ? '' : 's'}` : 'no signer spots') + (t.used ? ' · used ' + when(t.used) : '')));
      text.append(el('b', null, t.name.replace(/\.pdf$/i, '')), meta);
      main.append(icon('file', 'row-ic'), text);
      main.onclick = () => useTemplate(t.id);
      main.setAttribute('aria-label', 'Start a document from ' + t.name.replace(/\.pdf$/i, ''));
      const more = el('button', 'row-del', '⋯');
      more.setAttribute('aria-label', 'Rename or delete ' + t.name.replace(/\.pdf$/i, ''));
      more.onclick = (e) => { e.stopPropagation(); templateMenu(t); };
      row.append(main, more);
      list.append(row);
    }
  }
  function templateMenu(t) {
    const label = t.name.replace(/\.pdf$/i, '');
    const wrap = el('div', 'sheet route-sheet');
    const cardEl = el('div', 'sheet-card');
    const close = () => wrap.remove();
    cardEl.append(el('p', null, label));
    const signers = (t.signers || []).map((x) => x.name).filter(Boolean);
    cardEl.append(el('p', 'muted small route-note', signers.length ? 'Signers, in order: ' + signers.join(', ') + '.' : 'No signers set. Add them with Tools, Signers & order, after you start a document.'));
    const col = el('div', 'col');
    col.append(btn('Start a document from it', () => { close(); useTemplate(t.id); }, 'primary big'));
    col.append(btn('Rename', async () => {
      const n = prompt('Template name:', label);
      if (!n || !n.trim()) return;
      t.name = n.trim().replace(/\.pdf$/i, '').slice(0, 120) + '.pdf'; t.updated = Date.now();
      await DB.put(t); close(); refreshHome();
    }, 'big'));
    col.append(btn('Delete template', async () => {
      if (!confirm(`Delete the template "${label}"? Documents you started from it are kept.`)) return;
      await DB.del(t.id); close(); toast('Template deleted'); refreshHome();
    }, 'big danger-btn'));
    col.append(btn('Close', close, 'ghost'));
    cardEl.append(col); wrap.append(cardEl);
    wrap.onclick = (e) => { if (e.target === wrap) close(); };
    document.body.append(wrap);
  }
  QS.hooks.saveTemplate = saveAsTemplate;

  // A signing link (from an email the Gmail script sent): #sign=<script>~<key>. It opens the
  // PDF as it stands, for that person, and works once.
  const SIGN_LINK = /^#sign=([\w-]{10,200})~([a-f0-9]{64})$/;
  function checkSignLink() {
    const m = location.hash.match(SIGN_LINK);
    if (!m) return false;
    history.replaceState(null, '', location.pathname);
    openSignLink(m[1], m[2]);
    return true;
  }
  // An access code (2026-12-26): the sender gives it to the signer themselves; nothing of the
  // document is sent until it is right. Wrong five times locks the link (the script says so).
  // Agreeing to sign electronically (v13, BlueKeys parity: "one plain agree step before
  // signing, time-stamped on the certificate"). Asked once per signer on a signing link, before
  // anything is signed; the script records it on Google's clock. Reading the document and
  // declining never need it.
  const needsConsent = () => !!(docSign && docSign.cons && !docSign.agreed);
  let consentOpen = null;
  function askConsent() {
    if (!needsConsent()) return Promise.resolve(true);
    if (consentOpen) return consentOpen;
    consentOpen = new Promise((resolve) => {
      const wrap = el('div', 'sheet route-sheet consent-sheet');
      const cardEl = el('div', 'sheet-card');
      const done = (v) => { wrap.remove(); consentOpen = null; resolve(v); };
      cardEl.append(el('p', null, tw('consentTitle')),
        el('p', 'muted small route-note', tw('consentAsks', { by: docSign.by, title: docSign.title || '' })),
        el('p', 'small consent-text', tw('consentText1')),
        el('p', 'small consent-text', tw('consentText2', { by: docSign.by })));
      const col = el('div', 'col');
      const go = btn(tw('agree'), async () => { go.disabled = true; const ok = await recordConsent(); go.disabled = false; if (ok) done(true); }, 'primary big');
      go.id = 'consentAgree';
      const later = btn(tw('readFirst'), () => done(false), 'ghost'); later.id = 'consentLater';
      const no = btn(tw('declineBtn'), () => { done(false); declineAsSigner(); }, 'ghost'); no.id = 'consentDecline';
      col.append(go, later, no);
      cardEl.append(col); wrap.append(cardEl); document.body.append(wrap);
    });
    return consentOpen;
  }
  async function recordConsent() {
    busy(tw('savingAgree'));
    try {
      const me = await clientInfo();
      const res = await fetch(scriptUrl(docSign.dep), { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ action: 'sconsent', t: docSign.key, ip: me.ip, ua: me.ua, ...(docSign.code ? { code: docSign.code } : {}), ...(docSign.vt ? { vt: docSign.vt } : {}) }) });
      const j = await res.json();
      busy('');
      if (!j.ok) { toast(R.serverWords(lang(), j.error || tw('agreeFailed')), 8000); return false; }
      docSign.agreed = Number(j.at) || Date.now();
      await saveNow({ sign: docSign });
      signBanner();
      return true;
    } catch (e) {
      busy('');
      toast(tw('agreeFailed'), 8000);
      return false;
    }
  }
  function askAccessCode(by, title, problem) {
    return new Promise((resolve) => {
      const wrap = el('div', 'sheet route-sheet code-sheet');
      const cardEl = el('div', 'sheet-card');
      const close = (v) => { wrap.remove(); resolve(v); };
      cardEl.append(el('p', null, tw('codeTitle')), el('p', 'muted small route-note', tw('codeAsks', { by, title: title || '' })));
      if (problem) cardEl.append(el('p', 'small code-problem', problem));
      const inp = el('input'); inp.id = 'accessCode'; inp.autocomplete = 'off'; inp.autocapitalize = 'off'; inp.spellcheck = false; inp.placeholder = tw('codeTitle');
      inp.setAttribute('aria-label', tw('codeTitle'));
      const row = el('label', 'route-row'); row.append(inp); cardEl.append(row);
      const col = el('div', 'col');
      const go = btn(tw('open'), () => { const v = inp.value.trim(); if (v) close(v); }, 'primary big');
      inp.onkeydown = (e) => { if (e.key === 'Enter') go.click(); };
      col.append(go, btn(tw('cancel'), () => close(null), 'ghost'));
      cardEl.append(col); wrap.append(cardEl); document.body.append(wrap);
      setTimeout(() => inp.focus(), 50);
    });
  }
  async function openSignLink(dep, key) {
    try {
      const ex = (await DB.all()).find((d) => d.sign && d.sign.key === key && !d.deletedAt);
      if (ex) {
        await resumeDoc(ex.id);
        linkLang = (ex.sign && ex.sign.lang) || '';
        if (ex.completed) toast(tw('alreadySent', { when: when(ex.completed) }), 6000);
        else if (ex.passed) toast(tw('passedOn'), 6000);
        linkLang = null;
        return;
      }
    } catch (e) { /* open it from the link */ }
    if (linkLang === null) linkLang = '';
    try { await openSignLinkNow(dep, key); } finally { linkLang = null; }
  }
  async function openSignLinkNow(dep, key) {
    busy(tw('opening'));
    let j, code = '', vt = '';
    const me = await clientInfo();
    const fetchIt = async () => (await fetch(scriptUrl(dep) + '?' + new URLSearchParams({ action: 'sget', t: key, ip: me.ip, ua: me.ua, ...(code ? { code } : {}), ...(vt ? { vt } : {}) }))).json();
    try { j = await fetchIt(); }
    catch (e) { busy(''); toast(tw('openFailed'), 9000); return; }
    busy('');
    if (j && j.lang) linkLang = j.lang;
    let problem = '';
    while (j && (j.needCode || (!j.ok && code && /access code/i.test(j.error || '') && !/locked/i.test(j.error || '')))) {
      if (!j.ok) problem = j.error + '.';
      const asked = await askAccessCode(j.by || (j.needCode ? '' : 'The sender') || 'The sender', j.title || '', problem);
      if (!asked) { toast(tw('notOpened'), 6000); return; }
      code = asked;
      busy(tw('opening'));
      try { const prev = j; j = await fetchIt(); if (!j.ok && !j.by) Object.assign(j, { by: prev.by, title: prev.title }); }
      catch (e) { busy(''); toast(tw('openFailed'), 9000); return; }
      busy('');
    }
    // The email code (v16): sent by the script when the link is opened; typed here.
    while (j && j.ok && j.needEmailCode) {
      if (j.lang) linkLang = j.lang;
      const got = await askEmailCode(dep, key, code, j);
      if (!got) { toast(tw('notOpened'), 6000); return; }
      vt = got;
      busy(tw('opening'));
      try { j = await fetchIt(); }
      catch (e) { busy(''); toast(tw('openFailed'), 9000); return; }
      busy('');
    }
    if (!j || !j.ok) { toast(R.serverWords(lang(), (j && j.error) || tw('linkBroken')).replace(/([^.])$/, '$1.'), 10000); return; }
    const meta = { dep, key, who: String(j.signer && j.signer.key || ''), name: String(j.signer && j.signer.name || ''), by: String(j.by || 'The sender'),
      title: String(j.title || ''), step: j.step || 1, of: j.of || 1, signers: Array.isArray(j.signers) ? j.signers : [],
      ref: String(j.ref || ''), email: String(j.signer && j.signer.email || ''), log: Array.isArray(j.log) ? j.log.slice(-60) : [], seal: j.seal === true, code, ask: String(j.ask || '').slice(0, 200), up: j.up === true, tz: String(j.tz || '').slice(0, 60),
      // v13 (2026-12-28, BlueKeys parity): fields placed by position, a test document, and the
      // agreement to sign electronically (asked once, before signing).
      fields: Array.isArray(j.fields) ? j.fields.slice(0, 150) : [], test: j.test === true, cons: j.cons === true, agreed: Number(j.agreed) || 0,
      // v16: the device key from the email code, checkbox groups, where to go after, whether the
      // turn can be passed on, the language, and Google's clock for the signing date.
      vt, groups: Array.isArray(j.groups) ? j.groups.slice(0, 30) : [], redirect: j.redirect || null, reassign: j.reassign === true,
      lang: String(j.lang || ''), now: Number(j.now) || 0, nowAt: Date.now(),
      // v17: the sender let this signer change their date fields (editableDates).
      dateEditable: j.dateEditable === true };
    await openPdf(fromB64(j.data), j.name || 'document.pdf', null, null, meta);
    if (needsConsent() && !(await askConsent())) return;
    if (!guide) toast(tw('nothingMarked', { by: meta.by, title: meta.title }), 10000);
    else toast(tw('asksTap', { by: meta.by, title: meta.title }), 6000);
  }
  // The code the script emailed the signer (v16): typed here, checked by the script, which
  // gives back a key for this phone. A new code can be asked for; a wrong one says how many
  // tries are left.
  function askEmailCode(dep, key, code, j) {
    return new Promise((resolve) => {
      const wrap = el('div', 'sheet route-sheet code-sheet ecode-sheet');
      const cardEl = el('div', 'sheet-card');
      const close = (v) => { wrap.remove(); resolve(v); };
      const note = el('p', 'muted small route-note', tw(j.sent ? 'ecodeSent' : 'ecodeWaiting', { to: j.to || '' }));
      cardEl.append(el('p', null, tw('ecodeTitle')), note);
      const problem = el('p', 'small code-problem'); problem.hidden = true;
      const inp = el('input'); inp.id = 'emailCode'; inp.inputMode = 'numeric'; inp.autocomplete = 'one-time-code'; inp.maxLength = 6;
      inp.placeholder = tw('ecodePlaceholder'); inp.setAttribute('aria-label', tw('ecodePlaceholder'));
      const row = el('label', 'route-row'); row.append(inp); cardEl.append(row, problem);
      const post = async (body) => (await fetch(scriptUrl(dep), { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ t: key, ...(code ? { code } : {}), ...body }) })).json();
      const say = (t) => { problem.hidden = !t; problem.textContent = t || ''; };
      const col = el('div', 'col');
      const go = btn(tw('ecodeConfirm'), async () => {
        const v = inp.value.replace(/\D/g, '');
        if (v.length !== 6) { say(tw('ecodePlaceholder')); return; }
        go.disabled = true; say(tw('checking'));
        try {
          const me = await clientInfo();
          const a = await post({ action: 'sverify', ecode: v, ip: me.ip, ua: me.ua });
          go.disabled = false;
          if (a.ok && a.vt) { close(a.vt); return; }
          say(R.serverWords(lang(), a.error || 'That code is not right'));
          inp.select();
        } catch (e) { go.disabled = false; say(tw('openFailed')); }
      }, 'primary big');
      go.id = 'emailCodeGo';
      inp.oninput = () => { if (inp.value.replace(/\D/g, '').length === 6) go.click(); };
      inp.onkeydown = (e) => { if (e.key === 'Enter') go.click(); };
      const again = btn(tw('ecodeResend'), async () => {
        again.disabled = true;
        try { const a = await post({ action: 'scode' }); say(a.ok ? '' : R.serverWords(lang(), a.error || '')); if (a.ok) note.textContent = tw('ecodeResent', { to: a.to || j.to || '' }); }
        catch (e) { say(tw('openFailed')); }
        setTimeout(() => { again.disabled = false; }, 20000);
      }, 'ghost');
      again.id = 'emailCodeAgain';
      col.append(go, again, btn(tw('cancel'), () => close(null), 'ghost'));
      cardEl.append(col); wrap.append(cardEl); document.body.append(wrap);
      setTimeout(() => inp.focus(), 50);
    });
  }

  // One public signing link (v16): #public=<script>~<link id>. Anyone who opens it types their
  // name and email and gets their own copy, opened right here once they confirm the email code.
  const PUBLIC_LINK = /^#public=([\w-]{10,200})~([a-f0-9]{20})$/;
  function checkPublicLink() {
    const m = location.hash.match(PUBLIC_LINK);
    if (!m) return false;
    history.replaceState(null, '', location.pathname);
    openPublicLink(m[1], m[2]);
    return true;
  }
  async function openPublicLink(dep, pid) {
    linkLang = '';
    busy(tw('opening'));
    let j;
    try { j = await (await fetch(scriptUrl(dep) + '?' + new URLSearchParams({ action: 'pget', p: pid }))).json(); }
    catch (e) { busy(''); toast(tw('openFailed'), 9000); linkLang = null; return; }
    busy('');
    if (!j || !j.ok) { toast(R.serverWords(lang(), (j && j.error) || tw('linkBroken')), 10000); linkLang = null; return; }
    linkLang = j.lang || '';
    const start = await new Promise((resolve) => {
      const wrap = el('div', 'sheet route-sheet public-sheet');
      const cardEl = el('div', 'sheet-card');
      const close = (v) => { wrap.remove(); resolve(v); };
      if (j.test) cardEl.append(el('span', 'test-pill', 'TEST'));
      cardEl.append(el('p', null, tw('pubTitle', { by: j.by, title: j.title })), el('p', 'muted small route-note', tw('pubText')));
      const mk = (id, ph, v, type) => { const i = el('input'); i.id = id; i.placeholder = ph; i.setAttribute('aria-label', ph); i.value = v || ''; if (type) i.type = type; const r = el('label', 'route-row'); r.append(i); cardEl.append(r); return i; };
      const d = readJSON(DETAILS_KEY, {}) || {};
      const nm = mk('pubName', tw('yourName'), d.name || readJSON('qs.myName', '') || ''), em = mk('pubEmail', tw('yourEmail'), d.email || '', 'email');
      em.autocapitalize = 'off'; em.spellcheck = false;
      const problem = el('p', 'small code-problem'); problem.hidden = true; cardEl.append(problem);
      const col = el('div', 'col');
      const go = btn(tw('pubGo'), async () => {
        const name = nm.value.trim(), email = em.value.trim();
        if (!name) { problem.hidden = false; problem.textContent = tw('needName'); return; }
        if (!/^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/.test(email)) { problem.hidden = false; problem.textContent = tw('needEmail'); return; }
        go.disabled = true;
        busy(tw('pubStarting'));
        try {
          const me = await clientInfo();
          const a = await (await fetch(scriptUrl(dep), { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ action: 'pstart', p: pid, name, email, ip: me.ip, ua: me.ua }) })).json();
          busy('');
          if (!a.ok) { problem.hidden = false; problem.textContent = R.serverWords(lang(), a.error || ''); go.disabled = false; return; }
          saveDetail('name', name); saveDetail('email', email);
          close(a);
        } catch (e) { busy(''); problem.hidden = false; problem.textContent = tw('pubFailed', { e: e.message }); go.disabled = false; }
      }, 'primary big');
      go.id = 'pubGo';
      col.append(go, btn(tw('cancel'), () => close(null), 'ghost'));
      cardEl.append(col); wrap.append(cardEl); document.body.append(wrap);
      setTimeout(() => (nm.value ? em : nm).focus(), 50);
    });
    if (!start) { linkLang = null; return; }
    await openSignLink(start.base || dep, start.key);
    linkLang = null;
  }

  // A "Sign now" link in his own Inbox email (2026-12-26, his ask: open the document straight
  // from the email, "instead of me having to select the PDF app to open"):
  // #inbox=<file name, URL-encoded>. It names the PDF by what the sender knows when writing
  // the email, its attachment file name (or the subject), never the Inbox key: the key stays
  // on this phone. Opens the newest unsigned Inbox document whose file name matches, else
  // whose subject does; nothing matching opens the Inbox list and says so.
  const INBOX_LINK = /^#inbox=([^#]{1,600})$/;
  // The same link as a query (2026-12-28): ?inbox=<file name>. Some mail apps and link checkers
  // treat what follows # badly; the test email from his own script uses this form.
  const INBOX_QUERY = /[?&]inbox=([^&#]{1,600})/;
  const linkWords = (s) => String(s || '').toLowerCase().replace(/^\s*(re|fwd?):\s*/g, '').replace(/^\s*quicksign:\s*/i, '').replace(/\.pdf$/i, '').replace(/\s+/g, ' ').trim();
  // Best match for the link's words: the file name exactly, then the subject exactly, then a
  // subject that contains them. Newest first within each (the list comes newest first).
  function inboxLinkMatch(list, want) {
    const w = linkWords(want);
    if (!w) return null;
    const byName = list.filter((it) => linkWords(it.name) === w);
    if (byName.length) return byName[0];
    const bySubject = list.filter((it) => linkWords(it.subject) === w);
    if (bySubject.length) return bySubject[0];
    return list.find((it) => w.length >= 4 && linkWords(it.subject).includes(w)) || null;
  }
  function checkInboxLink() {
    const m = location.hash.match(INBOX_LINK) || location.search.match(INBOX_QUERY);
    if (!m) return false;
    history.replaceState(null, '', location.pathname);
    let want = m[1];
    try { want = decodeURIComponent(m[1].replace(/\+/g, ' ')); } catch (e) { /* use it as it came */ }
    // gmail.js and drive.js (the Google Inbox, Settings) load after this file: wait for them.
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => openInboxLink(want), { once: true });
    else openInboxLink(want);
    return true;
  }
  async function openInboxLink(want) {
    if (!getInbox()) {
      toast('Connect your Inbox on this phone first, then tap Sign now in the email again.', 9000);
      inboxSetup();
      return;
    }
    busy('Finding the document…');
    let list;
    try { list = (await api('list')).items || []; }
    catch (e) { busy(''); show('inbox'); refreshInboxList(); return; }
    busy('');
    gotInboxItems(list);
    renderWaiting();
    // Unsigned only: one already completed on this phone is not opened again.
    let docs = [];
    try { docs = await DB.all(); } catch (e) { /* none on this phone */ }
    const finished = new Set(docs.filter((d) => d.inbox && d.inbox.id && d.completed && !d.deletedAt).map((d) => d.inbox.id));
    const it = inboxLinkMatch(list.filter((x) => !finished.has(x.id)), want);
    if (it) { await openInboxItem(it); return; }
    show('inbox'); renderInboxList();
    toast(`"${want}" is not waiting in your Inbox (it may be signed already). Here is everything that is.`, 9000);
  }
  QS.inboxLinkMatch = inboxLinkMatch;

  // ---------- share / save sheet ----------
  const fmtSize = (n) => n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB';
  function openSheet(files, msg) {
    exportFiles = files;
    $('sheetMsg').textContent = msg;
    const one = files.length === 1 ? files[0] : null;
    $('sheetSize').textContent = one ? fmtSize(one.size) : '';
    $('sheetPdfOpts').hidden = !(one && one.type === 'application/pdf' && QS.hooks.pdfOptions);
    $('sheetShare').hidden = !(navigator.canShare && navigator.canShare({ files }));
    $('sheet').hidden = false;
    if (QS.hooks.sheetOpened) QS.hooks.sheetOpened(files);
  }
  $('sheetClose').onclick = () => { $('sheet').hidden = true; };
  $('sheetShare').onclick = async () => {
    try { await navigator.share({ files: exportFiles }); }
    catch (err) { if (err.name !== 'AbortError') toast('Share failed — try Save'); }
  };
  $('sheetSave').onclick = () => {
    exportFiles.forEach((f, i) => setTimeout(() => {
      const a = el('a');
      a.href = URL.createObjectURL(f); a.download = f.name;
      document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    }, i * 400));
    toast('Saved to Downloads');
  };

  // ---------- new versions of the PDF (page tools, reading text) ----------
  // The version before is kept on the document, so one step can be undone.
  async function replaceDocument(bytes, newItems, newInks, label, extra) {
    if (!docId) throw new Error('This document is not saved on this phone');
    await saveNow();
    const d = await DB.get(docId);
    d.undo = { pdf: d.pdf, items: d.items || [], inks: d.inks || [], ocr: d.ocr || null, label, at: Date.now() };
    d.pdf = new Blob([bytes], { type: 'application/pdf' });
    d.items = newItems; d.inks = newInks; d.updated = Date.now();
    // The scan as it came (tools.js, Scan look) no longer matches pages changed another way:
    // a new look must never bring back pages he reordered or text he made searchable.
    if (!/^Scan look/.test(label)) delete d.scanOriginal;
    if (extra) Object.assign(d, extra);
    await DB.put(d);
    await resumeDoc(docId);
  }
  async function undoInfo() {
    if (!docId) return null;
    const d = await DB.get(docId);
    return d && d.undo ? { label: d.undo.label, at: d.undo.at } : null;
  }
  async function undoLast() {
    const d = docId && await DB.get(docId);
    if (!d || !d.undo) return false;
    await saveNow();
    const u = d.undo; delete d.undo;
    d.pdf = u.pdf; d.items = u.items; d.inks = u.inks; d.ocr = u.ocr; d.updated = Date.now();
    await DB.put(d);
    await resumeDoc(docId);
    return true;
  }
  // A new document in Recent, without opening it (page tools: "Save selected as new").
  async function saveNewDoc(bytes, name) {
    const id = 'd' + Date.now();
    await DB.put({ id, name, pdf: new Blob([bytes], { type: 'application/pdf' }), items: [], created: Date.now(), updated: Date.now() });
    return id;
  }
  async function getRecord() { return docId ? DB.get(docId) : null; }
  async function patchRecord(patch) { const d = docId && await DB.get(docId); if (d) { Object.assign(d, patch); await DB.put(d); } }

  $('moreTools').onclick = () => { exitDraw(); select(null); if (QS.hooks.openTools) QS.hooks.openTools(); };
  Object.assign(QS, {
    $, el, btn, toast, busy, show, clamp, loadImg, when, today, safeText, toPdf, hexRgb, fmtSize, baseName, canvasBytes,
    state: () => ({ pdfBytes, fileName, docId, pages, items, inks, settings, docInbox }),
    serialItems: () => items.map(serial),
    openPdf, resumeDoc, saveNow, buildPdf, composePage, openSheet, exitDraw, select, visiblePageIndex,
    placeMark, placeStamp, replaceDocument, undoInfo, undoLast, getRecord, patchRecord, saveNewDoc,
    setSettings(patch) { settings = { ...settings, ...patch }; renderExtras(); scheduleSave(); },
    getExportFiles: () => exportFiles,
    currentScreen,
    // for drive.js (Settings, Google Drive): the Gmail script connection and saved documents
    api, apiPost, getInbox, toB64, readJSON, writeJSON, openConnect, shortFrom, refreshInboxList,
    getDoc: (id) => (id ? DB.get(id) : Promise.resolve(null)),
    allDocs: () => DB.all(),
    async patchDoc(id, patch) { const d = id && await DB.get(id); if (d) { Object.assign(d, patch); await DB.put(d); } }
  });

  // ---------- start ----------
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  purgeTrash().then(refreshHome);
  function checkConnectLink() {
    const m = location.hash.match(/^#connect=([A-Za-z0-9]+)$/);
    if (!m) return false;
    history.replaceState(null, '', location.pathname);
    openConnect(m[1]);
    return true;
  }
  window.addEventListener('hashchange', () => { if (!checkConnectLink() && !checkSignLink() && !checkPublicLink()) checkInboxLink(); });
  if (!checkConnectLink() && !checkSignLink() && !checkPublicLink() && !checkInboxLink()) loadShared();

  // "Open with" Quick Sign (2026-12-04): Android's Open with list hands the
  // PDF to the Quick Sign app (android/), and Chrome passes it here. Same
  // opening path as a shared PDF. Absent on browsers without file handling.
  //
  // The Android app marks a file launch with a page address of its own (2026-12-08):
  // ?scanned=<time> after Scan, ?opened=<time> after Open with (LauncherActivity). A launch
  // to the address already open could be treated as a reload, which carries no file: his
  // first scan came back to a reloaded home screen with nothing in it. The mark also says a
  // scan is on its way, so a scan that does not arrive is said, not left silent.
  if ('launchQueue' in window && typeof window.launchQueue.setConsumer === 'function') {
    const launch = new URLSearchParams(location.search);
    // A scan that came through Share is loadShared's (?shared=1&scanned=share), not this one's.
    const scanned = launch.has('scanned') && !launch.has('shared'), marked = scanned || launch.has('opened');
    let arrived = false;
    const unmark = () => { if (marked && new URLSearchParams(location.search).has(scanned ? 'scanned' : 'opened')) history.replaceState(null, '', location.pathname); };
    if (marked) {
      QS.report(scanned ? 'scan-launch' : 'open-launch', {});
      setTimeout(() => {
        if (arrived) return;
        QS.report(scanned ? 'scan-launch-nofile' : 'open-launch-nofile', {});
        unmark();
        console.warn('Quick Sign: a ' + (scanned ? 'scan' : 'file') + ' launch arrived with no file');
        // Only the old app (1.2.0 and before) sends a scan this way; from 1.2.1 a scan comes
        // through Share (?shared=1&scanned=share). Its scans never arrive on his phone, so the
        // answer is the new app, not "scan again" (2026-12-08).
        if (scanned) toast('Your scan did not come through because this phone has the old Quick Sign app. Uninstall it, install the new one, then scan again.', 20000,
          { label: 'Get the new app', fn: () => window.open('https://github.com/michaelhomere-spec/Quiksign/releases/latest/download/quicksign.apk', '_blank') });
        // Open with delivered nothing (seen on his phone for scans, 2026-12-08): say what works.
        else if (!scanned) toast('That PDF did not come through. In the other app, use Share → Quick Sign instead.', 10000);
      }, 8000);
    }
    window.launchQueue.setConsumer(async (params) => {
      const handle = params && params.files && params.files[0];
      if (!handle) return;
      arrived = true;
      if (marked) QS.report(scanned ? 'scan-launch-file' : 'open-launch-file', {});
      unmark();
      try {
        const file = await handle.getFile();
        await openPdf(new Uint8Array(await file.arrayBuffer()), file.name);
        if (scanned && QS.hooks.scanArrived) await QS.hooks.scanArrived();
      } catch (err) { console.error(err); toast('Could not open that PDF'); }
    });
  }
})();
