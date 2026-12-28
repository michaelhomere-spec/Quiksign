/* Quick Sign: Settings and Google Drive (2026-12-08).

   His ask: "Is there a way to save docs to drive from this app. In settings there should be
   a link to Google drive option for storage." Then, for people he gives the app to: "You can
   build it" (Sign in with Google, so they connect Drive in one tap).

   Two ways to reach Drive; Settings offers the first when it exists:
   1. Sign in with Google (GOOGLE_CLIENT_ID below). Google's own sign-in page, then the
      app saves straight to Drive. Access is "drive.file": only files Quick Sign itself
      makes, never the rest of their Drive. No server: the sign-in comes back to this page
      with a one-hour access key (OAuth for client-side web apps). After an hour, the next
      save asks for one tap; Google answers at once without a screen when it can
      (prompt=none). A save never leaves the export screen by itself: the person decides
      when to go to Google, so the Share button is never pulled away from them.
   2. Through the Gmail Inbox script (apps-script/QuickSignInbox.gs, "drive" and "save"),
      for someone who already set the script up. A script from before Drive answers
      "unknown action" and Settings shows the one update to make.

   Rules, either way:
   - One folder, "Quick Sign" unless they type another. PDFs only, 30 MB at most.
   - Save automatically (on when connected): every PDF exported or completed. Saving the
     same document again replaces its earlier copy (Google: the same file, new contents;
     script: the old copy goes to the Drive trash after the new one is saved).
   - A save that could not happen says why; the PDF is still on the phone. A save waiting
     for a sign-in is kept with its document and sent after the sign-in.
   - These settings and the access key are kept on this phone only. */
(() => {
  'use strict';
  const QS = window.QS;
  const { $, el, btn, toast } = QS;
  const KEY = 'qs.drive';
  const TOKEN_KEY = 'qs.driveToken';
  const AUTH_KEY = 'qs.driveAuth';
  const DEFAULT_FOLDER = 'Quick Sign';
  const MAX_BYTES = 30 * 1024 * 1024;
  const SCRIPT_URL = new URL('apps-script/QuickSignInbox.gs', location.href).href;
  const APPS_SCRIPT_HOME = 'https://script.google.com/home';

  // The OAuth client of his Google Cloud project "Quick Sign" (made 2026-12-08). A client ID
  // is not a secret: it only names the app on Google's sign-in screen. (Tests may set
  // window.QUICKSIGN_GOOGLE_CLIENT_ID; '' turns Sign in with Google off.)
  const GOOGLE_CLIENT_ID = window.QUICKSIGN_GOOGLE_CLIENT_ID ?? '1931387261-me5bnv8p7m21trbjl1lq2ohd39229nu3.apps.googleusercontent.com';
  const SCOPE = 'https://www.googleapis.com/auth/drive.file';
  // The Inbox through Google sign-in (gmail.js, 2026-12-26) shares this sign-in and key.
  const GMAIL_SCOPE = 'https://www.googleapis.com/auth/gmail.modify';
  const inboxViaGoogle = () => { const c = QS.getInbox(); return !!(c && c.method === 'google'); };
  const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
  const API = 'https://www.googleapis.com/drive/v3';
  const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
  const FOLDER_MIME = 'application/vnd.google-apps.folder';
  const REDIRECT_URI = new URL('./', location.href).href;
  const googleReady = () => !!GOOGLE_CLIENT_ID;

  const get = () => QS.readJSON(KEY) || {};
  const set = (patch) => QS.writeJSON(KEY, { ...get(), ...patch });
  const forget = (k) => { try { localStorage.removeItem(k); } catch (e) { /* ignore */ } };
  const folderOf = () => get().folder || DEFAULT_FOLDER;
  // Folders by property (2026-12-26, his ask: auto-file "in the right folder", he files by
  // property LLC): rules of words -> a folder inside the Quick Sign folder. The first rule
  // whose words are in the document's name or email subject picks the folder; no match, the
  // Quick Sign folder itself.
  const rulesOf = () => (Array.isArray(get().rules) ? get().rules : []);
  function subFolderFor(text) {
    const t = String(text || '').toLowerCase();
    const r = rulesOf().find((x) => x.match && t.includes(String(x.match).toLowerCase()));
    return r ? cleanFolder(r.folder) : '';
  }
  async function textOfDoc(file, docId) {
    const doc = docId ? await QS.getDoc(docId).catch(() => null) : null;
    return [file && file.name, doc && doc.name, doc && doc.routed && doc.routed.title, doc && doc.inbox && doc.inbox.subject].filter(Boolean).join(' | ');
  }
  // A connection made before Sign in with Google existed has no method: it is the script.
  const methodOf = () => get().method || (get().on ? 'script' : '');
  const viaGoogle = () => methodOf() === 'google';
  const isOn = () => !!(get().on && (viaGoogle() ? googleReady() : QS.getInbox()));
  const isOutdated = (e) => /unknown action/i.test(String(e && e.message));
  const needsSignIn = (e) => !!(e && e.signIn);
  const signInError = () => Object.assign(new Error('Google wants you to sign in again'), { signIn: true });
  const cleanFolder = (n) => String(n || '').replace(/[\\/]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100) || DEFAULT_FOLDER;
  const randomHex = () => [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
  QS.hooks.go = QS.hooks.go || ((url) => location.assign(url));

  // ---------- Sign in with Google ----------
  const token = () => { const t = QS.readJSON(TOKEN_KEY); return t && t.token && t.exp > Date.now() + 60000 ? t.token : null; };
  const tokenHas = (scope) => { const t = QS.readJSON(TOKEN_KEY); return !!(t && t.token && (!t.scope || t.scope.split(' ').includes(scope))); };
  // Everything this phone uses Google for, so a fresh key covers all of it.
  function scopesFor(then) {
    const want = new Set();
    if (then === 'inbox' || inboxViaGoogle()) want.add(GMAIL_SCOPE);
    if (then !== 'inbox' || (viaGoogle() && get().on)) want.add(SCOPE);
    return [...want].join(' ');
  }
  function signIn({ silent = false, first = false, then = 'pending' } = {}) {
    const state = randomHex();
    QS.writeJSON(AUTH_KEY, { state, then, silent, at: Date.now() });
    const q = new URLSearchParams({ client_id: GOOGLE_CLIENT_ID, redirect_uri: REDIRECT_URI, response_type: 'token', scope: scopesFor(then), include_granted_scopes: 'true', state });
    if (silent) q.set('prompt', 'none');
    else if (first) q.set('prompt', 'select_account');
    const hint = get().email || (QS.getInbox() || {}).email;
    if (hint) q.set('login_hint', hint);
    QS.hooks.go(AUTH_URL + '?' + q.toString());
  }
  // Google sends the person back here with #access_token=… or #error=…
  function readReturn() {
    if (!/(^#|&)(access_token|error)=/.test(location.hash)) return null;
    const h = new URLSearchParams(location.hash.slice(1));
    const pend = QS.readJSON(AUTH_KEY);
    if (!pend || h.get('state') !== pend.state) return null; // not a sign-in this phone started
    history.replaceState(null, '', location.pathname + location.search);
    forget(AUTH_KEY);
    const tok = h.get('access_token');
    if (tok) {
      QS.writeJSON(TOKEN_KEY, { token: tok, exp: Date.now() + (Number(h.get('expires_in')) || 3600) * 1000, scope: h.get('scope') || '' });
      return { ok: true, then: pend.then };
    }
    return { ok: false, error: h.get('error') || 'unknown', silent: pend.silent, then: pend.then };
  }

  async function gapi(url, opts = {}, what = 'Google Drive') {
    const t = token();
    if (!t) throw signInError();
    const res = await fetch(url, { ...opts, headers: { Authorization: 'Bearer ' + t, ...(opts.headers || {}) } });
    if (res.status === 401) { forget(TOKEN_KEY); throw signInError(); }
    const j = await res.json().catch(() => ({}));
    if (res.status === 403 && what === 'Gmail' && !tokenHas(GMAIL_SCOPE)) throw signInError();
    if (!res.ok) throw Object.assign(new Error((j.error && j.error.message) || what + ' answered ' + res.status), { status: res.status });
    return j;
  }
  QS.google = {
    ready: googleReady,
    signIn,
    api: (url, opts, what) => {
      if (what === 'Gmail' && token() && !tokenHas(GMAIL_SCOPE)) return Promise.reject(signInError());
      return gapi(url, opts, what);
    }
  };
  async function googleFolder() {
    const name = cleanFolder(folderOf());
    const d = get();
    if (d.folderId && d.folder === name) {
      try {
        const f = await gapi(`${API}/files/${encodeURIComponent(d.folderId)}?fields=id,name,trashed,webViewLink`);
        if (!f.trashed) return f;
      } catch (e) { if (needsSignIn(e)) throw e; /* gone: find or make it again */ }
    }
    // drive.file only ever sees folders Quick Sign made, so this finds Quick Sign's own folder.
    const q = `name = '${name.replace(/['\\]/g, '\\$&')}' and mimeType = '${FOLDER_MIME}' and trashed = false and 'root' in parents`;
    const list = await gapi(`${API}/files?q=${encodeURIComponent(q)}&fields=files(id,name,webViewLink)&spaces=drive`);
    let f = list.files && list.files[0];
    if (!f) {
      f = await gapi(`${API}/files?fields=id,name,webViewLink`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, mimeType: FOLDER_MIME, parents: ['root'] })
      });
    }
    set({ folder: f.name, folderId: f.id, folderUrl: f.webViewLink || `https://drive.google.com/drive/folders/${f.id}` });
    return f;
  }
  function multipart(meta, file) {
    const b = 'quicksign' + randomHex();
    const body = new Blob([
      `--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${b}\r\nContent-Type: application/pdf\r\n\r\n`,
      file, `\r\n--${b}--\r\n`
    ]);
    return { body, type: 'multipart/related; boundary=' + b };
  }
  async function googleSubFolder(parent, name) {
    if (!name) return parent;
    const ids = get().subIds || {};
    if (ids[name]) {
      try {
        const f = await gapi(`${API}/files/${encodeURIComponent(ids[name])}?fields=id,name,trashed,parents`);
        if (!f.trashed && (f.parents || []).includes(parent.id)) return f;
      } catch (e) { if (needsSignIn(e)) throw e; }
    }
    const q = `name = '${name.replace(/['\\]/g, '\\$&')}' and mimeType = '${FOLDER_MIME}' and trashed = false and '${parent.id}' in parents`;
    const list = await gapi(`${API}/files?q=${encodeURIComponent(q)}&fields=files(id,name)&spaces=drive`);
    let f = list.files && list.files[0];
    if (!f) f = await gapi(`${API}/files?fields=id,name`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, mimeType: FOLDER_MIME, parents: [parent.id] }) });
    set({ subIds: { ...ids, [name]: f.id } });
    return f;
  }
  async function saveGoogle(file, docId) {
    const base = await googleFolder();
    const sub = subFolderFor(await textOfDoc(file, docId));
    const folder = await googleSubFolder(base, sub);
    const doc = await QS.getDoc(docId).catch(() => null);
    const prev = doc && doc.drive && doc.drive.method === 'google' ? doc.drive.id : '';
    let j = null, replaced = false;
    if (prev) {
      try {
        const m = multipart({ name: file.name }, file);
        j = await gapi(`${UPLOAD}/files/${encodeURIComponent(prev)}?uploadType=multipart&fields=id,name,webViewLink,trashed`, { method: 'PATCH', headers: { 'Content-Type': m.type }, body: m.body });
        if (j.trashed) j = null; else replaced = true;
      } catch (e) { if (needsSignIn(e)) throw e; j = null; /* deleted in Drive: save a new one */ }
    }
    if (!j) {
      const m = multipart({ name: file.name, mimeType: 'application/pdf', parents: [folder.id] }, file);
      j = await gapi(`${UPLOAD}/files?uploadType=multipart&fields=id,name,webViewLink`, { method: 'POST', headers: { 'Content-Type': m.type }, body: m.body });
    }
    const url = j.webViewLink || `https://drive.google.com/file/d/${j.id}/view`;
    if (docId) await QS.patchDoc(docId, { drive: { method: 'google', id: j.id, url, at: Date.now() }, drivePending: null }).catch(() => {});
    return { id: j.id, url, name: j.name || file.name, folder: sub ? `${get().folder}/${sub}` : get().folder, folderUrl: sub ? `https://drive.google.com/drive/folders/${folder.id}` : get().folderUrl, replaced };
  }
  async function googleEmail() {
    try { const a = await gapi(`${API}/about?fields=user(emailAddress)`); return (a.user && a.user.emailAddress) || ''; }
    catch (e) { if (needsSignIn(e)) throw e; return ''; }
  }

  // A save waiting for a sign-in is kept with its document.
  async function keepPending(file, docId) {
    if (!docId) return false;
    await QS.patchDoc(docId, { drivePending: file, drivePendingAt: Date.now() });
    return true;
  }
  async function sendPending() {
    let docs = [];
    try { docs = (await QS.allDocs()).filter((d) => d.drivePending && !d.deletedAt); } catch (e) { return; }
    let sent = 0, last = null;
    for (const d of docs) {
      const f = d.drivePending;
      const file = f instanceof File ? f : new File([f], (d.name || 'document').replace(/\.pdf$/i, '') + '-signed.pdf', { type: 'application/pdf' });
      try { last = await saveGoogle(file, d.id); sent++; }
      catch (e) { if (needsSignIn(e)) return; toast('Not saved to Drive: ' + e.message, 6000); }
    }
    if (sent) toast(sent === 1 ? `Saved to Google Drive, "${last.folder}"` : `Saved ${sent} PDFs to Google Drive, "${last.folder}"`, 4000);
  }

  // ---------- Gmail script ----------
  async function connectScript(folder) {
    const j = await QS.api('drive', { folder });
    set({ method: 'script', on: true, folder: j.folder, folderUrl: j.folderUrl, email: j.email, auto: get().auto !== false, outdated: false });
    return j;
  }
  async function saveScript(file, docId) {
    const doc = await QS.getDoc(docId).catch(() => null);
    const bytes = new Uint8Array(await file.arrayBuffer());
    const prev = doc && doc.drive && doc.drive.method !== 'google' ? doc.drive.id : '';
    const sub = subFolderFor(await textOfDoc(file, docId));
    const j = await QS.apiPost({ action: 'save', folder: folderOf(), sub, name: file.name, pdf: QS.toB64(bytes), replaceId: prev || '' });
    if (!sub) set({ folder: j.folder, folderUrl: j.folderUrl });
    if (docId) await QS.patchDoc(docId, { drive: { method: 'script', id: j.id, url: j.url, at: Date.now() } }).catch(() => {});
    return j;
  }

  // Where the finished copy of a document sent to other signers goes: the Gmail script files it
  // there when the last person signs (only when Drive is on and saving automatically).
  QS.drive = {
    target(title, more) {
      if (!isOn() || get().auto === false) return null;
      const d = new Date(), ymd = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      const name = `${String(title || 'document').replace(/\.pdf$/i, '').replace(/[\\/]/g, '-').slice(0, 150)} - signed ${ymd}.pdf`;
      return { base: folderOf(), sub: subFolderFor([title, more].filter(Boolean).join(' | ')), name };
    }
  };

  async function save(file, docId) {
    if (file.size > MAX_BYTES) throw new Error(`This PDF is ${QS.fmtSize(file.size)}. Drive saving takes 30 MB at most: tap Make smaller first`);
    return viaGoogle() ? saveGoogle(file, docId) : saveScript(file, docId);
  }

  // ---------- the export screen ----------
  let sheetFile = null, sheetDocId = null, savedUrl = null, sheetWantsSignIn = false;
  QS.hooks.sheetOpened = (files) => {
    const one = files.length === 1 && files[0].type === 'application/pdf' ? files[0] : null;
    sheetFile = one; savedUrl = null; sheetWantsSignIn = false;
    sheetDocId = QS.state().docId;
    $('sheetDrive').hidden = !one;
    $('sheetDrive').disabled = false;
    $('sheetDrive').textContent = 'Save to Google Drive';
    note('');
  };
  function note(text, link) {
    const n = $('sheetDriveNote');
    n.innerHTML = ''; n.hidden = !text;
    if (!text) return;
    n.append(document.createTextNode(text));
    if (link) {
      const a = el('a', null, link.label);
      a.href = link.url; a.target = '_blank'; a.rel = 'noopener';
      n.append(' ', a);
    }
  }
  async function saveFromSheet() {
    const file = sheetFile;
    if (!file) return;
    const b = $('sheetDrive');
    b.disabled = true; b.textContent = 'Saving to Google Drive…'; note('');
    try {
      const j = await save(file, sheetDocId);
      if (sheetFile !== file) return; // a newer file is on the screen now
      savedUrl = j.url;
      b.disabled = false; b.textContent = 'Open in Google Drive';
      note(`Saved in "${j.folder}"${j.replaced ? ', replacing the earlier copy' : ''}.`, { label: 'Open folder', url: j.folderUrl });
    } catch (e) {
      if (sheetFile !== file) return;
      b.disabled = false;
      if (needsSignIn(e)) {
        sheetWantsSignIn = true;
        b.textContent = 'Sign in and save to Drive';
        note('Not saved yet: Google asks you to sign in again (it does every hour). Share it first if you need to: signing in goes to Google, then back to your home screen, where it saves.');
        return;
      }
      b.textContent = 'Save to Google Drive';
      if (isOutdated(e)) { set({ outdated: true }); note('Not saved: your Gmail script needs one update. Open Settings to see how.'); }
      else note('Not saved to Drive: ' + e.message);
    }
  }
  $('sheetDrive').onclick = async () => {
    if (savedUrl) { window.open(savedUrl, '_blank', 'noopener'); return; }
    if (!isOn()) { $('sheet').hidden = true; openSettings(); toast('Set up Google Drive first', 3500); return; }
    if (sheetWantsSignIn) {
      if (!(await keepPending(sheetFile, sheetDocId))) { note('Open this PDF from your documents and try again.'); return; }
      signIn({ silent: true });
      return;
    }
    saveFromSheet();
  };

  // After a PDF export, and after Complete (the editor has closed by then).
  QS.hooks.afterExport = async (file, { source, docId }) => {
    if (!isOn() || get().auto === false || file.type !== 'application/pdf') return;
    if (source === 'export') { sheetDocId = docId; saveFromSheet(); return; }
    try {
      const j = await save(file, docId);
      toast(`Saved a copy in Google Drive, "${j.folder}"`, 3500);
    } catch (e) {
      if (needsSignIn(e) && await keepPending(file, docId)) {
        toast('Sent. To save a copy in Drive, sign in to Google again', 8000, { label: 'Sign in', fn: () => signIn({ silent: true }) });
        return;
      }
      toast(isOutdated(e) ? 'Sent, but not saved to Drive: your Gmail script needs one update (see Settings)' : 'Sent, but not saved to Drive: ' + e.message, 6000);
    }
  };

  // ---------- Settings ----------
  let editingFolder = false, busyNow = '', lastError = '', wantScript = false;
  function openSettings() { editingFolder = false; lastError = ''; wantScript = false; textChecked = false; brandAsked = false; pubAsked = false; QS.show('settings'); render(); }
  $('settingsBtn').onclick = openSettings;
  $('settingsBack').onclick = () => QS.show('home');

  const card = (title, ...kids) => {
    const c = el('div', 'set-card');
    c.append(el('h2', 'set-title', title), ...kids.filter(Boolean));
    return c;
  };
  const p = (text, cls = 'set-text') => el('p', cls, text);
  const link = (label, url, cls = 'set-link') => { const a = el('a', cls, label); a.href = url; a.target = '_blank'; a.rel = 'noopener'; return a; };
  function folderField() {
    const input = el('input'); input.id = 'driveFolder'; input.value = folderOf(); input.maxLength = 100; input.autocomplete = 'off';
    const fld = el('label', 'fld'); fld.append(document.createTextNode('Folder in My Drive'), input);
    return { fld, value: () => cleanFolder(input.value) };
  }

  async function tryScript(folder) {
    busyNow = 'Connecting to Google Drive…'; lastError = ''; render();
    try {
      await connectScript(folder);
      busyNow = ''; editingFolder = false; wantScript = false; render();
      toast('Google Drive connected', 2500);
    } catch (e) {
      busyNow = '';
      if (isOutdated(e)) set({ outdated: true, method: 'script' });
      else lastError = 'Could not connect: ' + e.message;
      render();
    }
  }
  async function useGoogleFolder(name) {
    set({ folder: name, folderId: '' });
    if (!token()) { signIn({ then: 'settings' }); return; }
    busyNow = 'Opening the folder in Google Drive…'; render();
    try { await googleFolder(); busyNow = ''; editingFolder = false; render(); toast('Saving to "' + get().folder + '"', 2500); }
    catch (e) { busyNow = ''; if (needsSignIn(e)) { signIn({ then: 'settings' }); return; } lastError = 'Could not use that folder: ' + e.message; render(); }
  }

  function driveCard() {
    const d = get();
    if (busyNow) return card('Google Drive', p(busyNow, 'set-text muted'));
    if (d.on && !editingFolder && isOn()) return connectedCard(d);
    if (googleReady() && !wantScript && methodOf() !== 'script') {
      const f = folderField();
      return card('Google Drive',
        p('Save your signed PDFs to a folder in your Google Drive. Quick Sign can only see the files it saves there, nothing else in your Drive.'),
        f.fld,
        lastError ? p(lastError, 'set-text err') : null,
        btn(d.on ? 'Use this folder' : 'Sign in with Google', () => {
          if (d.on && viaGoogle()) { useGoogleFolder(f.value()); return; }
          set({ folder: f.value(), folderId: '' }); signIn({ first: true, then: 'settings' });
        }, 'primary wide'),
        d.on ? btn('Cancel', () => { editingFolder = false; render(); }, 'ghost wide') : null,
        !d.on && QS.getInbox() ? btn('Save through my Gmail script instead', () => { wantScript = true; render(); }, 'ghost small wide') : null);
    }
    // through the Gmail script
    if (!QS.getInbox()) {
      return card('Google Drive',
        p('Saving to Drive uses your Gmail Inbox connection (the Quick Sign script in your Google account), so connect the Inbox first.'),
        btn('Connect the Gmail Inbox', () => QS.openConnect(), 'primary wide'),
        wantScript ? btn('Back', () => { wantScript = false; render(); }, 'ghost wide') : null);
    }
    if (d.outdated && !d.on) return updateCard();
    const f = folderField();
    return card('Google Drive',
      p('Save your signed PDFs to a folder in your Google Drive. It uses your Gmail connection, so there is nothing new to sign in to.'),
      f.fld,
      lastError ? p(lastError, 'set-text err') : null,
      btn(d.on ? 'Use this folder' : 'Connect Google Drive', () => tryScript(f.value()), 'primary wide'),
      d.on ? btn('Cancel', () => { editingFolder = false; render(); }, 'ghost wide') : null,
      wantScript ? btn('Back', () => { wantScript = false; render(); }, 'ghost wide') : null);
  }
  function connectedCard(d) {
    const who = d.email ? `${d.email}'s Drive` : 'your Drive';
    const status = el('p', 'set-text');
    status.append(document.createTextNode('Saving to '), el('b', null, d.folder || DEFAULT_FOLDER), document.createTextNode(` in ${who}.`));
    const sw = el('label', 'set-switch');
    const box = el('input'); box.type = 'checkbox'; box.id = 'driveAuto'; box.checked = d.auto !== false;
    box.onchange = () => { set({ auto: box.checked }); toast(box.checked ? 'Saving to Drive automatically' : 'Saving to Drive only when you tap it', 2500); };
    const words = el('span');
    words.append(el('b', null, 'Save automatically'), el('small', null, 'Every PDF you export or complete. Saving the same document again replaces its earlier copy.'));
    sw.append(words, box);
    return card('Google Drive',
      status,
      d.folderUrl ? link('Open the folder in Google Drive', d.folderUrl, 'set-link primary-link') : null,
      sw,
      p(methodOf() === 'google'
        ? 'PDFs only. Your PDFs also stay on this phone. Google keeps you signed in for an hour at a time; after that, a save asks for one tap.'
        : 'PDFs only. Your PDFs also stay on this phone.', 'set-text muted'),
      d.outdated && methodOf() === 'script' ? updateNote() : null,
      rulesBox(d),
      btn('Change folder', () => { editingFolder = true; render(); }, 'wide'),
      btn('Stop saving to Drive', () => {
        if (!confirm('Stop saving to Google Drive on this phone? What is already in Drive stays there.')) return;
        const t = token();
        // The Inbox may use the same Google key (gmail.js): then the key stays.
        if (!inboxViaGoogle()) {
          if (t && methodOf() === 'google') fetch('https://oauth2.googleapis.com/revoke?token=' + encodeURIComponent(t), { method: 'POST' }).catch(() => {});
          forget(TOKEN_KEY);
        }
        set({ on: false, method: '', folderId: '' }); render(); toast('Stopped saving to Drive');
      }, 'ghost wide danger-btn'));
  }

  function rulesBox(d) {
    const wrap = el('div', 'set-rules');
    wrap.append(el('b', null, 'Folders by property'),
      p(`A PDF whose name or email subject has these words goes in that folder inside "${d.folder || DEFAULT_FOLDER}". Others go in "${d.folder || DEFAULT_FOLDER}" itself.`, 'set-text muted'));
    rulesOf().forEach((r, i) => {
      const row = el('div', 'set-rule');
      row.append(el('span', null, `"${r.match}" → ${r.folder}`), btn('✕', () => {
        set({ rules: rulesOf().filter((_, k) => k !== i) }); render();
      }, 'small ghost'));
      row.lastChild.setAttribute('aria-label', `Remove the rule for ${r.match}`);
      wrap.append(row);
    });
    const m = el('input'); m.placeholder = 'Words, e.g. 169 Thomas'; m.id = 'ruleMatch'; m.maxLength = 60; m.autocomplete = 'off';
    const f = el('input'); f.placeholder = 'Folder, e.g. Sotrel Thomas LLC'; f.id = 'ruleFolder'; f.maxLength = 100; f.autocomplete = 'off';
    wrap.append(m, f, btn('Add rule', () => {
      const match = m.value.trim(), folder = cleanFolder(f.value);
      if (!match || !f.value.trim()) { toast('Type the words and the folder'); return; }
      set({ rules: [...rulesOf().filter((x) => x.match.toLowerCase() !== match.toLowerCase()), { match, folder }] });
      render(); toast(`PDFs with "${match}" go in ${folder}`);
    }, 'wide'));
    return wrap;
  }

  // The script in their Google account is from before Drive saving.
  function updateSteps(what = 'drive') {
    const ol = el('ol', 'set-steps');
    [
      'Tap "Copy the updated script" below.',
      'Open your Quick Sign script at script.google.com (easier on a computer). Select all of the code, paste the new script over it, and tap Save.',
      // A new version alone never asks for a new permission (2026-12-27: texts and Drive
      // failed for that reason); running a function in the editor does.
      'Tap Run at the top (authorizeQuickSign is already picked). Google asks for permissions: Review permissions → your account → Advanced → Go to Quick Sign (unsafe) → Allow.',
      'Deploy → Manage deployments → the pencil (Edit) → Version: New version → Deploy.',
      'Come back here and tap Check again.'
    ].forEach((t) => ol.append(el('li', null, t)));
    return ol;
  }
  function updateCard() {
    return card('Google Drive',
      p('One update is needed in your Gmail script (it runs in your Google account, so only you can change it). The Web app address stays the same, so the Inbox keeps working.'),
      updateSteps(),
      btn('Copy the updated script', copyScript, 'primary wide'),
      link('Open script.google.com', APPS_SCRIPT_HOME),
      lastError ? p(lastError, 'set-text err') : null,
      btn('Check again', () => tryScript(folderOf()), 'wide'),
      googleReady() ? btn('Sign in with Google instead', () => { set({ outdated: false, method: '' }); wantScript = false; render(); }, 'ghost small wide') : null);
  }
  function updateNote() {
    const wrap = el('div', 'set-warn');
    wrap.append(p('The last save said your Gmail script needs one update:', 'set-text'), updateSteps(), btn('Copy the updated script', copyScript, 'wide'));
    return wrap;
  }
  async function copyScript() {
    try {
      const res = await fetch(SCRIPT_URL, { cache: 'no-store' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const text = await res.text();
      await navigator.clipboard.writeText(text);
      toast('Copied. Paste it over the old code in your script', 4000);
    } catch (e) {
      window.open(SCRIPT_URL, '_blank', 'noopener');
      toast('Could not copy here: the script opened in a new tab to copy from', 5000);
    }
  }

  // The Inbox (2026-12-26): Sign in with Google (anyone he shares Quick Sign with: their own
  // Gmail, on their own phone), or a Gmail Apps Script (his own setup, unchanged).
  const connectionCode = (cfg) => {
    const url = String(cfg && cfg.url || '').trim(), key = String(cfg && cfg.token || '').trim();
    return /^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(url) && /^[A-Za-z0-9]{20,128}$/.test(key) ? url + '#' + key : '';
  };
  function inboxCard() {
    const cfg = QS.getInbox();
    if (cfg && cfg.method === 'google') {
      return card('Gmail Inbox',
        p(`Connected: ${cfg.email || 'your Gmail'}. PDFs emailed to you with "QuickSign" in the subject show in Waiting for you, and Complete replies from your Gmail.`),
        btn('Disconnect the Inbox', () => {
          if (!confirm('Disconnect the Inbox on this phone? Your email is not touched.')) return;
          forget('qs.inbox');
          // Drive may still use the same Google key; if not, Google is told to forget it.
          if (!(viaGoogle() && get().on)) {
            const t = token();
            if (t) fetch('https://oauth2.googleapis.com/revoke?token=' + encodeURIComponent(t), { method: 'POST' }).catch(() => {});
            forget(TOKEN_KEY);
          }
          render(); toast('Inbox disconnected');
        }, 'ghost wide'));
    }
    if (cfg) {
      const c = card('Gmail Inbox',
        p('Connected through your Gmail script. PDFs emailed to you with "QuickSign" in the subject show in Waiting for you.'));
      // Sending a PDF on to other signers (2026-12-26) needs the script from that day.
      if (QS.readJSON('qs.inboxOld')) {
        c.append(p('One update is needed in your Gmail script to send PDFs to other signers. The Web app address stays the same, so the Inbox keeps working.', 'set-text err'),
          updateSteps('inbox'),
          btn('Copy the updated script', copyScript, 'primary wide'),
          link('Open script.google.com', APPS_SCRIPT_HOME),
          btn('Check again', async () => {
            try {
              const q = new URLSearchParams({ action: 'ping', token: cfg.token });
              const j = await (await fetch(cfg.url + '?' + q.toString())).json();
              if (j.ok && j.v >= 3) { forget('qs.inboxOld'); render(); toast('Updated. Sending to other signers works now.'); }
              else toast(j.ok ? 'Still the old script. Make sure you deployed a New version.' : 'Could not reach the script: ' + (j.error || 'error'), 6000);
            } catch (e) { toast('Could not reach the script: ' + e.message, 6000); }
          }, 'wide'));
      }
      c.append(btn('Inbox connection settings', () => QS.openConnect(), 'wide'));
      // BlueKeys sends leases through this script (2026-12-28): one code to paste there instead
      // of typing the address and key. Format: <Web app URL ending /exec>#<private key>.
      const code = connectionCode(cfg);
      if (code) {
        const b = btn('Copy connection code for BlueKeys', () => {
          if (!confirm('This code lets BlueKeys send documents for signature from your Gmail and check on them. Paste it only into BlueKeys. Copy it?')) return;
          copy(code, 'Copied. Paste it into BlueKeys');
        }, 'wide');
        b.id = 'copyBlueKeysCode';
        c.append(b, p('Anyone with the code can send documents through your Gmail script. If it ever leaks, run newKey in the script, then connect Quick Sign and BlueKeys again.', 'set-text muted'));
      }
      return c;
    }
    const c = card('Gmail Inbox',
      p('Sign PDFs that are emailed to you and send them back signed, from your own Gmail.'));
    if (googleReady()) {
      c.append(btn('Sign in with Google', () => signIn({ first: true, then: 'inbox' }), 'primary wide'),
        p('Quick Sign reads only emails with "QuickSign" in the subject, and replies on the same thread when you tap Complete. It all happens on this phone: nothing goes through anyone else.'));
    }
    c.append(btn('Use a Gmail script instead (advanced)', () => QS.openConnect(), 'ghost wide'));
    return c;
  }

  // For their AI assistant (2026-12-26, his ask: "an option so they can hook it up to their own
  // personal AI agents the same way mine sends PDFs in and gets signed copies back"). The
  // assistant needs nothing but email: it sends the PDF to their Gmail with "QuickSign" in
  // the subject and reads the signed reply on the same thread. This card gives the words to
  // paste into it, with their own address.
  const GUIDE_URL = 'https://github.com/michaelhomere-spec/Quiksign/blob/main/docs/GUIDED_SIGNING.md';
  function assistantText(email, multi) {
    return 'When you need me to sign a PDF, send it to my Quick Sign inbox:\n' +
      `- Email it to ${email || 'my Gmail address'} with "QuickSign" in the subject, for example "QuickSign: Lease for 12 Main St". Attach the PDF.\n` +
      '- Mark where I sign with PDF form fields whose names start with sig_ (my signature), init_ (my initials) or date_ (today\'s date), e.g. sig_tenant_1. Quick Sign takes me to each one in order.\n' +
      (multi ? '- If other people sign after me, start their fields with their first name (remi_sig_1, remi_date_1) and add a line "Signers: Remi Gill <remi@example.com>" to the email, in signing order. Quick Sign sends the same PDF to each of them in turn, and the finished copy comes back on the same thread.\n'
        : '- Fields for anyone else must not start with sig_, init_ or date_ (e.g. witness_line_1).\n') +
      '- When I finish, the signed PDF comes back as a reply on the same email thread.\n' +
      `Full details: ${GUIDE_URL}`;
  }
  function assistantCard() {
    const cfg = QS.getInbox();
    if (!cfg) return null;
    const text = assistantText(cfg.email || '', cfg.method !== 'google');
    const pre = el('pre', 'assist-text', text);
    const row = el('div', 'assist-acts');
    row.append(btn('Copy', () => copy(text, 'Copied. Paste it into your AI assistant'), 'primary'));
    if (navigator.share) row.append(btn('Share', async () => { try { await navigator.share({ title: 'Quick Sign for my AI assistant', text }); } catch (e) { /* cancelled */ } }));
    return card('Your AI assistant',
      p('Your assistant can send you PDFs to sign and get the signed copies back, by email. Paste this into it once:'),
      pre, row);
  }

  // ---------- Share Quick Sign (2026-12-08) ----------
  // His ask: "a share the latest APK button somewhere, and I guess for Apple it would share
  // something else". One message carries both, because the sender does not know which phone
  // the other person has: Android gets the latest APK (the release link always names the
  // newest build), iPhone and computers get the website, added to the Home Screen.
  const APK_URL = 'https://github.com/michaelhomere-spec/Quiksign/releases/latest/download/quicksign.apk';
  const SITE_URL = 'https://michaelhomere-spec.github.io/Quiksign/';
  const SHARE_TEXT = 'Quick Sign: sign, fill and scan PDFs on your phone.\n\n' +
    'Android: install the app from ' + APK_URL + ' (your phone asks you to allow the install).\n\n' +
    'iPhone: open ' + SITE_URL + ' in Safari, tap Share, then Add to Home Screen.\n\n' +
    'Then in Quick Sign: Settings (the gear) → Gmail Inbox → Sign in with Google.';
  async function shareApp() {
    if (navigator.share) {
      try { await navigator.share({ title: 'Quick Sign', text: SHARE_TEXT }); return; }
      catch (e) { if (e && e.name === 'AbortError') return; }
    }
    copy(SHARE_TEXT, 'Copied. Paste it in a text or an email');
  }
  async function copy(text, done) {
    try { await navigator.clipboard.writeText(text); toast(done, 3000); }
    catch (e) { toast('Could not copy here. Press and hold the link to copy it', 4000); }
  }
  function shareCard() {
    const row = (title, sub, url) => {
      const r = el('div', 'share-row');
      const t = el('div', 'share-text');
      t.append(el('b', null, title), el('small', null, sub));
      r.append(t, btn('Copy link', () => copy(url, title + ' link copied'), 'small share-copy'));
      return r;
    };
    return card('Share Quick Sign',
      p('Send the app to someone. One message has both links, since you may not know which phone they have.'),
      btn('Share Quick Sign', shareApp, 'primary wide'),
      row('Android', 'The app, always the newest version', APK_URL),
      row('iPhone or computer', 'The website: in Safari, Share → Add to Home Screen', SITE_URL));
  }

  // Text signing links through BlueKeys (2026-12-26, "All of them", item 5): the code BlueKeys
  // shows once (Settings → Notifications → "Quick Sign: text the signing link") is pasted
  // here and kept by his Gmail script, never on this phone. Then a signer given a mobile
  // number is also texted their link from his BlueKeys number. Script Inbox only.
  let textChecked = false, textOld = false, sealOld = false, authNeed = null, scriptV = 0, updInfo = null;
  function textCard() {
    const cfg = QS.getInbox();
    if (!cfg || cfg.method === 'google') return null;
    if (!textChecked) {
      textChecked = true;
      QS.api('ping').then((j) => {
        const on = !!j.text;
        textOld = !(j.v >= 6);
        sealOld = !(j.v >= 7);
        authNeed = j.auth && j.auth.need ? { url: String(j.auth.url || '') } : null;
        scriptV = Number(j.v) || 0; updInfo = j.upd || null;
        QS.writeJSON('qs.textOn', on); render();
      }).catch(() => {});
    }
    const on = !!QS.readJSON('qs.textOn');
    const c = card('Text signing links',
      p(on ? 'On. A signer you give a mobile number also gets their signing link by text, from your BlueKeys number. The email still goes too.'
        : 'Send each signer their link by text as well as by email, from your BlueKeys number. Get the code in BlueKeys: Settings → Notifications → "Quick Sign: text the signing link", then paste it here.'),
      p('About 2 cents a text, on your BlueKeys (Twilio) bill. A signer who replied STOP to your BlueKeys number is not texted.', 'set-text muted'));
    c.dataset.textCard = on ? 'on' : 'off';
    if (textOld) {
      c.append(p('Your Gmail script needs one update first. The Web app address stays the same.', 'set-text err'), updateSteps('inbox'),
        btn('Copy the updated script', copyScript, 'primary wide'), link('Open script.google.com', APPS_SCRIPT_HOME));
      return c;
    }
    const input = el('input'); input.id = 'textCode'; input.autocomplete = 'off'; input.spellcheck = false;
    input.placeholder = 'Paste the code from BlueKeys';
    const fld = el('label', 'fld'); fld.append(document.createTextNode(on ? 'New code from BlueKeys' : 'Code from BlueKeys'), input);
    c.append(fld, btn(on ? 'Use the new code' : 'Turn on text links', async () => {
      const code = input.value.trim();
      if (!/^https:\/\/[a-z0-9-]+\.supabase\.co\/functions\/v1\/quicksign-text#[A-Za-z0-9_-]{40,64}$/.test(code)) {
        toast('That is not the code from BlueKeys. In BlueKeys: Settings → Notifications → Quick Sign: text the signing link → Make a code, then Copy.', 8000);
        return;
      }
      try {
        await QS.apiPost({ action: 'textlink', code });
        QS.writeJSON('qs.textOn', true); input.value = '';
        render(); toast('Text links are on', 3000);
      } catch (e) {
        if (/unknown action/i.test(String(e.message))) { textOld = true; render(); return; }
        toast('Could not save it: ' + e.message, 6000);
      }
    }, 'primary wide'));
    if (on) c.append(btn('Turn off text links', async () => {
      try { await QS.apiPost({ action: 'textlink', off: true }); QS.writeJSON('qs.textOn', false); render(); toast('Text links are off'); }
      catch (e) { toast('Could not turn it off: ' + e.message, 6000); }
    }, 'ghost wide'));
    return c;
  }

  // Google's OK (2026-12-27): his first real test found texts and Drive refused, "You do not
  // have permission to call UrlFetchApp.fetch". Deploying a new version does not ask for a
  // permission the old code did not use; his script (v11) says when one is missing and hands
  // over Google's own page to give it. Shown first, because nothing else works until then.
  function permCard() {
    if (!authNeed) return null;
    const c = card('Google needs your OK (one time)',
      p('Your Gmail script cannot text signing links or save to Google Drive yet: Google has not given it those permissions. Deploying a new version does not ask by itself.'));
    c.dataset.permCard = 'need';
    if (authNeed.url) c.append(btn('Allow', () => window.open(authNeed.url, '_blank', 'noopener'), 'primary wide'),
      p('Google opens its own page: pick your account, then Advanced → Go to Quick Sign (unsafe) → Allow. "Unsafe" only means Google has not reviewed a script you wrote for yourself.', 'set-text muted'));
    const ol = el('ol', 'set-steps');
    ['Or on a computer: open your script at script.google.com.', 'Tap Run at the top (authorizeQuickSign is already picked).', 'Review permissions → your account → Advanced → Go to Quick Sign (unsafe) → Allow.']
      .forEach((t) => ol.append(el('li', null, t)));
    c.append(ol, link('Open script.google.com', APPS_SCRIPT_HOME), btn('Check again', async () => {
      try {
        const j = await QS.api('ping');
        authNeed = j.auth && j.auth.need ? { url: String(j.auth.url || '') } : null;
        render(); toast(authNeed ? 'Google still needs your OK.' : 'Done: texts and Drive can work now.', 5000);
      } catch (e) { toast('Could not reach your Gmail script: ' + e.message, 6000); }
    }, 'wide'));
    return c;
  }

  // Automatic updates (2026-12-28, his words: "why do I have to keep on posting a new script in
  // Google?"). From script v12 on, his script updates itself from Quick Sign's GitHub. Getting
  // there takes one last paste (with the manifest that carries the update permissions) and the
  // Apps Script API switched on. After that this card only says how it stands.
  const MANIFEST_URL = new URL('apps-script/appsscript.json', location.href).href;
  const API_SETTINGS = 'https://script.google.com/home/usersettings';
  async function copyText(url, what) {
    try {
      const res = await fetch(url, { cache: 'no-store' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      await navigator.clipboard.writeText(await res.text());
      toast(`Copied the ${what}. Paste it over the old one in your script`, 4500);
    } catch (e) {
      window.open(url, '_blank', 'noopener');
      toast(`Could not copy here: the ${what} opened in a new tab to copy from`, 5000);
    }
  }
  const ago = (ms) => { const m = Math.round((Date.now() - ms) / 60000); return m < 2 ? 'just now' : m < 90 ? `${m} minutes ago` : m < 2880 ? `${Math.round(m / 60)} hours ago` : `${Math.round(m / 1440)} days ago`; };
  let updBusy = false;
  function updatesCard() {
    const cfg = QS.getInbox();
    if (!cfg || cfg.method === 'google' || !scriptV) return null;
    if (scriptV < 12 || !updInfo) {
      const c = card('Automatic updates',
        p('Your Gmail script can update itself, so you never paste it again. Getting there takes this one last paste (about 5 minutes, easiest on a computer).'));
      c.dataset.updCard = 'setup';
      const ol = el('ol', 'set-steps');
      [
        ['Turn on the Apps Script API: open the page below and switch "Google Apps Script API" on.', link('Open script.google.com/home/usersettings', API_SETTINGS)],
        ['Open your Quick Sign script → ⚙ Project Settings (left side) → tick "Show appsscript.json manifest file in editor".', link('Open script.google.com', APPS_SCRIPT_HOME)],
        ['Back in the editor (<> on the left), open appsscript.json, select all and paste the manifest. Save.', btn('Copy the manifest', () => copyText(MANIFEST_URL, 'manifest'), 'wide')],
        ['Open Code.gs, select all and paste the script. Save.', btn('Copy the script', () => copyText(SCRIPT_URL, 'script'), 'wide')],
        ['Tap Run at the top (authorizeQuickSign is already picked) → Review permissions → your account → Advanced → Go to Quick Sign (unsafe) → Allow. The log at the bottom says "Automatic updates are ready".', null],
        ['Deploy → Manage deployments → the pencil (Edit) → Version: New version → Deploy.', null],
        ['Come back here and tap Check again.', null]
      ].forEach(([t, extra]) => { const li = el('li', null, t); if (extra) li.append(el('br'), extra); ol.append(li); });
      c.append(ol, p('After this, updates go in by themselves within a few hours of being published (or when you open Settings). The only thing Quick Sign can never do for you is Google\'s own permission screen, when an update needs something new: then you get an email with an Allow button.', 'set-text muted'),
        btn('Check again', () => { textChecked = false; render(); }, 'wide'));
      return c;
    }
    const last = updInfo.last || {};
    const c = card('Automatic updates');
    c.dataset.updCard = updInfo.on ? 'on' : 'off';
    let state = updInfo.on ? `On. Your script is on version ${scriptV}.` : `Off. Your script stays on version ${scriptV} until you update it.`;
    if (last.at) state += last.updated ? ` Updated itself to version ${last.latest} ${ago(last.at)}.` : last.upToDate ? ` Up to date, checked ${ago(last.at)}.` : last.waiting ? '' : ` Last check ${ago(last.at)}.`;
    c.append(p(state));
    if (updInfo.pending || last.waiting) c.append(p(`Version ${(updInfo.pending || last).v || last.latest} is ready but needs Google's permission for something new. Use Allow above (or the email it sent you). Until then everything works as before.`, 'set-text err'));
    if (last.at && last.ok === false) {
      c.append(p('The last update did not go in: ' + (last.words || 'unknown problem'), 'set-text err'));
      if (last.need === 'api') c.append(link('Open script.google.com/home/usersettings', API_SETTINGS));
      if (last.need === 'enable' && last.url) c.append(link('Open the page to press Enable', last.url));
      if (last.need === 'manifest') c.append(btn('Copy the manifest', () => copyText(MANIFEST_URL, 'manifest'), 'wide'));
    }
    c.append(btn(updBusy ? 'Checking…' : 'Check for updates now', async () => {
      if (updBusy) return;
      updBusy = true; render();
      try {
        const j = await QS.apiPost({ action: 'update', url: cfg.url, force: true });
        updInfo = j.upd || updInfo;
        const l = (updInfo && updInfo.last) || {};
        toast(l.updated ? `Updated to version ${l.latest}.` : l.upToDate ? 'Already up to date.' : l.waiting ? 'An update needs your OK in Google first.' : 'Could not update: ' + (l.words || 'see Settings'), 6000);
        if (l.updated) textChecked = false;
      } catch (e) { toast('Could not reach your Gmail script: ' + e.message, 6000); }
      updBusy = false; render();
    }, 'wide'));
    c.append(btn(updInfo.on ? 'Turn off automatic updates' : 'Turn on automatic updates', async () => {
      try { const j = await QS.apiPost({ action: 'autoupdate', off: updInfo.on }); updInfo = j.upd || updInfo; render(); }
      catch (e) { toast('Could not change it: ' + e.message, 6000); }
    }, 'ghost wide'));
    c.append(p('Updates come only from Quick Sign\'s own code on GitHub, and Google keeps every earlier version (Deploy → Manage deployments can switch back).', 'set-text muted'));
    return c;
  }

  // A test document from his own Gmail (2026-12-28, his words: "can you send me another
  // test"): the app makes a small test PDF and the script emails it to him, with a button,
  // set up so he signs first and then gets it as the other signer, by email and (with a
  // number) by text: everything a signer sees, with nobody else involved.
  async function testPdfBytes() {
    const { PDFDocument, StandardFonts, rgb } = PDFLib;
    const doc = await PDFDocument.create();
    const page = doc.addPage([612, 792]);
    const font = await doc.embedFont(StandardFonts.Helvetica), bold = await doc.embedFont(StandardFonts.HelveticaBold);
    const ink = rgb(0.06, 0.09, 0.16), grey = rgb(0.39, 0.45, 0.55);
    page.drawRectangle({ x: 0, y: 704, width: 612, height: 88, color: rgb(0.114, 0.306, 0.847) });
    page.drawText('Quick Sign test document', { x: 54, y: 740, size: 24, font: bold, color: rgb(1, 1, 1) });
    page.drawText('Nothing here is real. Sign it to see exactly what a signer sees.', { x: 54, y: 660, size: 12, font, color: ink });
    page.drawText(`Made ${new Date().toLocaleString()}`, { x: 54, y: 642, size: 10, font, color: grey });
    const form = doc.getForm();
    const field = (name, x, y, w, h) => { const f = form.createTextField(name); f.addToPage(page, { x, y, width: w, height: h, borderWidth: 0.6, borderColor: rgb(0.7, 0.75, 0.82) }); };
    page.drawText('You', { x: 54, y: 590, size: 13, font: bold, color: ink });
    page.drawText('Signature', { x: 54, y: 566, size: 9, font, color: grey }); field('sig_1', 54, 520, 240, 40);
    page.drawText('Date', { x: 320, y: 566, size: 9, font, color: grey }); field('date_1', 320, 528, 150, 28);
    page.drawText('Test Signer (also you, from the link in your email)', { x: 54, y: 470, size: 13, font: bold, color: ink });
    page.drawText('Signature', { x: 54, y: 446, size: 9, font, color: grey }); field('test_sig_1', 54, 400, 240, 40);
    page.drawText('Date', { x: 320, y: 446, size: 9, font, color: grey }); field('test_date_1', 320, 408, 150, 28);
    return doc.save();
  }
  let testBusy = false;
  function testCard() {
    const cfg = QS.getInbox();
    if (!cfg || cfg.method === 'google' || !scriptV) return null;
    const c = card('Send yourself a test',
      p('Emails you a test document from your own Gmail, with a button. Sign your part, tap Complete, and it comes back to you as the other signer: by email, and by text if you add your mobile number. Nobody else gets anything.'));
    c.dataset.testCard = scriptV >= 12 ? 'on' : 'old';
    if (scriptV < 12) { c.append(p('This needs the newest Gmail script: see Automatic updates above.', 'set-text muted')); return c; }
    const tel = el('input'); tel.type = 'tel'; tel.id = 'testPhone'; tel.placeholder = 'Your mobile, to test the text too (optional)'; tel.autocomplete = 'tel';
    const fld = el('label', 'fld'); fld.append(document.createTextNode('Mobile number (optional)'), tel);
    c.append(fld, btn(testBusy ? 'Sending…' : 'Email me a test document', async () => {
      if (testBusy) return;
      let digits = tel.value.replace(/\D/g, '');
      if (digits.length === 11 && digits[0] === '1') digits = digits.slice(1);
      if (tel.value.trim() && !/^[2-9]\d{2}[2-9]\d{6}$/.test(digits)) { toast('That is not a US mobile number', 5000); return; }
      testBusy = true; render();
      try {
        const bytes = await testPdfBytes();
        let bin = ''; const u = new Uint8Array(bytes); for (let i = 0; i < u.length; i += 0x8000) bin += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
        const name = `Quick Sign test ${new Date().toISOString().slice(0, 16).replace('T', ' ').replace(':', '.')}.pdf`;
        const j = await QS.apiPost({ action: 'selftest', pdf: btoa(bin), name, phone: digits, signer: 'Test Signer' });
        toast(`Sent to ${j.to}. Open it from Waiting for you, or tap the button in the email.`, 8000);
      } catch (e) { toast('Could not send the test: ' + e.message, 7000); }
      testBusy = false; render();
    }, 'primary wide'));
    return c;
  }

  // Quietly, when the app opens (at most every 6 hours): asks his script to update itself.
  // This is also how the script learns the web app address it must point at.
  setTimeout(async () => {
    try {
      const cfg = QS.getInbox();
      if (!cfg || cfg.method === 'google' || !cfg.url) return;
      if (Date.now() - Number(QS.readJSON('qs.updCheck') || 0) < 6 * 3600e3) return;
      QS.writeJSON('qs.updCheck', Date.now());
      const j = await QS.api('ping');
      if (Number(j.v) >= 12 && j.upd && j.upd.on) await QS.apiPost({ action: 'update', url: cfg.url });
    } catch (e) { /* the next opening tries again */ }
  }, 8000);

  // The tamper seal (2026-12-26, his pick: option A, free). His Gmail script makes its own key
  // and certificate the first time this card asks (or the first time a document is finished),
  // and seals each finished PDF with it. Adobe flags any change after sealing; it shows the
  // signer as "not verified" unless the reader trusts this certificate, which is why the card
  // offers the certificate to download and says how. Script Inbox only.
  let sealInfo = null, sealBusy = false;
  function sealCard() {
    const cfg = QS.getInbox();
    if (!cfg || cfg.method === 'google') return null;
    const c = card('Tamper seal',
      p('When everyone has signed, your Gmail script seals the finished PDF with a digital signature over the whole file. If anyone changes it afterwards, Adobe Reader says it was altered. Free: the key is made by your script and never leaves your Google account.'));
    c.dataset.sealCard = sealOld ? 'old' : sealInfo ? 'on' : 'unknown';
    if (sealOld) {
      c.append(p('Your Gmail script needs one update first: Settings → Text signing links shows the steps, or use Copy the updated script below.', 'set-text err'),
        btn('Copy the updated script', copyScript, 'primary wide'));
      return c;
    }
    if (sealInfo) {
      c.append(p('Certificate: ' + sealInfo.subject, 'set-text'), p('Fingerprint (SHA-256): ' + sealInfo.fingerprint, 'set-text muted'),
        p('Adobe shows the seal as "signer not verified" until a reader trusts this certificate. To trust it in Adobe Reader: Menu → Preferences → Signatures → Identities & Trusted Certificates → More → Trusted Certificates → Import, pick this file, then tick "Use this certificate as a trusted root" and "Certified documents".', 'set-text muted'),
        btn('Save the certificate', () => {
          const bin = atob(sealInfo.cert); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
          QS.openSheet([new File([u], 'Quick Sign seal.cer', { type: 'application/pkix-cert' })], 'Your seal certificate. Give it to anyone who should see your seal as trusted.');
        }, 'wide'));
      return c;
    }
    c.append(btn(sealBusy ? 'Making the seal…' : 'Show the seal certificate', async () => {
      if (sealBusy) return;
      sealBusy = true; render();
      try {
        const j = await QS.api('sealcert');
        sealInfo = { cert: String(j.cert || ''), fingerprint: String(j.fingerprint || ''), subject: String(j.subject || '') };
      } catch (e) {
        if (/unknown action/i.test(String(e.message))) sealOld = true;
        else toast('Could not reach your Gmail script: ' + e.message, 6000);
      }
      sealBusy = false; render();
    }, 'wide'), p('The first time, your script takes a little while to make its key (up to a minute).', 'set-text muted'));
    return c;
  }

  // Public signing links made on this phone (v16): copy one again, see how many copies were
  // made, turn one off. The script keeps the link itself; this list is only this phone's.
  let pubStatus = null, pubAsked = false;
  function publicCard() {
    const cfg = QS.getInbox();
    const links = QS.readJSON('qs.publicLinks') || [];
    if (!cfg || cfg.method === 'google' || !links.length) return null;
    const c = card('Public links', p('Links anyone can open to get their own copy to sign. Each copy comes to you signed, like any request.'));
    c.dataset.publicCard = '1';
    if (!pubAsked) {
      pubAsked = true;
      QS.apiPost({ action: 'pstatus', pids: links.map((x) => x.pid) }).then((j) => { pubStatus = {}; (j.links || []).forEach((x) => { pubStatus[x.pid] = x; }); render(); }).catch(() => { pubStatus = {}; render(); });
    }
    links.forEach((x) => {
      const st = pubStatus && pubStatus[x.pid];
      const row = el('div', 'pub-row');
      row.append(el('p', 'set-text', x.title), p(st ? (st.gone ? 'No longer on your script.' : `${st.on ? 'On' : 'Off'} · ${st.total} cop${st.total === 1 ? 'y' : 'ies'} so far · up to ${st.perDay} a day`) : 'Checking…', 'set-text muted'));
      const acts = el('div', 'assist-acts');
      acts.append(btn('Copy', () => copy(x.link, 'Copied'), ''));
      if (st && st.on) acts.append(btn('Turn off', async () => {
        if (!confirm('Turn off this link? Nobody new can use it. Copies already sent still work.')) return;
        try { await QS.apiPost({ action: 'unpublish', pid: x.pid }); pubAsked = false; pubStatus = null; render(); toast('Turned off'); } catch (e) { toast('Could not turn it off: ' + e.message, 6000); }
      }, 'ghost'));
      row.append(acts); c.append(row);
    });
    return c;
  }
  // The logo and reply-to on the emails your script sends (v16). Kept on the script, so they
  // apply to every request, from Quick Sign or BlueKeys, unless a request names its own.
  let brandInfo = null, brandAsked = false;
  function brandCard() {
    const cfg = QS.getInbox();
    if (!cfg || cfg.method === 'google') return null;
    if (!brandAsked) {
      brandAsked = true;
      QS.api('ping').then((j) => { brandInfo = j.brand || { logo: '', replyTo: '', old: true }; render(); }).catch(() => { brandInfo = { logo: '', replyTo: '', old: true }; render(); });
    }
    const c = card('Logo and reply-to on your emails',
      p('Your logo goes at the top of every signing email in place of the Quick Sign bar, and replies go to the address you choose. Leave a box empty for the usual.'));
    c.dataset.brandCard = '1';
    if (brandInfo && brandInfo.old) { c.append(p('Your Gmail script needs the latest version for this: Settings → Gmail Inbox shows how.', 'set-text err')); return c; }
    const mk = (id, ph, v) => { const i = el('input', 'set-input'); i.id = id; i.placeholder = ph; i.value = v || ''; i.autocomplete = 'off'; i.setAttribute('aria-label', ph); return i; };
    const logo = mk('brandLogo', 'Logo picture address (https://…)', brandInfo && brandInfo.logo);
    const rt = mk('brandReplyTo', 'Reply-to email address', brandInfo && brandInfo.replyTo);
    rt.type = 'email';
    c.append(logo, rt, btn('Save', async () => {
      try { const j = await QS.apiPost({ action: 'brand', logo: logo.value.trim(), replyTo: rt.value.trim() }); brandInfo = j.brand; render(); toast('Saved'); }
      catch (e) { toast('Not saved: ' + e.message, 7000); }
    }, 'primary wide'));
    return c;
  }

  function render() {
    const body = $('settingsBody');
    if (!body) return;
    body.innerHTML = '';
    const text = textCard(); // asks the script once, which also says whether Google's OK is missing
    body.append(...[permCard(), updatesCard(), driveCard(), inboxCard(), text, sealCard(), brandCard(), publicCard(), testCard(), assistantCard(), shareCard()].filter(Boolean));
  }

  QS.hooks.openSettings = openSettings;

  // ---------- back from Google's sign-in page ----------
  (async () => {
    const back = readReturn();
    if (!back) {
      if (viaGoogle() && get().on && token()) sendPending(); // saves left waiting while signed in elsewhere
      return;
    }
    if (back.ok && back.then === 'inbox') {
      try {
        if (!tokenHas(GMAIL_SCOPE)) throw new Error('Google did not give Quick Sign access to Gmail. Sign in again and allow Gmail on Google\'s screen.');
        const email = await QS.gmail.connected();
        toast('Inbox connected: ' + email, 3500);
        QS.show('inbox'); if (QS.refreshInboxList) QS.refreshInboxList();
      } catch (e) {
        openSettings();
        toast('The Inbox was not connected: ' + e.message, 9000);
      }
      return;
    }
    if (back.ok) {
      try {
        const email = await googleEmail();
        if (!get().on || !viaGoogle()) set({ auto: true });
        set({ method: 'google', on: true, outdated: false, ...(email ? { email } : {}) });
        await googleFolder();
        if (back.then === 'settings') { openSettings(); toast('Google Drive connected', 2500); }
        await sendPending();
      } catch (e) {
        openSettings();
        lastError = 'Signed in, but Google Drive did not answer: ' + e.message; render();
      }
      return;
    }
    // Google could not answer without a screen: show its screen.
    if (back.silent && /interaction_required|login_required|consent_required|account_selection_required/.test(back.error)) {
      signIn({ then: back.then });
      return;
    }
    openSettings();
    if (back.then === 'inbox') {
      toast(back.error === 'access_denied' ? 'The Inbox was not connected: Google sign-in was cancelled.' : 'Google sign-in did not finish: ' + back.error, 8000);
      return;
    }
    lastError = back.error === 'access_denied' ? 'Google Drive was not connected: Google sign-in was cancelled.' : 'Google sign-in did not finish: ' + back.error;
    render();
  })();
})();
