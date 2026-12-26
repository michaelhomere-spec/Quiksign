/**
 * Quick Sign Inbox — Google Apps Script (runs in your own Gmail account)
 *
 * What it does:
 *   - Finds emails whose subject contains "QuickSign" and that have a PDF attached.
 *   - Lets the Quick Sign app list and download those PDFs (only with your private key).
 *   - When you tap Complete in Quick Sign, replies on the same email thread with the
 *     signed PDF attached, and labels the thread "QuickSign-Done".
 *   - Saves PDFs from Quick Sign to one folder in your Google Drive ("Quick Sign" unless
 *     you pick another in the app's Settings). It writes only into that folder, and only
 *     ever replaces a copy it saved there itself. (Added 2026-12-08.)
 *
 *   - Sends each signed reply once: a repeat of the same send is answered without
 *     sending again. (Added 2026-12-26.)
 *
 *   - Other signers on one PDF (added 2026-12-26): when you finish your part, Quick Sign can
 *     send the same PDF to the next signer. They get an email from you with a link; it opens
 *     Quick Sign in their browser (no account, no app), they sign their fields, and it comes
 *     back here. After the last signer, the finished PDF is sent as the reply on the email
 *     the PDF came in on (or to you, for a PDF that came from somewhere else), and each
 *     signer gets one copy. Each link works for one signer, once, for 30 days.
 *
 * Updating an existing script (keeps the same Web app URL, so the app stays connected):
 *   paste this file over the old code and Save, then Deploy -> Manage deployments ->
 *   the pencil (Edit) -> Version: New version -> Deploy, and allow the Drive permission.
 *
 * Deploy as a Web app:  Execute as: Me   |   Who has access: Anyone
 * The private key (TOKEN) keeps everyone else out.
 */

const APP_URL = 'https://michaelhomere-spec.github.io/Quiksign/';
const SUBJECT_WORD = 'QuickSign';
const DONE_LABEL = 'QuickSign-Done';
const SEARCH_DAYS = 60;
const MAX_THREADS = 40;
const REPLY_TEXT = 'Signed and completed in Quick Sign. The signed copy is attached.';
const DRIVE_FOLDER = 'Quick Sign';
const MAX_SAVE_BYTES = 35 * 1024 * 1024;
const VERSION = 3;                 // what ping reports: 3 = other signers (2026-12-26)
const ROUTE_DAYS = 30;             // a signing link works this long
const MAX_SIGNERS = 10;
const MAX_SIGN_BYTES = 25 * 1024 * 1024;
const FINAL_TEXT = 'Everyone has signed. The signed copy is attached.';

/* ===================== functions you run by hand ===================== */

/** Run once after deploying. Creates your private key and emails you the connect link. */
function setup() {
  const props = PropertiesService.getScriptProperties();
  let token = props.getProperty('TOKEN');
  if (!token) {
    token = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '');
    props.setProperty('TOKEN', token);
  }
  doneLabel_();
  const me = Session.getEffectiveUser().getEmail();
  const link = APP_URL + '#connect=' + token;
  GmailApp.sendEmail(me, 'Quick Sign: connect your Inbox',
    'On your phone, open this link in Chrome:\n\n' + link + '\n\n' +
    'Quick Sign will open and ask for your Web app URL. Paste the URL from the Apps Script ' +
    '"Deploy" window (it ends in /exec) and tap Connect.\n\n' +
    'Keep this email private. Anyone with this link and the Web app URL could read your QuickSign emails.');
  Logger.log('Connect link (also emailed to ' + me + '): ' + link);
}

/** Run if the key ever leaks. Old connections stop working; a new connect link is emailed. */
function newKey() {
  PropertiesService.getScriptProperties().deleteProperty('TOKEN');
  setup();
}

/** Run to check what the app would see in the Inbox right now (results in the log). */
function testList() {
  const items = list_();
  Logger.log(items.length + ' document(s) waiting:');
  items.forEach(function (it) { Logger.log('- ' + it.name + ' | ' + it.subject + ' | from ' + it.from); });
}

/** Run to email yourself a sample QuickSign request, so you can test the whole loop. */
function sendTestRequest() {
  const me = Session.getEffectiveUser().getEmail();
  const html = '<html><body style="font-family:Arial;padding:40px">' +
    '<h2>Quick Sign test</h2><p>Sign below to test the Inbox.</p>' +
    '<p style="margin-top:120px">Signature: ____________________________</p>' +
    '<p>Date: ______________</p></body></html>';
  const pdf = Utilities.newBlob(html, 'text/html', 'test.html').getAs('application/pdf').setName('QuickSign-test.pdf');
  GmailApp.sendEmail(me, 'QuickSign: test document', 'Please sign the attached test document.', { attachments: [pdf] });
  Logger.log('Sent a test QuickSign email to ' + me);
}

/* ===================== web app ===================== */

function doGet(e) {
  const p = (e && e.parameter) || {};
  // A next signer's link: their own one-time key, never your private one.
  if (p.action === 'sget') {
    try { return json_(Object.assign({ ok: true }, signerGet_(p.t))); }
    catch (err) { return json_({ ok: false, error: String(err && err.message || err) }); }
  }
  if (!authorized_(p.token)) return json_({ ok: false, error: 'unauthorized' });
  try {
    if (p.action === 'ping') return json_({ ok: true, email: Session.getEffectiveUser().getEmail(), v: VERSION });
    if (p.action === 'list') return json_({ ok: true, items: list_() });
    if (p.action === 'get') return json_(Object.assign({ ok: true }, get_(p.id)));
    if (p.action === 'drive') return json_(Object.assign({ ok: true }, drive_(p.folder)));
    return json_({ ok: false, error: 'unknown action' });
  } catch (err) {
    return json_({ ok: false, error: String(err && err.message || err) });
  }
}

function doPost(e) {
  let body;
  try { body = JSON.parse(e.postData.contents); } catch (x) { return json_({ ok: false, error: 'bad request' }); }
  if (body.action === 'sdone') {
    try { return json_(Object.assign({ ok: true }, signerDone_(body))); }
    catch (err) { return json_({ ok: false, error: String(err && err.message || err) }); }
  }
  if (!authorized_(body.token)) return json_({ ok: false, error: 'unauthorized' });
  try {
    if (body.action === 'complete') return json_(Object.assign({ ok: true }, complete_(body)));
    if (body.action === 'route') return json_(Object.assign({ ok: true }, route_(body)));
    if (body.action === 'save') return json_(Object.assign({ ok: true }, save_(body)));
    return json_({ ok: false, error: 'unknown action' });
  } catch (err) {
    return json_({ ok: false, error: String(err && err.message || err) });
  }
}

/* ===================== internals ===================== */

function authorized_(token) {
  const real = PropertiesService.getScriptProperties().getProperty('TOKEN');
  return !!real && typeof token === 'string' && token === real;
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function doneLabel_() {
  return GmailApp.getUserLabelByName(DONE_LABEL) || GmailApp.createLabel(DONE_LABEL);
}

function doneIds_() {
  const raw = PropertiesService.getScriptProperties().getProperty('DONE_IDS');
  return raw ? JSON.parse(raw) : [];
}

function markDone_(id) {
  const ids = doneIds_();
  if (ids.indexOf(id) === -1) ids.push(id);
  while (ids.length > 400) ids.shift();
  PropertiesService.getScriptProperties().setProperty('DONE_IDS', JSON.stringify(ids));
}

function pdfs_(msg) {
  return msg.getAttachments({ includeInlineImages: false }).filter(function (a) {
    const name = (a.getName() || '').toLowerCase();
    return a.getContentType() === 'application/pdf' || name.slice(-4) === '.pdf';
  });
}

function list_() {
  const done = doneIds_();
  const query = 'subject:' + SUBJECT_WORD + ' has:attachment filename:pdf newer_than:' + SEARCH_DAYS + 'd';
  const threads = GmailApp.search(query, 0, MAX_THREADS);
  const items = [];
  threads.forEach(function (thread) {
    thread.getMessages().forEach(function (msg) {
      if (msg.isInTrash()) return;
      pdfs_(msg).forEach(function (att, i) {
        const name = att.getName() || 'document.pdf';
        if (/-signed\.pdf$/i.test(name)) return; // our own signed replies
        const id = msg.getId() + ':' + i;
        if (done.indexOf(id) !== -1) return;
        items.push({
          id: id,
          name: name,
          subject: msg.getSubject(),
          from: msg.getFrom(),
          date: msg.getDate().getTime(),
          size: att.getSize(),
          note: String(msg.getPlainBody() || '').slice(0, 2000)
        });
      });
    });
  });
  items.sort(function (a, b) { return b.date - a.date; });
  return items;
}

function find_(id) {
  const parts = String(id || '').split(':');
  const msg = GmailApp.getMessageById(parts[0]);
  if (!msg) throw new Error('Email not found');
  const att = pdfs_(msg)[Number(parts[1] || 0)];
  if (!att) throw new Error('PDF not found in that email');
  return { msg: msg, att: att };
}

function get_(id) {
  const f = find_(id);
  return {
    name: f.att.getName() || 'document.pdf',
    subject: f.msg.getSubject(),
    from: f.msg.getFrom(),
    note: String(f.msg.getPlainBody() || '').slice(0, 2000),
    data: Utilities.base64Encode(f.att.getBytes())
  };
}

// Sends once (2026-12-26: a signed reply went out twice, a minute apart). One send at a time
// (a lock), and a repeat is answered without sending again: the same send key within six
// hours, or this signed copy (by its file name) already sent by you on the thread, so a
// second PDF on the same email is still sent. A deliberate resend from the app has a key
// with "#r" and a time, and is sent.
function complete_(body) {
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const f = find_(body.id);
    const to = f.msg.getReplyTo() || f.msg.getFrom();
    const cache = CacheService.getScriptCache();
    const key = body.key ? 'sent:' + String(body.key).slice(0, 200) : '';
    if (key && cache.get(key)) return { to: to, duplicate: true };
    const name = body.name || 'signed.pdf';
    const resend = String(body.key || '').indexOf('#r') >= 0;
    const me = String(Session.getEffectiveUser().getEmail() || '').toLowerCase();
    const sentHere = me && f.msg.getThread().getMessages().some(function (m) {
      return m.getId() !== f.msg.getId() && String(m.getFrom()).toLowerCase().indexOf(me) >= 0 &&
        m.getAttachments().some(function (a) { return a.getName() === name; });
    });
    if (sentHere && !resend) return { to: to, duplicate: true };
    const blob = Utilities.newBlob(Utilities.base64Decode(body.pdf), 'application/pdf', name);
    f.msg.reply(REPLY_TEXT, { attachments: [blob] });
    if (key) cache.put(key, '1', 21600);
    f.msg.getThread().addLabel(doneLabel_());
    markDone_(body.id);
    return { to: to };
  } finally {
    lock.releaseLock();
  }
}

/* ===================== other signers (2026-12-26) ===================== */
// One PDF, signed in turn. You sign your fields; route_ emails the next signer a link and
// keeps a note under a key only that link carries ("R:" + key, in the script's properties):
// which email the PDF came in on, the email that carries the PDF as it stands now, who signs
// in what order, and whose turn it is. The signer's browser fetches the PDF with that key
// (signerGet_) and sends it back signed (signerDone_); the key is then used up, and the next
// signer gets a new one, or, after the last, the finished PDF is the reply on the original
// email and each signer gets a copy.

function signerList_(next) {
  if (!Array.isArray(next) || !next.length) throw new Error('No next signer');
  if (next.length > MAX_SIGNERS) throw new Error('At most ' + MAX_SIGNERS + ' signers');
  return next.map(function (x) {
    const email = String(x && x.email || '').trim();
    if (!/^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/.test(email)) throw new Error('Not an email address: ' + email);
    const key = String(x.key || '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 24);
    const name = String(x.name || key || email).replace(/[\r\n<>"]/g, ' ').trim().slice(0, 80);
    return { key: key, name: name, email: email };
  });
}

function addressOf_(text) {
  const m = String(text || '').match(/<([^>]+)>/);
  return (m ? m[1] : String(text || '')).trim().toLowerCase();
}

function newKey_() {
  return (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '');
}

function linkBase_(url) {
  const m = String(url || '').match(/^https:\/\/script\.google\.com\/macros\/s\/([\w-]+)\/exec$/);
  if (m) return m[1];
  const own = String(ScriptApp.getService().getUrl() || '').match(/\/s\/([\w-]+)\/(exec|dev)/);
  if (own) return own[1];
  throw new Error('Could not tell this script\'s address');
}

function pdfBytes_(b64) {
  const bytes = Utilities.base64Decode(String(b64 || ''));
  if (bytes.length < 5 || bytes[0] !== 37 || bytes[1] !== 80 || bytes[2] !== 68 || bytes[3] !== 70) throw new Error('That is not a PDF');
  if (bytes.length > MAX_SIGN_BYTES) throw new Error('This PDF is too large (25 MB at most)');
  return bytes;
}

function cleanTitle_(subject) {
  const t = String(subject || '').replace(new RegExp('^\\s*(re:\\s*|fwd?:\\s*)*' + SUBJECT_WORD + '\\s*[:\\-]?\\s*', 'i'), '').trim();
  return t || 'a document';
}

/** Emails one signer their link and the PDF as it stands. Returns the sent email's id. */
function askSigner_(state, key, bytes) {
  const who = state.s[state.i];
  const link = APP_URL + '#sign=' + state.base + '~' + key;
  const title = state.title;
  const by = state.by;
  const subject = 'Please sign: ' + title;
  const plain = 'Hello ' + who.name + ',\n\n' + by + ' asks you to sign "' + title + '".\n\n' +
    'Sign it here (it opens in your browser, no account needed):\n' + link + '\n\n' +
    'The link takes you to each place you need to sign. When you finish, the signed copy goes back ' +
    'automatically. The PDF is attached so you can read it first.\n\n' +
    'This link is only for you and works once, for ' + ROUTE_DAYS + ' days.';
  const esc = function (t) { return String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); };
  const html = '<div style="font-family:Arial,sans-serif;font-size:15px;line-height:1.5;color:#1f2937">' +
    '<p>Hello ' + esc(who.name) + ',</p>' +
    '<p>' + esc(by) + ' asks you to sign <b>' + esc(title) + '</b>.</p>' +
    '<p><a href="' + esc(link) + '" style="display:inline-block;background:#2563eb;color:#fff;text-decoration:none;padding:12px 22px;border-radius:8px;font-weight:bold">Review and sign</a></p>' +
    '<p>It opens in your browser, no account needed. It takes you to each place you need to sign, and when you finish, the signed copy goes back automatically. The PDF is attached so you can read it first.</p>' +
    '<p style="color:#6b7280;font-size:13px">This link is only for you and works once, for ' + ROUTE_DAYS + ' days.</p></div>';
  const blob = Utilities.newBlob(bytes, 'application/pdf', state.n);
  const sent = GmailApp.createDraft(who.email, subject, plain, { htmlBody: html, attachments: [blob] }).send();
  return sent.getId();
}

function saveRoute_(key, state) {
  PropertiesService.getScriptProperties().setProperty('R:' + key, JSON.stringify(state));
}

function loadRoute_(key) {
  if (!/^[a-f0-9]{64}$/.test(String(key || ''))) throw new Error('This signing link is not valid');
  const raw = PropertiesService.getScriptProperties().getProperty('R:' + key);
  if (!raw) throw new Error('This signing link has been used or has expired');
  const state = JSON.parse(raw);
  if (Date.now() - state.at > ROUTE_DAYS * 86400000) {
    PropertiesService.getScriptProperties().deleteProperty('R:' + key);
    throw new Error('This signing link has expired');
  }
  return state;
}

function forgetOldRoutes_() {
  const props = PropertiesService.getScriptProperties();
  const all = props.getProperties();
  Object.keys(all).forEach(function (k) {
    if (k.indexOf('R:') !== 0) return;
    try { if (Date.now() - JSON.parse(all[k]).at > ROUTE_DAYS * 86400000) props.deleteProperty(k); }
    catch (e) { props.deleteProperty(k); }
  });
}

/** You finished your fields: send the PDF to the first of the next signers. A PDF from the
 *  Inbox names its email (id); one from anywhere else (shared, scanned, opened) has none,
 *  and its finished copy comes to you instead of a reply. */
function route_(body) {
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const f = body.id ? find_(body.id) : null;
    const next = signerList_(body.next);
    const cache = CacheService.getScriptCache();
    const sendKey = body.key ? 'route:' + String(body.key).slice(0, 200) : '';
    if (sendKey && cache.get(sendKey)) return { to: next[0].email, duplicate: true };
    forgetOldRoutes_();
    const bytes = pdfBytes_(body.pdf);
    const state = {
      o: body.id ? String(body.id) : '', base: linkBase_(body.url), n: String(body.name || 'signed.pdf').slice(0, 200),
      title: f ? cleanTitle_(f.msg.getSubject()) : cleanTitle_(String(body.title || '').replace(/\.pdf$/i, '')),
      by: String(body.by || '').replace(/[\r\n<>"]/g, ' ').trim().slice(0, 80) || String(Session.getEffectiveUser().getEmail() || 'Quick Sign'),
      s: next, i: 0, at: Date.now()
    };
    const key = newKey_();
    state.m = askSigner_(state, key, bytes);
    saveRoute_(key, state);
    if (sendKey) cache.put(sendKey, '1', 21600);
    if (f) {
      f.msg.getThread().addLabel(doneLabel_());
      markDone_(String(body.id));
    }
    return { to: next[0].email, name: next[0].name, waiting: next.length };
  } finally {
    lock.releaseLock();
  }
}

/** A signer's link opened: the PDF as it stands, and whose turn it is. */
function signerGet_(key) {
  const state = loadRoute_(key);
  const msg = GmailApp.getMessageById(state.m);
  const att = msg && pdfs_(msg)[0];
  if (!att) throw new Error('The PDF is no longer in the email it was sent in');
  return {
    name: state.n, title: state.title, by: state.by,
    signer: { key: state.s[state.i].key, name: state.s[state.i].name }, step: state.i + 1, of: state.s.length,
    signers: state.s.map(function (x) { return { key: x.key, name: x.name }; }),
    data: Utilities.base64Encode(att.getBytes())
  };
}

/** A signer finished: the next signer's turn, or the finished PDF back on the original email. */
function signerDone_(body) {
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const key = String(body.t || '');
    const state = loadRoute_(key);
    const bytes = pdfBytes_(body.pdf);
    PropertiesService.getScriptProperties().deleteProperty('R:' + key); // one use
    const who = state.s[state.i];
    if (state.i + 1 < state.s.length) {
      state.i += 1;
      state.at = Date.now();
      const nk = newKey_();
      state.m = askSigner_(state, nk, bytes);
      saveRoute_(nk, state);
      return { next: state.s[state.i].name, by: state.by, signed: who.name };
    }
    const blob = Utilities.newBlob(bytes, 'application/pdf', state.n);
    // One copy each, never two (his words, 2026-12-26: "only one though not 2 duplicates"):
    // the reply on the email it came in on (or, for a PDF from anywhere else, a copy to you),
    // then each signer whose address has not had one already.
    const owner = String(Session.getEffectiveUser().getEmail() || '').toLowerCase();
    const had = {};
    had[owner] = true;
    if (state.o) {
      const f = find_(state.o);
      f.msg.reply(FINAL_TEXT, { attachments: [blob] });
      f.msg.getThread().addLabel(doneLabel_());
      had[addressOf_(f.msg.getReplyTo() || f.msg.getFrom())] = true;
    } else if (owner) {
      GmailApp.sendEmail(owner, 'Signed: ' + state.title, FINAL_TEXT, { attachments: [blob.copyBlob().setName(state.n)] });
    }
    state.s.forEach(function (x) {
      const a = addressOf_(x.email);
      if (had[a]) return;
      had[a] = true;
      try {
        GmailApp.sendEmail(x.email, 'Signed: ' + state.title,
          'Everyone has signed "' + state.title + '". Your copy is attached.', { attachments: [blob.copyBlob().setName(state.n)] });
      } catch (e) { /* the finished copy is on the original email either way */ }
    });
    return { done: true, by: state.by, signed: who.name };
  } finally {
    lock.releaseLock();
  }
}

/* ===================== Google Drive ===================== */

function folderName_(name) {
  const n = String(name || '').replace(/[\\/]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100);
  return n || DRIVE_FOLDER;
}

/** The folder in My Drive with that name: the one this script made or found before (even
 *  if it was moved), else the first one with that name, else a new one. */
function folder_(name) {
  const n = folderName_(name);
  const props = PropertiesService.getScriptProperties();
  const key = 'FOLDER:' + n;
  const known = props.getProperty(key);
  if (known) {
    try {
      const f = DriveApp.getFolderById(known);
      if (!f.isTrashed()) return f;
    } catch (e) { /* deleted: find or make it again */ }
  }
  const found = DriveApp.getRootFolder().getFoldersByName(n);
  const f = found.hasNext() ? found.next() : DriveApp.getRootFolder().createFolder(n);
  props.setProperty(key, f.getId());
  return f;
}

function drive_(name) {
  const f = folder_(name);
  return { folder: f.getName(), folderUrl: f.getUrl(), email: Session.getEffectiveUser().getEmail() };
}

function inFolder_(file, folder) {
  const parents = file.getParents();
  while (parents.hasNext()) if (parents.next().getId() === folder.getId()) return true;
  return false;
}

/** Saves one PDF into the folder. With replaceId, the copy saved before is moved to the
 *  Drive trash, but only after the new one is saved, and only if it is in this folder. */
function save_(body) {
  const f = folder_(body.folder);
  const bytes = Utilities.base64Decode(String(body.pdf || ''));
  if (bytes.length < 5 || bytes[0] !== 37 || bytes[1] !== 80 || bytes[2] !== 68 || bytes[3] !== 70) throw new Error('That is not a PDF');
  if (bytes.length > MAX_SAVE_BYTES) throw new Error('This PDF is too large to save to Drive (35 MB at most)');
  let name = String(body.name || 'document.pdf').replace(/[\\/]/g, '-').trim().slice(0, 200) || 'document.pdf';
  if (!/\.pdf$/i.test(name)) name += '.pdf';
  const file = f.createFile(Utilities.newBlob(bytes, 'application/pdf', name));
  let replaced = false;
  if (body.replaceId && body.replaceId !== file.getId()) {
    try {
      const old = DriveApp.getFileById(String(body.replaceId));
      if (!old.isTrashed() && inFolder_(old, f)) { old.setTrashed(true); replaced = true; }
    } catch (e) { /* already gone: nothing to replace */ }
  }
  return { id: file.getId(), url: file.getUrl(), name: file.getName(), folder: f.getName(), folderUrl: f.getUrl(), replaced: replaced };
}
