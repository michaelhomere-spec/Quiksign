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
 *   - Text-message signing links (added 2026-12-26): give a signer a US mobile number and,
 *     once you paste the code from BlueKeys (Settings -> Notifications -> "Quick Sign: text the
 *     signing link") into Quick Sign's Settings, they are also texted their link from your
 *     BlueKeys number. The email still goes; a text that cannot go is written in the record.
 *     For that, the script calls BlueKeys over the internet, and Google asks you to allow it.
 *
 *   - Each of those documents keeps a signing record (who was sent it, opened it, signed or
 *     declined, when by Google's clock, the IP and device their browser reported, and a
 *     SHA-256 fingerprint of each version); it goes out with the finished copy. You can see
 *     where each one stands, remind, or cancel, from the app. A reminder goes by itself after
 *     2 days (at most 3); for that, the script sets itself a 12-hourly timer the first time
 *     you send a PDF on, and Google asks you to allow it when you deploy. (Added 2026-12-26.)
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
const VERSION = 6;                 // what ping reports: 3 = other signers, 4 = signing record, decline, cancel, status, reminders, 5 = finished copy filed in Drive by property, 6 = signing links texted through BlueKeys (2026-12-26)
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
    try { return json_(Object.assign({ ok: true }, signerGet_(p.t, p))); }
    catch (err) { return json_({ ok: false, error: String(err && err.message || err) }); }
  }
  if (!authorized_(p.token)) return json_({ ok: false, error: 'unauthorized' });
  try {
    if (p.action === 'ping') return json_({ ok: true, email: Session.getEffectiveUser().getEmail(), v: VERSION, text: !!textConfig_() });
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
  if (body.action === 'sdone' || body.action === 'sdecline') {
    try { return json_(Object.assign({ ok: true }, body.action === 'sdone' ? signerDone_(body) : signerDecline_(body))); }
    catch (err) { return json_({ ok: false, error: String(err && err.message || err) }); }
  }
  if (!authorized_(body.token)) return json_({ ok: false, error: 'unauthorized' });
  try {
    if (body.action === 'complete') return json_(Object.assign({ ok: true }, complete_(body)));
    if (body.action === 'route') return json_(Object.assign({ ok: true }, route_(body)));
    if (body.action === 'status') return json_(Object.assign({ ok: true }, status_(body)));
    if (body.action === 'void') return json_(Object.assign({ ok: true }, void_(body)));
    if (body.action === 'remind') return json_(Object.assign({ ok: true }, remind_(body)));
    if (body.action === 'save') return json_(Object.assign({ ok: true }, save_(body)));
    if (body.action === 'textlink') return json_(Object.assign({ ok: true }, textLink_(body)));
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
// One PDF, signed in turn. You sign your part; route_ emails the next signer a link and keeps
// the document's record under a reference ("D:" + ref, in the script's properties): which
// email it came in on, who signs in what order, whose turn it is, the email carrying the PDF
// as it stands, and its signing record (each send, open, signature, decline, reminder, with
// Google's clock, the signer's browser's IP and device, and a SHA-256 of each version). Each
// signer's link carries a key of their own ("K:" + key -> ref), used up when they finish.
// After the last signer, the finished PDF is the reply on the original email (or comes to
// you, for a PDF from anywhere else), each signer gets one copy, and the record goes with it.

const LOG_MAX = 40;
const REMIND_AFTER_DAYS = 2;
const MAX_REMINDERS = 3;
const KEEP_DONE_DAYS = 60;

function signerList_(next) {
  if (!Array.isArray(next) || !next.length) throw new Error('No next signer');
  if (next.length > MAX_SIGNERS) throw new Error('At most ' + MAX_SIGNERS + ' signers');
  return next.map(function (x) {
    const email = String(x && x.email || '').trim();
    if (!/^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/.test(email)) throw new Error('Not an email address: ' + email);
    const key = String(x.key || '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 24);
    const name = String(x.name || key || email).replace(/[\r\n<>"]/g, ' ').trim().slice(0, 80);
    const out = { key: key, name: name, email: email };
    // A mobile number to text the link to (optional): ten digits, a US number.
    const raw = String(x && x.phone || '').trim();
    if (raw) {
      let digits = raw.replace(/\D/g, '');
      if (digits.length === 11 && digits.charAt(0) === '1') digits = digits.slice(1);
      if (!/^[2-9]\d{2}[2-9]\d{6}$/.test(digits)) throw new Error('Not a US mobile number: ' + raw);
      out.p = digits;
    }
    return out;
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

function sha_(bytes) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, bytes)
    .map(function (b) { return ('0' + ((b + 256) % 256).toString(16)).slice(-2); }).join('');
}

function cleanTitle_(subject) {
  const t = String(subject || '').replace(new RegExp('^\\s*(re:\\s*|fwd?:\\s*)*' + SUBJECT_WORD + '\\s*[:\\-]?\\s*', 'i'), '').trim();
  return t || 'a document';
}

// What a browser says about itself: an IP address it looked up, and its device. Kept short.
function client_(o) {
  const ip = String(o && o.ip || '').trim();
  return { ip: /^[0-9a-fA-F:.]{3,45}$/.test(ip) ? ip : '', ua: String(o && o.ua || '').replace(/[\r\n]/g, ' ').slice(0, 100) };
}

function saveDoc_(d) {
  let raw = JSON.stringify(d);
  // A property holds 9 KB: the oldest devices go first, then the oldest entries.
  for (let k = 0; raw.length > 8800 && k < d.log.length; k++) { delete d.log[k].ua; raw = JSON.stringify(d); }
  while (raw.length > 8800 && d.log.length > 4) { d.log.splice(1, 1); raw = JSON.stringify(d); }
  PropertiesService.getScriptProperties().setProperty('D:' + d.ref, raw);
}

function loadDoc_(ref) {
  if (!/^[a-f0-9]{16,64}$/.test(String(ref || ''))) throw new Error('No such document');
  const raw = PropertiesService.getScriptProperties().getProperty('D:' + ref);
  if (!raw) throw new Error('No such document (or it is older than ' + KEEP_DONE_DAYS + ' days)');
  return JSON.parse(raw);
}

function logEv_(d, ev) {
  ev.at = Date.now();
  d.log.push(ev);
  if (d.log.length > LOG_MAX) d.log.splice(1, d.log.length - LOG_MAX);
  d.last = ev.at;
}

/** The document a signing key opens, if it is still that signer's turn. */
function docByKey_(key) {
  if (!/^[a-f0-9]{64}$/.test(String(key || ''))) throw new Error('This signing link is not valid');
  const props = PropertiesService.getScriptProperties();
  const ref = props.getProperty('K:' + key);
  if (!ref) throw new Error('This signing link has been used or has expired');
  const d = loadDoc_(ref);
  if (d.status === 'void') throw new Error('This signing request was cancelled by ' + d.by);
  if (d.status === 'declined') throw new Error('This document was declined');
  if (d.status !== 'out' || d.key !== key) throw new Error('This signing link has been used or has expired');
  if (Date.now() - d.sentAt > ROUTE_DAYS * 86400000) {
    props.deleteProperty('K:' + key);
    d.status = 'expired'; logEv_(d, { e: 'expired', i: d.i }); saveDoc_(d);
    throw new Error('This signing link has expired');
  }
  return d;
}

function forgetOld_() {
  const props = PropertiesService.getScriptProperties();
  const all = props.getProperties();
  Object.keys(all).forEach(function (k) {
    if (k.indexOf('R:') === 0) { props.deleteProperty(k); return; } // the first version's links
    if (k.indexOf('D:') !== 0) return;
    let d;
    try { d = JSON.parse(all[k]); } catch (e) { props.deleteProperty(k); return; }
    if (d.status === 'out' && Date.now() - d.sentAt > ROUTE_DAYS * 86400000) {
      props.deleteProperty('K:' + d.key);
      d.status = 'expired'; logEv_(d, { e: 'expired', i: d.i }); saveDoc_(d);
    } else if (d.status !== 'out' && Date.now() - (d.last || d.at) > KEEP_DONE_DAYS * 86400000) {
      props.deleteProperty(k);
    }
  });
}

/** Emails the signer whose turn it is their link and the PDF as it stands. */
function askSigner_(d, bytes, reminder) {
  const who = d.s[d.i];
  const link = APP_URL + '#sign=' + d.base + '~' + d.key;
  const subject = (reminder ? 'Reminder: please sign: ' : 'Please sign: ') + d.title;
  const plain = 'Hello ' + who.name + ',\n\n' + d.by + (reminder ? ' is still waiting for you to sign "' : ' asks you to sign "') + d.title + '".\n\n' +
    'Sign it here (it opens in your browser, no account needed):\n' + link + '\n\n' +
    'The link takes you to each place you need to sign. When you finish, the signed copy goes back ' +
    'automatically. The PDF is attached so you can read it first. If you do not want to sign, the ' +
    'link also lets you decline and say why.\n\nThis link is only for you and works once, for ' + ROUTE_DAYS + ' days.';
  const esc = function (t) { return String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); };
  const html = '<div style="font-family:Arial,sans-serif;font-size:15px;line-height:1.5;color:#1f2937">' +
    '<p>Hello ' + esc(who.name) + ',</p>' +
    '<p>' + esc(d.by) + (reminder ? ' is still waiting for you to sign <b>' : ' asks you to sign <b>') + esc(d.title) + '</b>.</p>' +
    '<p><a href="' + esc(link) + '" style="display:inline-block;background:#2563eb;color:#fff;text-decoration:none;padding:12px 22px;border-radius:8px;font-weight:bold">Review and sign</a></p>' +
    '<p>It opens in your browser, no account needed. It takes you to each place you need to sign, and when you finish, the signed copy goes back automatically. The PDF is attached so you can read it first. If you do not want to sign, you can decline there and say why.</p>' +
    '<p style="color:#6b7280;font-size:13px">This link is only for you and works once, for ' + ROUTE_DAYS + ' days.</p></div>';
  const blob = Utilities.newBlob(bytes, 'application/pdf', d.n);
  const sent = GmailApp.createDraft(who.email, subject, plain, { htmlBody: html, attachments: [blob] }).send();
  d.m = sent.getId();
  d.sentAt = Date.now();
  logEv_(d, { e: reminder ? 'reminded' : 'sent', i: d.i, h: sha_(bytes) });
  textSigner_(d, link, reminder);
  return d.m;
}

/* ----- text-message signing links, through BlueKeys (2026-12-26) ----- */

// The code BlueKeys shows once: its texting address, then # and the key. Only its own
// address shape is accepted, so the script never sends a signing link anywhere else.
const TEXT_CODE = /^(https:\/\/[a-z0-9-]+\.supabase\.co\/functions\/v1\/quicksign-text)#([A-Za-z0-9_-]{40,64})$/;

function textConfig_() {
  const props = PropertiesService.getScriptProperties();
  const url = props.getProperty('TEXT_URL'), key = props.getProperty('TEXT_KEY');
  return url && key ? { url: url, key: key } : null;
}

/** Settings: save the code from BlueKeys, or turn texting off. */
function textLink_(body) {
  const props = PropertiesService.getScriptProperties();
  if (body.off === true) { props.deleteProperty('TEXT_URL'); props.deleteProperty('TEXT_KEY'); return { on: false }; }
  const m = String(body.code || '').trim().match(TEXT_CODE);
  if (!m) throw new Error('That is not the code from BlueKeys. Copy it again from BlueKeys: Settings, Notifications, Quick Sign: text the signing link');
  props.setProperty('TEXT_URL', m[1]);
  props.setProperty('TEXT_KEY', m[2]);
  return { on: true };
}

/** Texts the signer their link too, when they have a mobile number and texting is set up. Never throws: the email is the request. */
function textSigner_(d, link, reminder) {
  const who = d.s[d.i];
  if (!who || !who.p) return;
  const cfg = textConfig_();
  if (!cfg) { logEv_(d, { e: 'nottexted', i: d.i, reason: 'texting is not set up in Quick Sign Settings' }); return; }
  let reason = '';
  try {
    const res = UrlFetchApp.fetch(cfg.url, {
      method: 'post', contentType: 'application/json', muteHttpExceptions: true,
      headers: { 'x-quicksign-key': cfg.key },
      payload: JSON.stringify({ to: who.p, by: d.by, title: d.title, url: link, reminder: !!reminder })
    });
    let j = null;
    try { j = JSON.parse(res.getContentText()); } catch (e) { /* not JSON */ }
    if (res.getResponseCode() === 200 && j && j.ok) { logEv_(d, { e: 'texted', i: d.i }); return; }
    if (res.getResponseCode() === 404) reason = 'BlueKeys did not recognise the code (it may have been switched off); paste a new one in Settings';
    else reason = String(j && j.error || ('BlueKeys answered ' + res.getResponseCode()));
  } catch (e) {
    reason = 'could not reach BlueKeys: ' + String(e && e.message || e);
  }
  logEv_(d, { e: 'nottexted', i: d.i, reason: reason.slice(0, 160) });
}

function currentPdf_(d) {
  const msg = GmailApp.getMessageById(d.m);
  const att = msg && pdfs_(msg)[0];
  if (!att) throw new Error('The PDF is no longer in the email it was sent in');
  return att.getBytes();
}

// Tells a system that started the request (BlueKeys) what happened, if it asked to be told.
function callback_(d, event, extra) {
  if (!d.cb || !d.cb.url) return;
  try {
    const body = Object.assign({ ref: d.ref, event: event, title: d.title, status: d.status, at: Date.now(), tag: d.cb.tag || '' }, extra || {});
    UrlFetchApp.fetch(d.cb.url, { method: 'post', contentType: 'application/json', payload: JSON.stringify(body),
      headers: { 'X-QuickSign-Secret': d.cb.secret || '' }, muteHttpExceptions: true });
  } catch (e) { /* the emails are the record either way */ }
}

function ensureReminders_() {
  try {
    if (ScriptApp.getProjectTriggers().some(function (t) { return t.getHandlerFunction() === 'remindSigners'; })) return true;
    ScriptApp.newTrigger('remindSigners').timeBased().everyHours(12).create();
    return true;
  } catch (e) { return false; }
}

/** You finished your part: send the PDF to the first of the next signers. A PDF from the
 *  Inbox names its email (id); one from anywhere else has none, and its finished copy comes
 *  to you instead of a reply. A system starting it (BlueKeys) can ask to be told of each
 *  step: callback { url (https), secret, tag }. */
function route_(body) {
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const f = body.id ? find_(body.id) : null;
    const next = signerList_(body.next);
    const cache = CacheService.getScriptCache();
    const sendKey = body.key ? 'route:' + String(body.key).slice(0, 200) : '';
    const again = sendKey && cache.get(sendKey);
    if (again) return { to: next[0].email, duplicate: true, ref: again === '1' ? '' : again };
    forgetOld_();
    const bytes = pdfBytes_(body.pdf);
    const owner = String(Session.getEffectiveUser().getEmail() || '');
    const cb = body.callback && /^https:\/\/[^\s]+$/.test(String(body.callback.url || '')) ?
      { url: String(body.callback.url).slice(0, 300), secret: String(body.callback.secret || '').slice(0, 200), tag: String(body.callback.tag || '').slice(0, 100) } : null;
    const d = {
      ref: newKey_().slice(0, 24), o: body.id ? String(body.id) : '', base: linkBase_(body.url), n: String(body.name || 'signed.pdf').slice(0, 200),
      title: f ? cleanTitle_(f.msg.getSubject()) : cleanTitle_(String(body.title || '').replace(/\.pdf$/i, '')),
      by: String(body.by || '').replace(/[\r\n<>"]/g, ' ').trim().slice(0, 80) || owner || 'Quick Sign',
      owner: owner, s: next, i: 0, status: 'out', at: Date.now(), rem: 0, log: [], cb: cb,
      fd: body.folder && body.folder.base ? { base: folderName_(body.folder.base), sub: body.folder.sub ? folderName_(body.folder.sub) : '', name: String(body.folder.name || '').replace(/[\\/]/g, '-').slice(0, 200) } : null
    };
    const c = client_(body);
    logEv_(d, { e: 'started', ip: c.ip, ua: c.ua, from: f ? addressOf_(f.msg.getReplyTo() || f.msg.getFrom()) : '' });
    d.key = newKey_();
    askSigner_(d, bytes, false);
    d.reminders = ensureReminders_();
    saveDoc_(d);
    PropertiesService.getScriptProperties().setProperty('K:' + d.key, d.ref);
    if (sendKey) cache.put(sendKey, d.ref, 21600);
    if (f) {
      f.msg.getThread().addLabel(doneLabel_());
      markDone_(String(body.id));
    }
    return { ref: d.ref, to: next[0].email, name: next[0].name, waiting: next.length, reminders: d.reminders };
  } finally {
    lock.releaseLock();
  }
}

// The record as a signer's page and the certificate need it: who, and when, never keys.
function publicLog_(d) {
  return d.log.map(function (x) {
    const who = x.i === undefined ? { name: d.by, email: d.owner } : d.s[x.i] || {};
    return { e: x.e, at: x.at, name: who.name || '', email: who.email || '', ip: x.ip || '', ua: x.ua || '', h: x.h || '', reason: x.reason || '' };
  });
}

/** A signer's link opened: the PDF as it stands, whose turn it is, and the record so far. */
function signerGet_(key, p) {
  const d = docByKey_(key);
  const c = client_(p);
  if (!d.log.some(function (x) { return x.e === 'opened' && x.i === d.i; })) {
    logEv_(d, { e: 'opened', i: d.i, ip: c.ip, ua: c.ua });
    saveDoc_(d);
  }
  return {
    ref: d.ref, name: d.n, title: d.title, by: d.by,
    signer: { key: d.s[d.i].key, name: d.s[d.i].name, email: d.s[d.i].email }, step: d.i + 1, of: d.s.length,
    signers: d.s.map(function (x) { return { key: x.key, name: x.name }; }),
    log: publicLog_(d),
    data: Utilities.base64Encode(currentPdf_(d))
  };
}

function recordText_(d, finalHash) {
  const t = function (ms) { return Utilities.formatDate(new Date(ms), 'UTC', 'yyyy-MM-dd HH:mm:ss') + ' UTC'; };
  const lines = publicLog_(d).map(function (x) {
    const what = { started: 'sent it for signing', sent: 'was sent it', opened: 'opened it', signed: 'signed', declined: 'declined', reminded: 'was reminded', completed: 'everyone has signed', void: 'cancelled', expired: 'the link expired', filed: 'saved to Google Drive', notfiled: 'not saved to Google Drive', texted: 'was texted the link', nottexted: 'was not texted the link' }[x.e] || x.e;
    return '- ' + t(x.at) + ': ' + (/^(completed|filed|notfiled)$/.test(x.e) ? what : x.name + ' <' + x.email + '> ' + what) +
      (x.ip ? ', IP ' + x.ip : '') + (x.reason ? ': "' + x.reason + '"' : '') + (x.h && x.e !== 'sent' ? ', document SHA-256 ' + x.h : '');
  });
  return 'Signing record (' + d.ref + '):\n' + lines.join('\n') + (finalHash ? '\nFinished file SHA-256: ' + finalHash : '') +
    '\nTimes are from Google\'s clock; IP addresses were looked up by each signer\'s browser.';
}

/** A signer finished: the next signer's turn, or the finished PDF back on the original email. */
function signerDone_(body) {
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const key = String(body.t || '');
    const d = docByKey_(key);
    const bytes = pdfBytes_(body.pdf);
    const props = PropertiesService.getScriptProperties();
    props.deleteProperty('K:' + key); // one use
    const who = d.s[d.i];
    const c = client_(body);
    const h = sha_(bytes);
    logEv_(d, { e: 'signed', i: d.i, ip: c.ip, ua: c.ua, h: h });
    callback_(d, 'signed', { signer: { name: who.name, email: who.email, key: who.key }, sha256: h });
    if (d.i + 1 < d.s.length) {
      d.i += 1; d.rem = 0;
      d.key = newKey_();
      askSigner_(d, bytes, false);
      saveDoc_(d);
      props.setProperty('K:' + d.key, d.ref);
      return { next: d.s[d.i].name, by: d.by, signed: who.name, ref: d.ref };
    }
    d.status = 'done';
    logEv_(d, { e: 'completed', h: h });
    const filed = fileFinal_(d, bytes);
    saveDoc_(d);
    const record = recordText_(d, h) + (filed ? '\nSaved to Google Drive: ' + filed : '');
    const blob = Utilities.newBlob(bytes, 'application/pdf', d.n);
    // One copy each, never two (his words, 2026-12-26: "only one though not 2 duplicates"):
    // the reply on the email it came in on (or, for a PDF from anywhere else, a copy to you),
    // then each signer whose address has not had one already.
    const owner = String(d.owner || Session.getEffectiveUser().getEmail() || '').toLowerCase();
    const had = {};
    had[owner] = true;
    if (d.o) {
      const f = find_(d.o);
      f.msg.reply(FINAL_TEXT + '\n\n' + record, { attachments: [blob] });
      f.msg.getThread().addLabel(doneLabel_());
      had[addressOf_(f.msg.getReplyTo() || f.msg.getFrom())] = true;
    } else if (owner) {
      GmailApp.sendEmail(owner, 'Signed: ' + d.title, FINAL_TEXT + '\n\n' + record, { attachments: [blob.copyBlob().setName(d.n)] });
    }
    d.s.forEach(function (x) {
      const a = addressOf_(x.email);
      if (had[a]) return;
      had[a] = true;
      try {
        GmailApp.sendEmail(x.email, 'Signed: ' + d.title,
          'Everyone has signed "' + d.title + '". Your copy is attached.\n\n' + record, { attachments: [blob.copyBlob().setName(d.n)] });
      } catch (e) { /* the finished copy is on the original email either way */ }
    });
    callback_(d, 'completed', { sha256: h, name: d.n, pdf: Utilities.base64Encode(bytes), record: publicLog_(d) });
    return { done: true, by: d.by, signed: who.name, ref: d.ref };
  } finally {
    lock.releaseLock();
  }
}

// The finished copy into Drive, in the folder the app picked when it was sent (folders by
// property). A failure is recorded and never stops the finished copy going out.
function fileFinal_(d, bytes) {
  if (!d.fd) return '';
  try {
    const base = folder_(d.fd.base);
    const f = d.fd.sub ? subFolder_(base, d.fd.sub) : base;
    let name = d.fd.name || d.n;
    if (!/\.pdf$/i.test(name)) name += '.pdf';
    f.createFile(Utilities.newBlob(bytes, 'application/pdf', name));
    const path = base.getName() + (d.fd.sub ? '/' + f.getName() : '') + '/' + name;
    logEv_(d, { e: 'filed', path: path });
    return path;
  } catch (e) {
    logEv_(d, { e: 'notfiled', reason: String(e && e.message || e).slice(0, 200) });
    return '';
  }
}

/** A signer will not sign: the sender is told, with their reason, and the link is used up. */
function signerDecline_(body) {
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const key = String(body.t || '');
    const d = docByKey_(key);
    PropertiesService.getScriptProperties().deleteProperty('K:' + key);
    const who = d.s[d.i];
    const reason = String(body.reason || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 500);
    const c = client_(body);
    d.status = 'declined';
    logEv_(d, { e: 'declined', i: d.i, ip: c.ip, ua: c.ua, reason: reason });
    saveDoc_(d);
    const text = who.name + ' <' + who.email + '> declined to sign "' + d.title + '"' + (reason ? ': "' + reason + '"' : '.') + '\n\n' + recordText_(d, '');
    if (d.o) {
      try { find_(d.o).msg.reply(text); } catch (e) { GmailApp.sendEmail(d.owner, 'Declined: ' + d.title, text); }
    } else if (d.owner) {
      GmailApp.sendEmail(d.owner, 'Declined: ' + d.title, text);
    }
    callback_(d, 'declined', { signer: { name: who.name, email: who.email, key: who.key }, reason: reason });
    return { declined: true, by: d.by };
  } finally {
    lock.releaseLock();
  }
}

/** You cancel a document that is out for signing: the link stops working and the person whose
 *  turn it was is told. */
function void_(body) {
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const d = loadDoc_(body.ref);
    if (d.status !== 'out') return { status: d.status };
    const who = d.s[d.i];
    PropertiesService.getScriptProperties().deleteProperty('K:' + d.key);
    d.status = 'void';
    logEv_(d, { e: 'void' });
    saveDoc_(d);
    try {
      GmailApp.sendEmail(who.email, 'Cancelled: ' + d.title, d.by + ' cancelled the request to sign "' + d.title + '". You do not need to do anything, and the link no longer works.');
    } catch (e) { /* cancelled either way */ }
    callback_(d, 'void', {});
    return { status: 'void' };
  } finally {
    lock.releaseLock();
  }
}

function summary_(d) {
  const st = function (i) {
    if (d.log.some(function (x) { return x.e === 'declined' && x.i === i; })) return 'declined';
    if (d.log.some(function (x) { return x.e === 'signed' && x.i === i; })) return 'signed';
    if (i === d.i && d.status === 'out') return d.log.some(function (x) { return x.e === 'opened' && x.i === i; }) ? 'opened' : 'sent';
    return i > d.i ? 'waiting' : '';
  };
  const at = function (i, e) { const x = d.log.filter(function (y) { return y.e === e && y.i === i; }).pop(); return x ? x.at : 0; };
  const dec = d.log.filter(function (x) { return x.e === 'declined'; }).pop();
  return {
    ref: d.ref, title: d.title, status: d.status, step: d.i + 1, of: d.s.length, at: d.at, last: d.last,
    signers: d.s.map(function (x, i) { return { name: x.name, email: x.email, state: st(i), signed: at(i, 'signed'), opened: at(i, 'opened'), texted: at(i, 'texted'), phone: x.p ? x.p.slice(-4) : '' }; }),
    reason: dec ? dec.reason || '' : '', reminded: d.log.filter(function (x) { return x.e === 'reminded'; }).length,
    reminders: d.reminders !== false
  };
}

/** Where your documents out for signing stand. */
function status_(body) {
  const refs = Array.isArray(body.refs) ? body.refs.slice(0, 50) : [];
  return { docs: refs.map(function (r) { try { return summary_(loadDoc_(r)); } catch (e) { return { ref: r, status: 'gone' }; } }) };
}

/** A nudge now, by hand: the same link again, at most once an hour. */
function remind_(body) {
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const d = loadDoc_(body.ref);
    if (d.status !== 'out') throw new Error('It is not waiting on anyone');
    if (Date.now() - d.sentAt < 3600000) throw new Error('They were sent it less than an hour ago');
    askSigner_(d, currentPdf_(d), true);
    d.rem = (d.rem || 0) + 1;
    saveDoc_(d);
    return { to: d.s[d.i].email, name: d.s[d.i].name };
  } finally {
    lock.releaseLock();
  }
}

/** Runs by itself every 12 hours (made the first time you send a PDF on): anyone who has had
 *  their link for 2 days without signing gets a reminder, at most 3 times. */
function remindSigners() {
  const props = PropertiesService.getScriptProperties();
  const all = props.getProperties();
  Object.keys(all).forEach(function (k) {
    if (k.indexOf('D:') !== 0) return;
    try {
      const d = JSON.parse(all[k]);
      if (d.status !== 'out' || (d.rem || 0) >= MAX_REMINDERS) return;
      if (Date.now() - d.sentAt < REMIND_AFTER_DAYS * 86400000) return;
      askSigner_(d, currentPdf_(d), true);
      d.rem = (d.rem || 0) + 1;
      saveDoc_(d);
    } catch (e) { /* the next run tries again */ }
  });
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

/** A folder inside another (folders by property: "Quick Sign/Sotrel Thomas LLC"). */
function subFolder_(parent, name) {
  const n = folderName_(name);
  const found = parent.getFoldersByName(n);
  return found.hasNext() ? found.next() : parent.createFolder(n);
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
  const base = folder_(body.folder);
  const f = body.sub ? subFolder_(base, body.sub) : base;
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
  return { id: file.getId(), url: file.getUrl(), name: file.getName(), folder: body.sub ? base.getName() + '/' + f.getName() : f.getName(), folderUrl: f.getUrl(), replaced: replaced };
}
