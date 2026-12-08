/* Quick Sign: Settings and Google Drive (2026-12-08).

   His ask: "Is there a way to save docs to drive from this app. In settings there should be
   a link to Google drive option for storage."

   How: through the Gmail script the Inbox already uses (apps-script/QuickSignInbox.gs, which
   runs in his own Google account), so there is no second Google sign-in and no Google Cloud
   project. The script's "drive" action finds or makes the folder; "save" puts a PDF in it.
   A script from before this answers "unknown action", and Settings shows the one update to
   make (paste the new script, deploy a new version, allow Drive).

   Rules:
   - One folder, "Quick Sign" unless he types another. PDFs only.
   - Saved automatically when he exports a PDF or taps Complete, while "Save automatically"
     is on (on when he connects, as he asked for storage); "Save to Google Drive" on the
     export screen saves by hand either way.
   - Saving the same document again replaces its earlier copy in that folder (the old one
     goes to the Drive trash, only after the new one is saved). The document remembers its
     copy (doc.drive).
   - A failed save says why, on the export screen or in a message, and nothing is lost: the
     PDF is still on the phone.
   - These settings are kept on this phone. Nothing leaves the phone except to his own script. */
(() => {
  'use strict';
  const QS = window.QS;
  const { $, el, btn, toast } = QS;
  const KEY = 'qs.drive';
  const DEFAULT_FOLDER = 'Quick Sign';
  const MAX_BYTES = 30 * 1024 * 1024;
  const SCRIPT_URL = new URL('apps-script/QuickSignInbox.gs', location.href).href;
  const APPS_SCRIPT_HOME = 'https://script.google.com/home';

  const get = () => QS.readJSON(KEY) || {};
  const set = (patch) => QS.writeJSON(KEY, { ...get(), ...patch });
  const folderOf = () => get().folder || DEFAULT_FOLDER;
  const isOn = () => !!(get().on && QS.getInbox());
  const isOutdated = (e) => /unknown action/i.test(String(e && e.message));

  // ---------- talking to the script ----------
  async function connect(folder) {
    const j = await QS.api('drive', { folder });
    set({ on: true, folder: j.folder, folderUrl: j.folderUrl, email: j.email, auto: get().auto !== false, outdated: false });
    return j;
  }
  async function save(file, docId) {
    if (file.size > MAX_BYTES) throw new Error(`This PDF is ${QS.fmtSize(file.size)}. Drive saving takes 30 MB at most: tap Make smaller first`);
    const doc = await QS.getDoc(docId).catch(() => null);
    const bytes = new Uint8Array(await file.arrayBuffer());
    const j = await QS.apiPost({ action: 'save', folder: folderOf(), name: file.name, pdf: QS.toB64(bytes), replaceId: (doc && doc.drive && doc.drive.id) || '' });
    set({ folder: j.folder, folderUrl: j.folderUrl });
    if (docId) await QS.patchDoc(docId, { drive: { id: j.id, url: j.url, at: Date.now() } }).catch(() => {});
    return j;
  }

  // ---------- the export screen ----------
  let sheetFile = null, sheetDocId = null, savedUrl = null;
  QS.hooks.sheetOpened = (files) => {
    const one = files.length === 1 && files[0].type === 'application/pdf' ? files[0] : null;
    sheetFile = one; savedUrl = null;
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
      b.disabled = false; b.textContent = 'Save to Google Drive';
      if (isOutdated(e)) { set({ outdated: true }); note('Not saved: your Gmail script needs one update. Open Settings to see how.'); }
      else note('Not saved to Drive: ' + e.message);
    }
  }
  $('sheetDrive').onclick = () => {
    if (savedUrl) { window.open(savedUrl, '_blank', 'noopener'); return; }
    if (!isOn()) { $('sheet').hidden = true; openSettings(); toast('Set up Google Drive first', 3500); return; }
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
      toast(isOutdated(e) ? 'Sent, but not saved to Drive: your Gmail script needs one update (see Settings)' : 'Sent, but not saved to Drive: ' + e.message, 6000);
    }
  };

  // ---------- Settings ----------
  let editingFolder = false, busyNow = '', lastError = '';
  function openSettings() { editingFolder = false; lastError = ''; QS.show('settings'); render(); }
  $('settingsBtn').onclick = openSettings;
  $('settingsBack').onclick = () => QS.show('home');

  const card = (title, ...kids) => {
    const c = el('div', 'set-card');
    c.append(el('h2', 'set-title', title), ...kids.filter(Boolean));
    return c;
  };
  const p = (text, cls = 'set-text') => el('p', cls, text);
  const link = (label, url, cls = 'set-link') => { const a = el('a', cls, label); a.href = url; a.target = '_blank'; a.rel = 'noopener'; return a; };

  async function tryConnect(folder) {
    busyNow = 'Connecting to Google Drive…'; lastError = ''; render();
    try {
      await connect(folder);
      busyNow = ''; editingFolder = false; render();
      toast('Google Drive connected', 2500);
    } catch (e) {
      busyNow = '';
      if (isOutdated(e)) set({ outdated: true });
      else lastError = 'Could not connect: ' + e.message;
      render();
    }
  }

  function driveCard() {
    const d = get();
    if (!QS.getInbox()) {
      return card('Google Drive',
        p('Saving to Drive uses your Gmail Inbox connection (the Quick Sign script in your Google account), so connect the Inbox first.'),
        btn('Connect the Gmail Inbox', () => QS.openConnect(), 'primary wide'));
    }
    if (busyNow) return card('Google Drive', p(busyNow, 'set-text muted'));
    if (d.outdated && !d.on) return updateCard();
    if (!d.on || editingFolder) {
      const input = el('input'); input.id = 'driveFolder'; input.value = folderOf(); input.maxLength = 100; input.autocomplete = 'off';
      const fld = el('label', 'fld'); fld.append(document.createTextNode('Folder in My Drive'), input);
      return card('Google Drive',
        p('Save your signed PDFs to a folder in your Google Drive. It uses your Gmail connection, so there is nothing new to sign in to.'),
        fld,
        lastError ? p(lastError, 'set-text err') : null,
        btn(d.on ? 'Use this folder' : 'Connect Google Drive', () => tryConnect(input.value.trim() || DEFAULT_FOLDER), 'primary wide'),
        d.on ? btn('Cancel', () => { editingFolder = false; render(); }, 'ghost wide') : null);
    }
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
      p('PDFs only. Your PDFs also stay on this phone.', 'set-text muted'),
      d.outdated ? updateNote() : null,
      btn('Change folder', () => { editingFolder = true; render(); }, 'wide'),
      btn('Stop saving to Drive', () => {
        if (!confirm('Stop saving to Google Drive on this phone? What is already in Drive stays there.')) return;
        set({ on: false }); render(); toast('Stopped saving to Drive');
      }, 'ghost wide danger-btn'));
  }

  // The script in his Google account is from before Drive saving.
  function updateSteps() {
    const ol = el('ol', 'set-steps');
    [
      'Tap "Copy the updated script" below.',
      'Open your Quick Sign script at script.google.com (easier on a computer). Select all of the code, paste the new script over it, and tap Save.',
      'Deploy → Manage deployments → the pencil (Edit) → Version: New version → Deploy.',
      'Google asks to let the script use Google Drive: Allow.',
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
      btn('Check again', () => tryConnect(folderOf()), 'wide'));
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

  function inboxCard() {
    const cfg = QS.getInbox();
    return card('Gmail Inbox',
      p(cfg ? 'Connected. PDFs emailed to you with "QuickSign" in the subject show in Waiting for you.' : 'Not connected. Connect it to sign PDFs that are emailed to you and send them back.'),
      btn(cfg ? 'Inbox connection settings' : 'Connect the Gmail Inbox', () => QS.openConnect(), 'wide'));
  }

  function render() {
    const body = $('settingsBody');
    if (!body) return;
    body.innerHTML = '';
    body.append(driveCard(), inboxCard());
  }

  QS.hooks.openSettings = openSettings;
})();
