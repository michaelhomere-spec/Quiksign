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
  if (!authorized_(p.token)) return json_({ ok: false, error: 'unauthorized' });
  try {
    if (p.action === 'ping') return json_({ ok: true, email: Session.getEffectiveUser().getEmail() });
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
  if (!authorized_(body.token)) return json_({ ok: false, error: 'unauthorized' });
  try {
    if (body.action === 'complete') return json_(Object.assign({ ok: true }, complete_(body)));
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
          size: att.getSize()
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
