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
 *   - Tamper seal (added 2026-12-26): when everyone has signed, the finished PDF gets a digital
 *     signature over the whole file, so Adobe Reader shows it as altered if anything changes
 *     afterwards. The key is made by this script, once, and stays in its own properties.
 *
 *   - Copies and access codes (added 2026-12-26): people who only get the finished copy (they do
 *     not sign), and a code a signer must type before their link opens the PDF (you give it to
 *     them yourself; only a fingerprint of it is kept here). Five wrong tries lock the link
 *     until you send a reminder.
 *
 *   - Signer uploads (added 2026-12-26): a signer can attach files while signing (an ID, pay
 *     stubs, insurance), and you can say what to attach. They are emailed to you as soon as the
 *     signer finishes, and go with the finished copy; other signers and copies never get them.
 *
 *   - Each of those documents keeps a signing record (who was sent it, opened it, signed or
 *     declined, when by Google's clock, the IP and device their browser reported, and a
 *     SHA-256 fingerprint of each version); it goes out with the finished copy. You can see
 *     where each one stands, remind, or cancel, from the app. A reminder goes by itself after
 *     2 days (at most 3); for that, the script sets itself a 12-hourly timer the first time
 *     you send a PDF on, and Google asks you to allow it when you deploy. (Added 2026-12-26.)
 *
 *   - The finished copy carries a certificate of completion (an HTML email, with a plain-text
 *     copy): the document, who signed and when, from which IP and device, and the
 *     fingerprints. (Added 2026-12-27.)
 *
 *   - Updates itself (added 2026-12-28): from version 12, after a one-time setup, this script
 *     takes new versions from Quick Sign's GitHub by itself (see "automatic updates" below).
 *     One-time setup: switch on the Apps Script API (script.google.com/home/usersettings), show
 *     appsscript.json (Project Settings) and paste apps-script/appsscript.json over it, paste
 *     this file over Code.gs, press Run and allow, deploy a New version.
 *
 * Updating an existing script (keeps the same Web app URL, so the app stays connected):
 *   1. Paste this file over the old code and Save.
 *   2. Press Run (authorizeQuickSign, the first function, is selected) and allow everything
 *      Google asks. Deploying a new version does NOT ask for a permission the old code did
 *      not use (2026-12-27: texts and Drive failed for exactly that reason); running a
 *      function here does.
 *   3. Deploy -> Manage deployments -> the pencil (Edit) -> Version: New version -> Deploy.
 *
 * Deploy as a Web app:  Execute as: Me   |   Who has access: Anyone
 * The private key (TOKEN) keeps everyone else out.
 */

/**
 * Run this once after pasting a new copy: press Run at the top of the editor (this is the
 * first function, so it is the one selected). Google then asks for every permission Quick
 * Sign uses, in one go: Gmail (the Inbox, sending), Google Drive (saving signed copies),
 * outside requests (texting signing links through BlueKeys, telling BlueKeys a lease is
 * signed), and timers (reminders). It changes nothing.
 */
function authorizeQuickSign() {
  GmailApp.getAliases();
  DriveApp.getRootFolder().getName();
  UrlFetchApp.fetch('https://www.google.com/generate_204', { muteHttpExceptions: true });
  ScriptApp.getProjectTriggers();
  ensureUpdater_();
  let updates = 'Automatic updates are ready.';
  try { scriptApi_('get', '/content'); } catch (e) { updates = 'Automatic updates are not ready: ' + updateHelp_(e && e.message || e).words; }
  Logger.log('Quick Sign has every permission it needs. ' + updates + ' Now deploy a New version (Deploy, Manage deployments, Edit, New version).');
  return 'ok';
}

const APP_URL = 'https://michaelhomere-spec.github.io/Quiksign/';
const SUBJECT_WORD = 'QuickSign';
const DONE_LABEL = 'QuickSign-Done';
const SEARCH_DAYS = 60;
const MAX_THREADS = 40;
const REPLY_TEXT = 'Signed and completed in Quick Sign. The signed copy is attached.';
const DRIVE_FOLDER = 'Quick Sign';
const MAX_SAVE_BYTES = 35 * 1024 * 1024;
const VERSION = 17;                // what ping reports: 3 = other signers, 4 = signing record, decline, cancel, status, reminders, 5 = finished copy filed in Drive by property, 6 = signing links texted through BlueKeys, 7 = tamper seal, 8 = copies and access codes, 9 = in-person signing in the record, 10 = signer uploads (2026-12-26), 11 = certificate of completion, permission check (2026-12-27), 12 = updates itself, test document, clearer signing email (2026-12-28), 13 = BlueKeys parity: fields by position, link, consent to e-sign, test flag, signed callbacks (2026-12-28), 14 = fetch the finished copy (2026-12-28), 15 = old records removed on the 12-hour timer too (2026-12-28), 16 = the free SignWell features: field rules, groups, checks, expiry, redirect, pass a turn, email code, public links, logo and reply-to, Spanish and Portuguese (2026-12-28), 17 = editableDates: chosen signers may change their date fields (2026-12-28)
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
  // A public signing link (v16): what it is, before anyone gives their name.
  if (p.action === 'pget') {
    try { return json_(Object.assign({ ok: true }, publicGet_(p.p))); }
    catch (err) { return json_({ ok: false, error: String(err && err.message || err) }); }
  }
  if (!authorized_(p.token)) return json_({ ok: false, error: 'unauthorized' });
  try {
    if (p.action === 'ping') return json_({ ok: true, email: Session.getEffectiveUser().getEmail(), v: VERSION, text: !!textConfig_(), seal: !PropertiesService.getScriptProperties().getProperty('SEAL_OFF'), auth: authState_(), upd: servedState_(), brand: brandOf_() });
    if (p.action === 'sealcert') return json_(Object.assign({ ok: true }, sealInfo_()));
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
  // What a signer's own link can do (their key is the permission), and a public link's start.
  const OPEN_ACTIONS = { sdone: signerDone_, sdecline: signerDecline_, sconsent: signerConsent_, scode: signerCode_, sverify: signerVerify_, sreassign: signerReassign_, pstart: publicStart_ };
  if (OPEN_ACTIONS[body.action]) {
    try { return json_(Object.assign({ ok: true }, OPEN_ACTIONS[body.action](body))); }
    catch (err) { return json_({ ok: false, error: String(err && err.message || err) }); }
  }
  if (!authorized_(body.token)) return json_({ ok: false, error: 'unauthorized' });
  try {
    if (body.action === 'complete') return json_(Object.assign({ ok: true }, complete_(body)));
    if (body.action === 'route') return json_(Object.assign({ ok: true }, route_(body)));
    if (body.action === 'status') return json_(Object.assign({ ok: true }, status_(body)));
    if (body.action === 'void') return json_(Object.assign({ ok: true }, void_(body)));
    if (body.action === 'remind') return json_(Object.assign({ ok: true }, remind_(body)));
    if (body.action === 'link') return json_(Object.assign({ ok: true }, link_(body)));
    if (body.action === 'fetch') return json_(Object.assign({ ok: true }, fetch_(body)));
    if (body.action === 'publish') return json_(Object.assign({ ok: true }, publish_(body)));
    if (body.action === 'unpublish') return json_(Object.assign({ ok: true }, unpublish_(body)));
    if (body.action === 'pstatus') return json_(Object.assign({ ok: true }, publicStatus_(body)));
    if (body.action === 'brand') return json_(Object.assign({ ok: true }, brand_(body)));
    if (body.action === 'save') return json_(Object.assign({ ok: true }, save_(body)));
    if (body.action === 'textlink') return json_(Object.assign({ ok: true }, textLink_(body)));
    if (body.action === 'update') { ensureUpdater_(); return json_({ ok: true, upd: update_({ url: body.url, force: body.force === true }) }); }
    if (body.action === 'autoupdate') { PropertiesService.getScriptProperties().setProperty('AUTO_UPDATE', body.off === true ? 'off' : 'on'); return json_({ ok: true, upd: updateState_() }); }
    if (body.action === 'selftest') return json_(Object.assign({ ok: true }, selfTest_(body)));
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
    let pdf = Utilities.base64Decode(body.pdf);
    let sealNote = '';
    if (body.seal === true) {
      const tmp = { log: [] };
      pdf = sealOrKeep_(tmp, pdf);
      sealNote = tmp.log.length && tmp.log[0].e === 'sealed' ? '\n\nSealed: the file carries a digital signature, so any change after signing shows. SHA-256 ' + sha_(pdf) : '';
    }
    const blob = Utilities.newBlob(pdf, 'application/pdf', name);
    const here = inPersonList_(body.inPerson).map(function (x) {
      return '- ' + x.nm + ' signed in person on this phone, ' + Utilities.formatDate(new Date(x.at), 'UTC', 'yyyy-MM-dd HH:mm:ss') + ' UTC' + (x.ip ? ', IP ' + x.ip : '');
    });
    f.msg.reply(REPLY_TEXT + (here.length ? '\n\nSigned in person:\n' + here.join('\n') : '') + sealNote, { attachments: [blob] });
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
  return next.map(function (x, idx) {
    const email = String(x && x.email || '').trim();
    if (!/^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/.test(email)) throw new Error('Not an email address: ' + email);
    // No key given (a caller like BlueKeys): the signer's place, signer1, signer2 ..., which is
    // how numbered tags ({{s:1}}, {{t:2}}) and fields placed by position name them (v13).
    const key = String(x.key || '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 24) || 'signer' + (idx + 1);
    const name = String(x.name || key || email).replace(/[\r\n<>"]/g, ' ').trim().slice(0, 80);
    const out = { key: key, name: name, email: email };
    // A one-time code by email before the document opens (v16): verify: "email".
    if (x && x.verify === 'email') out.ve = 1;
    else if (x && x.verify != null && x.verify !== '' && x.verify !== false) throw new Error('verify can only be "email" (a code by text is not offered): ' + name);
    if (x && x.lang && LANGS[x.lang]) out.ln = x.lang;
    const ask = String(x && x.ask || '').replace(/[\r\n<>]+/g, ' ').trim().slice(0, 200);
    if (ask) out.ask = ask;
    // An access code the signer must type before the PDF opens (optional): kept only as a
    // salted fingerprint, never the code itself.
    const code = String(x && x.code || '').trim();
    if (code) {
      if (!/^[A-Za-z0-9-]{4,20}$/.test(code)) throw new Error('An access code is 4 to 20 letters or numbers: ' + name);
      out.cs = newKey_().slice(0, 16);
      out.ch = codeHash_(out.cs, code);
    }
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

/* ----- fields placed by position (v13, BlueKeys parity) -----
   A caller can say where each field goes instead of tagging the PDF: page (1 = first), x, y,
   w, h in PDF points from the top-left corner of the page as shown, type, signer (1 = first in
   the order), required (default true), value (a text or dropdown field starts filled with it;
   a checkbox starts ticked with true), label, options (a dropdown). Kept beside the request
   (one property, 9 KB) and handed to each signer's link; the PDF itself is not changed. */
const FIELD_TYPES = { signature: 'sig', sig: 'sig', initials: 'init', initial: 'init', init: 'init', date: 'date', text: 'text',
  checkbox: 'check', check: 'check', dropdown: 'choice', select: 'choice', choice: 'choice' };
const MAX_FIELDS = 150;
const VALIDATIONS = { number: 1, letters: 1, email: 1, phone: 1, zip: 1 };
const AUTOFILL = { name: 1, email: 1, phone: 1, company: 1, title: 1, address: 1 };
const LANGS = { en: 1, es: 1, pt: 1 };
// A rule on another field (v16): { field: "<id>", checked: true|false } or { field, equals: "Dog" }
// or { field, filled: true|false }.
function ruleOf_(r, i, what) {
  if (r == null) return null;
  if (typeof r !== 'object' || !/^[A-Za-z0-9_-]{1,40}$/.test(String(r.field || ''))) throw new Error('Field ' + (i + 1) + ': ' + what + ' needs { field: "<id>", checked | equals | filled }');
  const out = { f: String(r.field) };
  if (r.checked === true || r.checked === false) out.c = r.checked;
  else if (r.equals != null && String(r.equals).trim()) out.e = String(r.equals).replace(/[\r\n]+/g, ' ').trim().slice(0, 200);
  else if (r.filled === true || r.filled === false) out.fl = r.filled;
  else throw new Error('Field ' + (i + 1) + ': ' + what + ' needs checked, equals or filled');
  return out;
}
/** Groups of checkboxes (v16): { id, min, max }; max 1 is pick one. */
function groupList_(groups) {
  if (groups == null) return [];
  if (!Array.isArray(groups) || groups.length > 30) throw new Error('groups must be a list of at most 30');
  const seen = {};
  return groups.map(function (g, i) {
    const id = String(g && g.id || '');
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(id) || seen[id]) throw new Error('Group ' + (i + 1) + ': needs its own id (letters, numbers, - or _)');
    seen[id] = 1;
    const min = g.min == null ? 0 : Number(g.min), max = g.max == null ? 1 : Number(g.max);
    if (!(min >= 0 && max >= 1 && min <= max && Math.floor(min) === min && Math.floor(max) === max && max <= 50)) throw new Error('Group ' + id + ': min and max are whole numbers, 0 <= min <= max, max >= 1');
    const out = { i: id, mn: min, mx: max };
    const label = String(g.label || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 60);
    if (label) out.l = label;
    return out;
  });
}
function fieldList_(fields, signers, groups) {
  if (fields == null) return [];
  if (!Array.isArray(fields)) throw new Error('fields must be a list');
  if (fields.length > MAX_FIELDS) throw new Error('At most ' + MAX_FIELDS + ' fields');
  const num = function (v, what, i, min, max) {
    const n = Number(v);
    if (!isFinite(n) || n < min || n > max) throw new Error('Field ' + (i + 1) + ': ' + what + ' must be a number from ' + min + ' to ' + max);
    return Math.round(n * 100) / 100;
  };
  const words = function (v, max) { return String(v == null ? '' : v).replace(/[\r\n]+/g, ' ').trim().slice(0, max); };
  const list = fields.map(function (f, i) {
    f = f || {};
    const k = FIELD_TYPES[String(f.type || '').toLowerCase()];
    if (!k) throw new Error('Field ' + (i + 1) + ': type must be signature, initials, date, text, checkbox or dropdown');
    const sn = Number(f.signer);
    if (!(sn >= 1 && sn <= signers && Math.floor(sn) === sn)) throw new Error('Field ' + (i + 1) + ': signer must be 1 to ' + signers);
    const out = { p: num(f.page, 'page', i, 1, 2000) | 0, x: num(f.x, 'x', i, 0, 20000), y: num(f.y, 'y', i, 0, 20000),
      w: num(f.w, 'w', i, 2, 20000), h: num(f.h, 'h', i, 2, 20000), k: k, s: sn };
    if (f.required === false) out.o = 1;
    const label = words(f.label, 60);
    if (label) out.l = label;
    if (k === 'check' && f.value === true) out.v = true;
    else if ((k === 'text' || k === 'choice') && f.value != null && words(f.value, 200)) out.v = words(f.value, 200);
    if (k === 'choice') {
      const opts = Array.isArray(f.options) ? f.options.map(function (o) { return words(o, 60); }).filter(Boolean).slice(0, 30) : [];
      if (!opts.length) throw new Error('Field ' + (i + 1) + ': a dropdown needs options');
      out.n = opts;
    }
    // v16: an id other fields can name, rules, a checkbox group, a check on what is typed,
    // autofill from the signer's own details, and a signing date the signer cannot change.
    if (f.id != null && f.id !== '') {
      if (!/^[A-Za-z0-9_-]{1,40}$/.test(String(f.id))) throw new Error('Field ' + (i + 1) + ': id is 1 to 40 letters, numbers, - or _');
      out.id = String(f.id);
    }
    const sh = ruleOf_(f.showIf, i, 'showIf'), rq = ruleOf_(f.requireIf, i, 'requireIf');
    if (sh) out.sh = sh;
    if (rq) out.rq = rq;
    if (f.group != null && f.group !== '') {
      if (k !== 'check') throw new Error('Field ' + (i + 1) + ': only a checkbox can be in a group');
      out.gr = String(f.group);
    }
    if (f.validate != null && f.validate !== '') {
      if (k !== 'text') throw new Error('Field ' + (i + 1) + ': only a text field can be checked');
      if (typeof f.validate === 'string') {
        if (!VALIDATIONS[f.validate]) throw new Error('Field ' + (i + 1) + ': validate is number, letters, email, phone, zip or { pattern, message }');
        out.va = f.validate;
      } else {
        const pat = String(f.validate.pattern || '');
        if (!pat || pat.length > 200) throw new Error('Field ' + (i + 1) + ': a pattern is 1 to 200 characters');
        try { new RegExp(pat); } catch (e) { throw new Error('Field ' + (i + 1) + ': the pattern is not a valid regular expression'); }
        out.va = { p: pat, m: words(f.validate.message, 120) || 'That is not in the right form' };
      }
    }
    if (f.autofill != null && f.autofill !== '') {
      if (k !== 'text' || !AUTOFILL[f.autofill]) throw new Error('Field ' + (i + 1) + ': autofill is name, email, phone, company, title or address, on a text field');
      out.af = f.autofill;
    }
    if (k === 'date' && f.editable === true) out.ed = 1; // a signing date is locked unless the sender says otherwise
    return out;
  });
  // Rules name fields of the same signer, never the field itself; groups are declared.
  const byId = {}, gs = {};
  list.forEach(function (f) { if (f.id) { if (byId[f.id]) throw new Error('Two fields have the id ' + f.id); byId[f.id] = f; } });
  (groups || []).forEach(function (g) { gs[g.i] = g; });
  list.forEach(function (f, i) {
    [['sh', 'showIf'], ['rq', 'requireIf']].forEach(function (r) {
      if (!f[r[0]]) return;
      const t = byId[f[r[0]].f];
      if (!t) throw new Error('Field ' + (i + 1) + ': ' + r[1] + ' names no field with id ' + f[r[0]].f);
      if (t === f) throw new Error('Field ' + (i + 1) + ': ' + r[1] + ' cannot name the field itself');
      if (t.s !== f.s) throw new Error('Field ' + (i + 1) + ': ' + r[1] + ' must name a field of the same signer');
    });
    if (f.gr && !gs[f.gr]) throw new Error('Field ' + (i + 1) + ': no group with id ' + f.gr);
  });
  (groups || []).forEach(function (g) {
    const members = list.filter(function (f) { return f.gr === g.i; });
    if (!members.length) throw new Error('Group ' + g.i + ' has no checkboxes');
    if (members.some(function (f) { return f.s !== members[0].s; })) throw new Error('Group ' + g.i + ': its checkboxes must all be one signer\'s');
    if (g.mn > members.length) throw new Error('Group ' + g.i + ': min is more than its ' + members.length + ' checkboxes');
  });
  return list;
}
function saveFields_(ref, list) {
  if (!list.length) return;
  const raw = JSON.stringify(list);
  if (raw.length > 8800) throw new Error('Too many fields to keep (' + list.length + '): send fewer, or put them in the PDF as tags');
  PropertiesService.getScriptProperties().setProperty('F:' + ref, raw);
}
function loadFields_(ref) {
  try { const raw = PropertiesService.getScriptProperties().getProperty('F:' + ref); return raw ? JSON.parse(raw) : []; } catch (e) { return []; }
}
const signLink_ = function (d) { return APP_URL + '#sign=' + d.base + '~' + d.key; };
const MAX_EXPIRY_DAYS = 30;
// The request options a route and a public link share (v16).
function applyOptions_(d, o) {
  ['rd', 'ra', 'ln', 'lg', 'rt', 'ed'].forEach(function (k) { if (o[k] != null) d[k] = o[k]; });
  if (o.g && o.g.length) d.g = o.g;
  if (o.xd) { d.xd = o.xd; d.exp = Date.now() + o.xd * 86400000; }
}
function requestOptions_(body) {
  const o = {};
  if (body.expiresInDays != null && body.expiresInDays !== '') {
    const n = Number(body.expiresInDays);
    if (!(n >= 1 && n <= MAX_EXPIRY_DAYS && Math.floor(n) === n)) throw new Error('expiresInDays is a whole number from 1 to ' + MAX_EXPIRY_DAYS);
    o.xd = n;
  }
  const url = function (v, what) {
    const u = String(v || '').trim();
    if (!u) return '';
    if (!/^https:\/\/[^\s"<>]+$/.test(u) || u.length > 300) throw new Error(what + ' must be an https address of 300 characters at most');
    return u;
  };
  if (body.redirect) {
    const rd = { d: url(body.redirect.done, 'redirect.done'), x: url(body.redirect.declined, 'redirect.declined') };
    if (rd.d || rd.x) o.rd = rd;
  }
  if (body.reassign === true) o.ra = true;
  if (body.lang != null && body.lang !== '') { if (!LANGS[body.lang]) throw new Error('lang is en, es or pt'); o.ln = body.lang; }
  const b = brandOf_();
  const lg = url(body.logo, 'logo') || b.logo;
  if (lg) o.lg = lg;
  const rt = String(body.replyTo || '').trim() || b.replyTo;
  if (rt) { if (!/^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/.test(rt)) throw new Error('replyTo is not an email address'); o.rt = rt; }
  o.g = groupList_(body.groups);
  // Signers whose date fields (tags or placed) they may change (v17); everyone else's date is
  // the day they sign and is locked. Keys are checked against the signers by the caller.
  if (body.editableDates != null) {
    if (!Array.isArray(body.editableDates) || body.editableDates.length > MAX_SIGNERS) throw new Error('editableDates is a list of signer keys');
    const keys = body.editableDates.map(function (k) { return String(k || '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 24); });
    if (keys.some(function (k) { return !k; })) throw new Error('editableDates is a list of signer keys, e.g. ["signer2"]');
    if (keys.length) o.ed = keys.filter(function (k, i) { return keys.indexOf(k) === i; });
  }
  return o;
}
// Every key in editableDates must be one of the request's signers.
function checkEditableDates_(o, keys) {
  (o.ed || []).forEach(function (k) { if (keys.indexOf(k) < 0) throw new Error('editableDates names no signer with the key ' + k + ' (the keys are ' + keys.join(', ') + ')'); });
}
// Expired: past the sender's date (v16), or 30 days since the link was sent.
function expired_(d) { return d.exp ? Date.now() > d.exp : Date.now() - d.sentAt > ROUTE_DAYS * 86400000; }

function codeHash_(salt, code) { return sha_(Utilities.newBlob(salt + ':' + String(code).trim().toLowerCase()).getBytes()); }

/** Copy-only people: they get the finished PDF and are never asked to sign. */
function copyList_(cc) {
  if (!Array.isArray(cc) || !cc.length) return [];
  if (cc.length > MAX_SIGNERS) throw new Error('At most ' + MAX_SIGNERS + ' people get copies');
  return cc.map(function (x) {
    const email = String(x && x.email || '').trim();
    if (!/^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/.test(email)) throw new Error('Not an email address for a copy: ' + email);
    return { name: String(x.name || email).replace(/[\r\n<>"]/g, ' ').trim().slice(0, 80), email: email };
  });
}

/** A signer with an access code must give it: wrong five times locks the link until you remind them. */
function checkCode_(d, code) {
  const who = d.s[d.i];
  if (!who || !who.ch) return true;
  if (!String(code || '').trim()) return false;
  if (codeHash_(who.cs, code) === who.ch) { if (d.tries) { d.tries = 0; saveDoc_(d); } return true; }
  d.tries = (d.tries || 0) + 1;
  if (d.tries >= 5) { d.locked = true; logEv_(d, { e: 'locked', i: d.i }); saveDoc_(d); throw new Error('Too many wrong codes. This link is locked: ask ' + d.by + ' to send it again'); }
  saveDoc_(d);
  throw new Error('That access code is not right (' + (5 - d.tries) + ' tries left)');
}

/** Who signed in person on the sender's phone before it was sent on (from the app). */
function inPersonList_(list) {
  if (!Array.isArray(list)) return [];
  return list.slice(0, MAX_SIGNERS).map(function (x) {
    const c = client_(x || {});
    const at = Number(x && x.at) || 0;
    return { nm: String(x && x.name || '').replace(/[\r\n<>"]/g, ' ').trim().slice(0, 80), at: at > 1.6e12 && at < Date.now() + 3600000 ? at : Date.now(), ip: c.ip, ua: c.ua };
  }).filter(function (x) { return x.nm; });
}

const UPLOAD_MAX_FILES = 6, UPLOAD_MAX_BYTES = 8 * 1024 * 1024, UPLOAD_MAX_TOTAL = 18 * 1024 * 1024;
const UPLOAD_TYPES = /^(application\/pdf|image\/(jpeg|png|heic|heif|webp|gif))$/;
/** Files a signer attached: emailed to the sender straight away (so nothing waits in this
 *  script), then attached to the finished copy. Refused whole if one breaks the limits. */
function takeUploads_(d, files) {
  if (!Array.isArray(files) || !files.length) return [];
  if (files.length > UPLOAD_MAX_FILES) throw new Error('At most ' + UPLOAD_MAX_FILES + ' files');
  let total = 0;
  const blobs = files.map(function (f, i) {
    const type = String(f && f.type || '').toLowerCase();
    if (!UPLOAD_TYPES.test(type)) throw new Error('Only PDFs and pictures can be attached');
    const bytes = Utilities.base64Decode(String(f.data || ''));
    if (!bytes.length) throw new Error('An attached file was empty');
    if (bytes.length > UPLOAD_MAX_BYTES) throw new Error('Each file must be under 8 MB');
    total += bytes.length;
    const name = String(f.name || ('file-' + (i + 1))).replace(/[\\/\r\n<>:"|?*]+/g, '-').slice(0, 120) || 'file-' + (i + 1);
    return Utilities.newBlob(bytes, type, name);
  });
  if (total > UPLOAD_MAX_TOTAL) throw new Error('The attached files must be under 18 MB together');
  return blobs;
}
function sendUploads_(d, who, blobs) {
  if (!blobs.length) return;
  const owner = d.owner || Session.getEffectiveUser().getEmail();
  const names = blobs.map(function (b) { return b.getName(); });
  const msg = GmailApp.createDraft(owner, 'Files from ' + who.name + ': ' + d.title,
    who.name + ' <' + who.email + '> attached ' + (blobs.length === 1 ? 'this file' : 'these ' + blobs.length + ' files') + ' while signing "' + d.title + '":\n' +
    names.map(function (n) { return '- ' + n; }).join('\n') + '\n\nThey also go with the finished copy. Other signers and people getting copies do not get them.',
    { attachments: blobs }).send();
  d.up = (d.up || []).concat([msg.getId()]);
  logEv_(d, { e: 'uploaded', i: d.i, reason: names.join(', ').slice(0, 160) });
}
function uploadBlobs_(d) {
  // Gmail takes 25 MB an email: files past 20 MB stay in the emails they came in.
  const out = []; let total = 0;
  (d.up || []).forEach(function (id) {
    try {
      const m = GmailApp.getMessageById(id);
      if (m) m.getAttachments().forEach(function (a) { const n = a.getSize(); if (total + n <= 20 * 1024 * 1024) { total += n; out.push(a.copyBlob()); } });
    } catch (e) { /* the email itself still has them */ }
  });
  return out;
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
  if (d.locked) throw new Error('Too many wrong codes. This link is locked: ask ' + d.by + ' to send it again');
  if (expired_(d)) {
    props.deleteProperty('K:' + key);
    d.status = 'expired'; logEv_(d, { e: 'expired', i: d.i }); saveDoc_(d);
    callback_(d, 'expired', { step: d.i + 1, of: d.s.length });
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
    if (d.status === 'out' && expired_(d)) {
      props.deleteProperty('K:' + d.key);
      d.status = 'expired'; logEv_(d, { e: 'expired', i: d.i }); saveDoc_(d);
      callback_(d, 'expired', { step: d.i + 1, of: d.s.length });
    } else if (d.status !== 'out' && Date.now() - (d.last || d.at) > KEEP_DONE_DAYS * 86400000) {
      props.deleteProperty(k);
      props.deleteProperty('F:' + k.slice(2));
    }
  });
}

/** Emails the signer whose turn it is their link and the PDF as it stands. */
function askSigner_(d, bytes, reminder) {
  const who = d.s[d.i];
  const link = signLink_(d);
  const W = function (k, v) { return w_(d, k, v); };
  const subject = (d.t ? 'TEST: ' : '') + W(reminder ? 'remind' : 'please') + d.title;
  const lasts = d.exp ? W('until', { date: dateWords_(d, d.exp) }) : W('once', { days: ROUTE_DAYS });
  const plain = W('hello', { n: who.name }) + '\n\n' + d.by + ' ' + W(reminder ? 'waits' : 'asks') + ' "' + d.title + '"\n\n' +
    W('plainSign') + '\n' + link + '\n\n' + W('how') + (who.ch ? '\n\n' + W('code', { by: d.by }) : '') + (who.ve ? '\n\n' + W('verify') : '') + '\n\n' + lasts;
  const esc = function (t) { return String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); };
  // A clear button in Quick Sign's own blue, the person and the document above it, and the
  // address only as a small line under it (2026-12-28, his words: "should be like a button ...
  // that looks like you were supposed to press it and it doesn't look creepy like a virus").
  const html = '<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.5;color:#1f2937">' +
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;border:1px solid #e2e8f0;border-radius:12px;border-collapse:separate;overflow:hidden">' +
    headerHtml_(d) +
    '<tr><td style="padding:22px">' +
    '<p style="margin:0 0 6px">' + esc(W('hello', { n: who.name })) + '</p>' +
    '<p style="margin:0 0 14px"><b>' + esc(d.by) + '</b> ' + esc(W(reminder ? 'waits' : 'asks')) + '</p>' +
    '<div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;padding:12px 14px;margin:0 0 18px;font-weight:bold;font-size:16px;color:#0f172a">' + esc(d.title) + '</div>' +
    '<table role="presentation" cellpadding="0" cellspacing="0"><tr><td style="border-radius:10px;background:#1d4ed8">' +
    '<a href="' + esc(link) + '" style="display:inline-block;padding:14px 30px;color:#ffffff;text-decoration:none;font-weight:bold;font-size:17px;border-radius:10px;background:#1d4ed8">' + esc(W('button')) + '</a>' +
    '</td></tr></table>' +
    '<p style="margin:16px 0 0;color:#475569;font-size:14px">' + esc(W('how')) + '</p>' +
    (who.ch ? '<p style="margin:12px 0 0"><b>' + esc(W('code', { by: d.by })) + '</b></p>' : '') +
    (who.ve ? '<p style="margin:12px 0 0"><b>' + esc(W('verify')) + '</b></p>' : '') +
    '<p style="margin:16px 0 0;color:#94a3b8;font-size:12px">' + esc(lasts) + ' ' + esc(W('copy')) + '<br><span style="word-break:break-all;color:#64748b">' + esc(link) + '</span></p>' +
    '</td></tr></table></div>';
  const blob = Utilities.newBlob(bytes, 'application/pdf', d.n);
  const sent = GmailApp.createDraft(who.email, subject, plain, mailOpts_(d, { htmlBody: html, attachments: [blob] })).send();
  d.m = sent.getId();
  d.sentAt = Date.now();
  logEv_(d, { e: reminder ? 'reminded' : 'sent', i: d.i, h: sha_(bytes) });
  textSigner_(d, link, reminder);
  return d.m;
}

/* ----- the words of the emails a signer gets, in their language (v16) ----- */
const MAIL_WORDS = {
  en: { please: 'Please sign: ', remind: 'Reminder: please sign: ', hello: 'Hello {n},', asks: 'asks you to sign:', waits: 'is still waiting for you to sign:',
    button: 'Review and sign', plainSign: 'Sign it here (it opens in your browser, no account needed):',
    how: 'It opens in your browser. No account or app needed. It takes you to each place you need to sign, and the signed copy goes back by itself. The PDF is attached so you can read it first. If you do not want to sign, you can decline there.',
    code: 'You will need the access code {by} gave you to open it.', verify: 'To open it, you will confirm your email with a code we send to this address.',
    once: 'This link is only for you and works once, for {days} days.', until: 'This link is only for you and works once, until {date}.',
    copy: 'If the button does not open, copy this address into your browser:',
    codeSubject: 'Your code: {c}', codeBody: 'Your code to open "{t}" from {by} is {c}. It works for 10 minutes. If you did not ask for it, you can ignore this email.',
    cancelled: 'Cancelled: ', cancelBody: '{by} cancelled the request to sign "{t}". You do not need to do anything, and the link no longer works.',
    passed: '{from} asked you to sign "{t}" in their place.' + ' ' },
  es: { please: 'Firme por favor: ', remind: 'Recordatorio, firme por favor: ', hello: 'Hola {n}:', asks: 'le pide que firme:', waits: 'sigue esperando su firma en:',
    button: 'Revisar y firmar', plainSign: 'Fírmelo aquí (se abre en su navegador, sin crear una cuenta):',
    how: 'Se abre en su navegador. No necesita cuenta ni aplicación. Le lleva a cada lugar donde debe firmar, y la copia firmada se devuelve sola. El PDF va adjunto para que lo lea antes. Si no quiere firmar, allí puede rechazarlo.',
    code: 'Necesitará el código de acceso que le dio {by} para abrirlo.', verify: 'Para abrirlo, confirmará su correo con un código que le enviaremos a esta dirección.',
    once: 'Este enlace es solo para usted y sirve una vez, durante {days} días.', until: 'Este enlace es solo para usted y sirve una vez, hasta el {date}.',
    copy: 'Si el botón no se abre, copie esta dirección en su navegador:',
    codeSubject: 'Su código: {c}', codeBody: 'Su código para abrir "{t}" de {by} es {c}. Sirve durante 10 minutos. Si usted no lo pidió, puede ignorar este correo.',
    cancelled: 'Cancelado: ', cancelBody: '{by} canceló la solicitud de firma de "{t}". No tiene que hacer nada y el enlace ya no funciona.',
    passed: '{from} le pidió que firme "{t}" en su lugar.' + ' ' },
  pt: { please: 'Por favor, assine: ', remind: 'Lembrete, por favor assine: ', hello: 'Olá {n},', asks: 'pede que você assine:', waits: 'ainda aguarda a sua assinatura em:',
    button: 'Revisar e assinar', plainSign: 'Assine aqui (abre no seu navegador, sem criar conta):',
    how: 'Abre no seu navegador. Não precisa de conta nem de aplicativo. Leva você a cada lugar onde deve assinar, e a cópia assinada volta sozinha. O PDF está anexado para você ler antes. Se não quiser assinar, pode recusar lá.',
    code: 'Você precisará do código de acesso que {by} lhe deu para abrir.', verify: 'Para abrir, você confirmará o seu e-mail com um código que enviaremos para este endereço.',
    once: 'Este link é só para você e funciona uma vez, por {days} dias.', until: 'Este link é só para você e funciona uma vez, até {date}.',
    copy: 'Se o botão não abrir, copie este endereço no seu navegador:',
    codeSubject: 'Seu código: {c}', codeBody: 'Seu código para abrir "{t}" de {by} é {c}. Funciona por 10 minutos. Se você não pediu, pode ignorar este e-mail.',
    cancelled: 'Cancelado: ', cancelBody: '{by} cancelou o pedido de assinatura de "{t}". Você não precisa fazer nada e o link não funciona mais.',
    passed: '{from} pediu que você assine "{t}" no lugar dele(a).' + ' ' }
};
function w_(d, k, v) {
  const who = d.s && d.s[d.i];
  const L = MAIL_WORDS[(who && who.ln) || d.ln] || MAIL_WORDS.en;
  let s = L[k] != null ? L[k] : MAIL_WORDS.en[k];
  Object.keys(v || {}).forEach(function (x) { s = s.split('{' + x + '}').join(String(v[x])); });
  return s;
}
function dateWords_(d, ms) {
  let tz = 'UTC';
  try { tz = Session.getScriptTimeZone() || 'UTC'; } catch (e) { /* UTC */ }
  const who = d.s && d.s[d.i];
  return Utilities.formatDate(new Date(ms), tz, ((who && who.ln) || d.ln) && ((who && who.ln) || d.ln) !== 'en' ? 'dd/MM/yyyy' : 'MMM d, yyyy');
}
// The sender's look (v16): their logo over the email, their name as the sender, replies to the
// address they chose. Set for every email in Settings (brand), or per request.
function headerHtml_(d) {
  const esc = function (t) { return String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); };
  if (d && d.lg) return '<tr><td style="background:#ffffff;padding:16px 22px;border-bottom:1px solid #e2e8f0"><img src="' + esc(d.lg) + '" alt="' + esc(d.by || '') + '" style="max-height:44px;max-width:220px;display:block"></td></tr>';
  return '<tr><td style="background:#1d4ed8;padding:14px 22px;color:#ffffff;font-size:13px;font-weight:bold;letter-spacing:1px">QUICK SIGN</td></tr>';
}
function mailOpts_(d, extra) {
  const o = Object.assign({}, extra || {});
  if (d && d.rt) o.replyTo = d.rt;
  if (d && d.by && !/@/.test(d.by)) o.name = d.by;
  return o;
}
function brandOf_() {
  const props = PropertiesService.getScriptProperties();
  return { logo: props.getProperty('LOGO_URL') || '', replyTo: props.getProperty('REPLY_TO') || '' };
}
/** Settings: the logo and reply-to address every email uses unless a request says otherwise. */
function brand_(body) {
  const props = PropertiesService.getScriptProperties();
  const logo = String(body.logo || '').trim(), rt = String(body.replyTo || '').trim();
  if (logo && (!/^https:\/\/[^\s"<>]+$/.test(logo) || logo.length > 300)) throw new Error('The logo must be an https address of a picture');
  if (rt && !/^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/.test(rt)) throw new Error('The reply-to is not an email address');
  if (logo) props.setProperty('LOGO_URL', logo); else props.deleteProperty('LOGO_URL');
  if (rt) props.setProperty('REPLY_TO', rt); else props.deleteProperty('REPLY_TO');
  return { brand: brandOf_() };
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
// v13: the body is signed, never the secret sent along: X-QuickSign-Signature: t=<unix
// seconds>,v1=<hex HMAC-SHA256(secret, t + "." + body)>. The receiver checks it against the
// raw body and refuses an old t. One try; status is the record when one is missed.
function callback_(d, event, extra) {
  if (!d.cb || !d.cb.url) return;
  try {
    const raw = JSON.stringify(Object.assign({ ref: d.ref, event: event, title: d.title, status: d.status, at: Date.now(), tag: d.cb.tag || '', test: !!d.t }, d.pub ? { publicLink: d.pub } : {}, extra || {}));
    const headers = {};
    if (d.cb.secret) {
      const t = Math.floor(Date.now() / 1000);
      headers['X-QuickSign-Signature'] = 't=' + t + ',v1=' + hmacHex_(d.cb.secret, t + '.' + raw);
    }
    UrlFetchApp.fetch(d.cb.url, { method: 'post', contentType: 'application/json', payload: raw, headers: headers, muteHttpExceptions: true });
  } catch (e) { /* the emails are the record either way */ }
}
function hmacHex_(secret, text) {
  return hexOf_(u8_(Utilities.computeHmacSha256Signature(Utilities.newBlob(text).getBytes(), Utilities.newBlob(secret).getBytes())));
}
// Whose turn it is now, as a caller sees it: never the access code or its fingerprint.
function turn_(d) {
  const who = d.s[d.i] || {};
  return { signer: { key: who.key, name: who.name, email: who.email }, step: d.i + 1, of: d.s.length, link: signLink_(d), needsCode: !!who.ch, needsEmailCode: !!who.ve };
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
    const opts = requestOptions_(body);
    checkEditableDates_(opts, next.map(function (x) { return x.key; }));
    const fields = fieldList_(body.fields, next.length, opts.g);
    const d = {
      ref: newKey_().slice(0, 24), o: body.id ? String(body.id) : '', base: linkBase_(body.url), n: String(body.name || 'signed.pdf').slice(0, 200),
      title: f ? cleanTitle_(f.msg.getSubject()) : cleanTitle_(String(body.title || '').replace(/\.pdf$/i, '')),
      by: String(body.by || '').replace(/[\r\n<>"]/g, ' ').trim().slice(0, 80) || owner || 'Quick Sign',
      owner: owner, s: next, i: 0, status: 'out', at: Date.now(), rem: 0, log: [], cb: cb, cc: copyList_(body.cc), t: body.test === true,
      fd: body.folder && body.folder.base ? { base: folderName_(body.folder.base), sub: body.folder.sub ? folderName_(body.folder.sub) : '', name: String(body.folder.name || '').replace(/[\\/]/g, '-').slice(0, 200) } : null
    };
    applyOptions_(d, opts);
    const c = client_(body);
    logEv_(d, { e: 'started', ip: c.ip, ua: c.ua, from: f ? addressOf_(f.msg.getReplyTo() || f.msg.getFrom()) : '' });
    inPersonList_(body.inPerson).forEach(function (x) { logEv_(d, { e: 'inperson', nm: x.nm, ip: x.ip, ua: x.ua }); d.log[d.log.length - 1].at = x.at; });
    d.key = newKey_();
    saveFields_(d.ref, fields);
    askSigner_(d, bytes, false);
    d.reminders = ensureReminders_();
    saveDoc_(d);
    PropertiesService.getScriptProperties().setProperty('K:' + d.key, d.ref);
    if (sendKey) cache.put(sendKey, d.ref, 21600);
    if (f) {
      f.msg.getThread().addLabel(doneLabel_());
      markDone_(String(body.id));
    }
    callback_(d, 'sent', turn_(d));
    return Object.assign({ ref: d.ref, to: next[0].email, name: next[0].name, waiting: next.length, reminders: d.reminders, up: true, fields: fields.length, test: d.t }, turn_(d));
  } finally {
    lock.releaseLock();
  }
}

// The record as a signer's page and the certificate need it: who, and when, never keys.
function holderAt_(d, i, at) {
  const x = d.s[i] || {};
  const was = x.was || [];
  for (let k = 0; k < was.length; k++) if (at <= was[k].at) return was[k];
  return x;
}
function publicLog_(d) {
  return d.log.map(function (x) {
    const who = x.i === undefined ? { name: d.by, email: d.owner } : holderAt_(d, x.i, x.at);
    const copy = x.e === 'copied' || x.e === 'notcopied' || x.e === 'inperson';
    return { e: x.e, at: x.at, name: copy ? x.nm || '' : who.name || '', email: copy ? x.to || '' : who.email || '', ip: x.ip || '', ua: x.ua || '', h: x.h || '', reason: x.reason || '' };
  });
}

/** A signer's link opened: the PDF as it stands, whose turn it is, and the record so far. */
function signerGet_(key, p) {
  const d = docByKey_(key);
  // An access code first: nothing of the document is shown until it is right.
  if (!checkCode_(d, p.code)) return { needCode: true, by: d.by, title: d.title, step: d.i + 1, of: d.s.length, lang: langOf_(d) };
  // Then the email code (v16), sent by itself the first time the link is opened.
  if (!verified_(d, p.vt)) {
    const sent = sendCodeIfNone_(d);
    return { needEmailCode: true, to: maskEmail_(d.s[d.i].email), sent: sent, by: d.by, title: d.title, step: d.i + 1, of: d.s.length, lang: langOf_(d) };
  }
  const c = client_(p);
  if (!d.log.some(function (x) { return x.e === 'opened' && x.i === d.i; })) {
    logEv_(d, { e: 'opened', i: d.i, ip: c.ip, ua: c.ua });
    saveDoc_(d);
    callback_(d, 'opened', { signer: { key: d.s[d.i].key, name: d.s[d.i].name, email: d.s[d.i].email }, step: d.i + 1, of: d.s.length });
  }
  const agreed = d.log.filter(function (x) { return x.e === 'consented' && x.i === d.i; }).pop();
  return {
    ref: d.ref, name: d.n, title: d.title, by: d.by,
    signer: { key: d.s[d.i].key, name: d.s[d.i].name, email: d.s[d.i].email }, step: d.i + 1, of: d.s.length,
    signers: d.s.map(function (x) { return { key: x.key, name: x.name }; }),
    seal: d.i + 1 >= d.s.length && !PropertiesService.getScriptProperties().getProperty('SEAL_OFF'),
    ask: d.s[d.i].ask || '',
    up: true,                       // this script takes files with the signed copy (v10)
    tz: (function () { try { return Session.getScriptTimeZone() || 'UTC'; } catch (e) { return 'UTC'; } })(), // the certificate page uses the email's time zone (v11)
    log: publicLog_(d),
    fields: loadFields_(d.ref),     // placed by position (v13)
    groups: d.g || [],              // checkbox groups (v16)
    redirect: d.rd ? { done: d.rd.d || '', declined: d.rd.x || '' } : null,
    reassign: !!d.ra,
    lang: langOf_(d),
    dateEditable: (d.ed || []).indexOf(d.s[d.i].key) >= 0, // v17: this signer may change their dates
    now: Date.now(),                // for a signing date the device's clock cannot change
    expires: d.exp || (d.sentAt + ROUTE_DAYS * 86400000),
    test: !!d.t,                    // a test document (v13)
    cons: true,                     // asks the signer to agree to sign electronically (v13)
    agreed: agreed ? agreed.at : 0,
    data: Utilities.base64Encode(currentPdf_(d))
  };
}

/* ----- the certificate of completion (2026-12-27, his words: "make this look like a real
   certificate, not a bunch of code text") ----- */
// The signing record laid out as a certificate: an HTML email (and a plain-text copy for
// mail apps that show only text). Times in this script's time zone; each device named
// ("Chrome 131 on Android 14"), never the raw browser string; a permission Google has not
// given yet is said in words, with where to fix it.

function deviceOf_(ua) {
  const u = String(ua || '');
  let m;
  const br = (m = u.match(/Edg\/(\d+)/)) ? 'Edge ' + m[1] : (m = u.match(/Chrome\/(\d+)/)) ? 'Chrome ' + m[1] : (m = u.match(/Firefox\/(\d+)/)) ? 'Firefox ' + m[1] : (m = u.match(/Version\/(\d+)[^ ]* .*Safari/)) ? 'Safari ' + m[1] : '';
  const os = (m = u.match(/Android ([\d.]+)/)) ? 'Android ' + m[1] : (m = u.match(/(?:iPhone|CPU) OS ([\d_]+)/)) ? 'iOS ' + m[1].replace(/_/g, '.') : /Windows NT/.test(u) ? 'Windows' : /Mac OS X/.test(u) ? 'macOS' : /CrOS/.test(u) ? 'ChromeOS' : /Linux/.test(u) ? 'Linux' : '';
  return [br, os].filter(Boolean).join(' on ') || (u ? u.slice(0, 40) : '');
}

const PERMISSION_FIX = 'Google has not given your Gmail script permission for this yet: in Quick Sign, Settings, Gmail Inbox, tap Allow (one time)';
function friendlyReason_(r) {
  const s = String(r || '');
  return /permission/i.test(s) ? PERMISSION_FIX : s;
}

/** Whether Google still needs the owner's OK for something the code uses, and the page to give it. */
function authState_() {
  try {
    const info = ScriptApp.getAuthorizationInfo(ScriptApp.AuthMode.FULL);
    if (info.getAuthorizationStatus() === ScriptApp.AuthorizationStatus.REQUIRED) return { need: true, url: String(info.getAuthorizationUrl() || '') };
    return { need: false };
  } catch (e) { return null; }
}

function holderAfter_(x, w) {
  const was = x.was || [];
  const k = was.indexOf(w);
  const next = k >= 0 && k + 1 < was.length ? was[k + 1] : x;
  return next.name + (next.email ? ' <' + next.email + '>' : '');
}
function certificate_(d, finalHash) {
  let tz = 'UTC';
  try { tz = Session.getScriptTimeZone() || 'UTC'; } catch (e) { /* UTC */ }
  const when = function (ms) { return ms ? Utilities.formatDate(new Date(ms), tz, 'MMM d, yyyy, h:mm:ss a z') : ''; };
  const log = d.log || [];
  const first = function (f) { for (let i = 0; i < log.length; i++) if (f(log[i])) return log[i]; return null; };
  const last = function (f) { for (let i = log.length - 1; i >= 0; i--) if (f(log[i])) return log[i]; return null; };
  const seen = function (e) { return [e.ip ? 'IP ' + e.ip : '', deviceOf_(e.ua)].filter(Boolean); };
  const started = first(function (e) { return e.e === 'started'; });
  const done = last(function (e) { return e.e === 'completed'; });
  const declined = last(function (e) { return e.e === 'declined'; });
  const ended = last(function (e) { return e.e === 'void' || e.e === 'expired'; });
  const waiting = d.s[d.i] || {};
  const status = d.status === 'done' ? { word: 'Completed', at: done && done.at, tone: 'ok' }
    : d.status === 'declined' ? { word: 'Declined by ' + ((d.s[declined ? declined.i : d.i] || {}).name || 'a signer'), at: declined && declined.at, tone: 'no' }
    : d.status === 'void' ? { word: 'Cancelled', at: ended && ended.at, tone: 'no' }
    : d.status === 'expired' ? { word: 'Expired', at: ended && ended.at, tone: 'no' }
    : { word: 'Waiting for ' + (waiting.name || 'a signer'), at: 0, tone: 'wait' };

  const parties = [];
  if (started) parties.push({ role: 'Sent by', name: d.by, email: d.owner || started.email || '', state: '', rows: [{ what: 'Sent it for signing', at: started.at, more: seen(started) }] });
  log.filter(function (e) { return e.e === 'inperson'; }).forEach(function (e) {
    parties.push({ role: 'Signed in person', name: e.nm || '', email: '', state: 'Signed', rows: [{ what: "Signed on the sender's phone", at: e.at, more: seen(e) }] });
  });
  d.s.forEach(function (x, i) {
    // Anyone who passed this turn on (v16) gets their own card, with what they did before.
    let from = 0;
    (x.was || []).forEach(function (w) {
      const theirs = log.filter(function (e) { return e.i === i && e.at >= from && e.at <= w.at && e.e !== 'reassigned'; });
      const pk = function (k) { const l = theirs.filter(function (e) { return e.e === k; }); return l.length ? l[0] : null; };
      const rows = [];
      const sent = pk('sent'), opened = pk('opened'), ver = pk('verified');
      if (sent) rows.push({ what: 'Sent the link', at: sent.at, more: [] });
      if (opened) rows.push({ what: 'Opened', at: opened.at, more: seen(opened) });
      if (ver) rows.push({ what: 'Confirmed their email with a code', at: ver.at, more: seen(ver) });
      rows.push({ what: 'Passed it to ' + (holderAfter_(x, w) || 'someone else'), at: w.at, more: w.reason ? ['"' + w.reason + '"'] : [] });
      parties.push({ role: 'Signer ' + (i + 1) + ' (passed on)', name: w.name, email: w.email, state: 'Passed on', rows: rows });
      from = w.at;
    });
    const mine = log.filter(function (e) { return e.i === i && e.at >= from && e.e !== 'reassigned'; });
    const pick = function (k, fromEnd) { const l = mine.filter(function (e) { return e.e === k; }); return l.length ? l[fromEnd ? l.length - 1 : 0] : null; };
    const sent = pick('sent'), opened = pick('opened'), verified = pick('verified'), agreed = pick('consented'), signed = pick('signed', true), dec = pick('declined', true), up = pick('uploaded', true);
    const rem = mine.filter(function (e) { return e.e === 'reminded'; });
    const text = last(function (e) { return e.i === i && (e.e === 'texted' || e.e === 'nottexted'); });
    const rows = [];
    if (sent) rows.push({ what: 'Sent the link', at: sent.at, more: text ? [text.e === 'texted' ? 'also texted' + (x.p ? ' to the number ending ' + x.p.slice(-4) : '') : 'not texted: ' + friendlyReason_(text.reason)] : [] });
    if (rem.length) rows.push({ what: 'Reminded', at: rem[rem.length - 1].at, more: rem.length > 1 ? [rem.length + ' times'] : [] });
    if (opened) rows.push({ what: 'Opened', at: opened.at, more: seen(opened) });
    if (verified) rows.push({ what: 'Confirmed their email with a code', at: verified.at, more: seen(verified) });
    if (agreed) rows.push({ what: 'Agreed to sign electronically', at: agreed.at, more: seen(agreed) });
    if (up) rows.push({ what: 'Attached files', at: up.at, more: [up.reason || ''] });
    if (signed) rows.push({ what: 'Signed', at: signed.at, more: seen(signed) });
    if (dec) rows.push({ what: 'Declined', at: dec.at, more: (dec.reason ? ['"' + dec.reason + '"'] : []).concat(seen(dec)) });
    const state = signed ? 'Signed' : dec ? 'Declined' : d.status === 'out' && i === d.i ? (opened ? 'Opened, not signed yet' : 'Waiting to sign') : i > d.i ? 'Not sent yet' : 'Did not sign';
    parties.push({ role: 'Signer ' + (i + 1), name: x.name, email: x.email, state: state, rows: rows });
  });

  const facts = [['Document', d.title], ['Status', status.word + (status.at ? ', ' + when(status.at) : '')], ['Reference', d.ref]];
  if (d.t) facts.push(['Test', 'A test document: not a real agreement.']);
  if (d.pub) facts.push(['Started from', 'A public signing link: the first signer gave their own name and email, and confirmed the email with a code.']);
  if (d.exp) facts.push(['Expires', when(d.exp)]);
  if (started) facts.splice(2, 0, ['Sent', when(started.at)]);
  const firstSent = first(function (e) { return e.e === 'sent' && e.h; });
  const prints = [];
  if (firstSent) prints.push(['Original document', firstSent.h]);
  if (finalHash) prints.push(['Finished document', finalHash]);
  const notes = [];
  const sealed = last(function (e) { return e.e === 'sealed'; }), notsealed = last(function (e) { return e.e === 'notsealed'; });
  if (sealed) notes.push(['Tamper seal', 'Sealed with a digital signature over the whole file. Adobe Reader shows any change made after this.']);
  else if (notsealed) notes.push(['Tamper seal', 'Not sealed: ' + friendlyReason_(notsealed.reason)]);
  const filed = last(function (e) { return e.e === 'filed' || e.e === 'notfiled'; });
  if (filed) notes.push(['Google Drive', filed.e === 'filed' ? 'Saved to ' + filed.path : 'Not saved: ' + friendlyReason_(filed.reason)]);
  if ((d.cc || []).length) notes.push(['Copies to', d.cc.map(function (c) {
    const got = last(function (e) { return (e.e === 'copied' || e.e === 'notcopied') && e.to === c.email; });
    return (c.name && c.name !== c.email ? c.name + ' <' + c.email + '>' : c.email) + (got ? (got.e === 'copied' ? ' (sent)' : ' (not sent: ' + friendlyReason_(got.reason) + ')') : '');
  }).join(', ')]);
  const permission = log.some(function (e) { return /permission/i.test(String(e.reason || '')); });
  const auth = permission ? authState_() : null;
  const foot = 'Times are in ' + tz + ', by Google\'s clock. IP addresses were looked up by each signer\'s own browser. ' +
    'Fingerprints are SHA-256: any change to a file changes its fingerprint. Made by Quick Sign.';

  // Plain text, for mail apps that show only text.
  const t = [d.t ? 'CERTIFICATE OF COMPLETION (TEST)' : 'CERTIFICATE OF COMPLETION', ''];
  facts.forEach(function (f) { t.push(f[0] + ': ' + f[1]); });
  parties.forEach(function (pt) {
    t.push('', pt.role + ': ' + pt.name + (pt.email ? ' <' + pt.email + '>' : '') + (pt.state ? ' (' + pt.state + ')' : ''));
    pt.rows.forEach(function (r) { t.push('  ' + r.what + ': ' + when(r.at) + (r.more.length ? ' · ' + r.more.join(' · ') : '')); });
  });
  if (prints.length) { t.push('', 'Fingerprints (SHA-256)'); prints.forEach(function (x) { t.push('  ' + x[0] + ': ' + x[1]); }); }
  if (notes.length) { t.push(''); notes.forEach(function (x) { t.push(x[0] + ': ' + x[1]); }); }
  if (auth && auth.need && auth.url) t.push('', 'Give the permission now: ' + auth.url);
  t.push('', foot);

  // HTML, laid out for phones (one column, 600 px at most) and readable on a computer.
  const esc = function (v) { return String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); };
  const tone = { ok: ['#dcfce7', '#166534'], no: ['#fee2e2', '#991b1b'], wait: ['#fef3c7', '#92400e'] };
  const badge = function (word, k) { const c = tone[k] || tone.wait; return '<span style="display:inline-block;background:' + c[0] + ';color:' + c[1] + ';font-size:12px;font-weight:bold;padding:3px 10px;border-radius:999px">' + esc(word) + '</span>'; };
  const stateTone = function (s) { return s === 'Signed' ? 'ok' : s === 'Declined' || s === 'Did not sign' ? 'no' : 'wait'; };
  const label = 'padding:6px 12px 6px 0;color:#64748b;font-size:13px;vertical-align:top;white-space:nowrap';
  const value = 'padding:6px 0;color:#0f172a;font-size:14px;vertical-align:top';
  const h = [];
  h.push('<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;border:1px solid #e2e8f0;border-radius:12px;border-collapse:separate;overflow:hidden;font-family:Arial,Helvetica,sans-serif;background:#ffffff">');
  h.push('<tr><td style="background:#1e3a8a;padding:22px 24px;color:#ffffff"><div style="font-size:11px;letter-spacing:2px;text-transform:uppercase;color:#c7d2fe">Quick Sign</div>' +
    '<div style="font-size:22px;font-weight:bold;margin-top:4px">Certificate of completion' + (d.t ? ' (test)' : '') + '</div></td></tr>');
  h.push('<tr><td style="padding:18px 24px 6px">' + badge(status.word, status.tone) + '<table role="presentation" cellpadding="0" cellspacing="0" style="margin-top:10px;border-collapse:collapse">');
  facts.forEach(function (f) { h.push('<tr><td style="' + label + '">' + esc(f[0]) + '</td><td style="' + value + (f[0] === 'Document' ? ';font-weight:bold' : '') + '">' + esc(f[1]) + '</td></tr>'); });
  h.push('</table></td></tr>');
  h.push('<tr><td style="padding:10px 24px 4px"><div style="font-size:12px;letter-spacing:1px;text-transform:uppercase;color:#64748b;font-weight:bold;margin-bottom:8px">Signatures</div>');
  parties.forEach(function (pt) {
    h.push('<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #e2e8f0;border-radius:10px;border-collapse:separate;margin:0 0 10px"><tr><td style="padding:12px 14px">');
    h.push('<div style="font-size:11px;letter-spacing:1px;text-transform:uppercase;color:#64748b">' + esc(pt.role) + '</div>');
    h.push('<div style="font-size:16px;font-weight:bold;color:#0f172a;margin-top:2px">' + esc(pt.name) + (pt.state ? ' &nbsp;' + badge(pt.state, stateTone(pt.state)) : '') + '</div>');
    if (pt.email) h.push('<div style="font-size:13px;color:#475569">' + esc(pt.email) + '</div>');
    if (pt.rows.length) {
      h.push('<table role="presentation" cellpadding="0" cellspacing="0" style="margin-top:8px;border-collapse:collapse;width:100%">');
      pt.rows.forEach(function (r) {
        h.push('<tr><td style="' + label + ';width:110px">' + esc(r.what) + '</td><td style="' + value + '">' + esc(when(r.at)) +
          (r.more.length ? '<div style="font-size:12px;color:#64748b">' + r.more.map(esc).join(' &middot; ') + '</div>' : '') + '</td></tr>');
      });
      h.push('</table>');
    }
    h.push('</td></tr></table>');
  });
  h.push('</td></tr>');
  if (prints.length || notes.length) {
    h.push('<tr><td style="padding:6px 24px 4px"><table role="presentation" cellpadding="0" cellspacing="0" style="border-collapse:collapse;width:100%">');
    prints.forEach(function (x) {
      h.push('<tr><td style="' + label + '">' + esc(x[0]) + '<br><span style="font-size:11px">SHA-256</span></td><td style="' + value + ';font-family:Consolas,Menlo,monospace;font-size:11px;word-break:break-all;color:#334155">' + esc(x[1]) + '</td></tr>');
    });
    notes.forEach(function (x) { h.push('<tr><td style="' + label + '">' + esc(x[0]) + '</td><td style="' + value + '">' + esc(x[1]) + '</td></tr>'); });
    h.push('</table></td></tr>');
  }
  if (auth && auth.need && auth.url) {
    h.push('<tr><td style="padding:8px 24px"><a href="' + esc(auth.url) + '" style="display:inline-block;background:#2563eb;color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:8px;font-weight:bold;font-size:14px">Give the permission now</a></td></tr>');
  }
  h.push('<tr><td style="padding:12px 24px 18px;font-size:12px;line-height:1.5;color:#64748b;border-top:1px solid #f1f5f9">' + esc(foot) + '</td></tr></table>');
  return { text: t.join('\n'), html: h.join('') };
}

/** An email body: a few words, then the certificate. */
function certEmail_(intro, cert, d) {
  const esc = function (v) { return String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); };
  return {
    plain: intro + '\n\n' + cert.text,
    html: '<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.5;color:#1f2937">' +
      (d && d.lg ? '<p style="margin:0 0 14px"><img src="' + esc(d.lg) + '" alt="' + esc(d.by || '') + '" style="max-height:44px;max-width:220px"></p>' : '') +
      '<p style="margin:0 0 16px">' + esc(intro).replace(/\n/g, '<br>') + '</p>' + cert.html + '</div>'
  };
}

// The record as plain text (kept for callers that want it): the certificate's text copy.
function recordText_(d, finalHash) {
  return certificate_(d, finalHash).text;
}

/** A signer finished: the next signer's turn, or the finished PDF back on the original email. */
function signerDone_(body) {
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const key = String(body.t || '');
    const d = docByKey_(key);
    if (!checkCode_(d, body.code)) throw new Error('This document needs its access code');
    if (!verified_(d, body.vt)) throw new Error('Confirm your email with the code first');
    let bytes = pdfBytes_(body.pdf);
    const uploads = takeUploads_(d, body.files); // checked before the link is used up
    const props = PropertiesService.getScriptProperties();
    props.deleteProperty('K:' + key); // one use
    const who = d.s[d.i];
    sendUploads_(d, who, uploads);
    const c = client_(body);
    const h = sha_(bytes);
    logEv_(d, { e: 'signed', i: d.i, ip: c.ip, ua: c.ua, h: h });
    callback_(d, 'signed', { signer: { name: who.name, email: who.email, key: who.key }, sha256: h, step: d.i + 1, of: d.s.length });
    if (d.i + 1 < d.s.length) {
      d.i += 1; d.rem = 0;
      d.key = newKey_();
      askSigner_(d, bytes, false);
      saveDoc_(d);
      props.setProperty('K:' + d.key, d.ref);
      callback_(d, 'sent', turn_(d));
      return { next: d.s[d.i].name, by: d.by, signed: who.name, ref: d.ref, redirect: d.rd && d.rd.d || '' };
    }
    d.status = 'done';
    // The seal goes on the finished file before it is hashed, filed or sent.
    bytes = sealOrKeep_(d, bytes);
    const hDone = sha_(bytes);
    logEv_(d, { e: 'completed', h: hDone });
    const filed = fileFinal_(d, bytes);
    saveDoc_(d);
    const cert = certificate_(d, hDone);
    const blob = Utilities.newBlob(bytes, 'application/pdf', d.n);
    // One copy each, never two (his words, 2026-12-26: "only one though not 2 duplicates"):
    // the reply on the email it came in on (or, for a PDF from anywhere else, a copy to you),
    // then each signer whose address has not had one already.
    const owner = String(d.owner || Session.getEffectiveUser().getEmail() || '').toLowerCase();
    const had = {};
    had[owner] = true;
    const ups = uploadBlobs_(d);
    const upNote = ups.length ? '\n\nFiles the signers attached: ' + ups.map(function (b) { return b.getName(); }).join(', ') + '.' : '';
    const mine = certEmail_(FINAL_TEXT + upNote, cert, d);
    // Sent as a draft so the sent email is known (v14): fetch reads the finished copy from it
    // when a caller missed the completed callback. (reply() answers the original email.)
    if (d.o) {
      const f = find_(d.o);
      d.fm = f.msg.createDraftReply(mine.plain, { htmlBody: mine.html, attachments: [blob].concat(ups) }).send().getId();
      f.msg.getThread().addLabel(doneLabel_());
      had[addressOf_(f.msg.getReplyTo() || f.msg.getFrom())] = true;
    } else if (owner) {
      d.fm = GmailApp.createDraft(owner, (d.t ? 'TEST: ' : '') + 'Signed: ' + d.title, mine.plain, { htmlBody: mine.html, attachments: [blob.copyBlob().setName(d.n)].concat(ups) }).send().getId();
    }
    saveDoc_(d);
    d.s.forEach(function (x) {
      const a = addressOf_(x.email);
      if (had[a]) return;
      had[a] = true;
      try {
        const m = certEmail_('Everyone has signed "' + d.title + '". Your copy is attached.', cert, d);
        GmailApp.sendEmail(x.email, (d.t ? 'TEST: ' : '') + 'Signed: ' + d.title, m.plain, mailOpts_(d, { htmlBody: m.html, attachments: [blob.copyBlob().setName(d.n)] }));
      } catch (e) { /* the finished copy is on the original email either way */ }
    });
    (d.cc || []).forEach(function (x) {
      const a = addressOf_(x.email);
      if (had[a]) return;
      had[a] = true;
      try {
        const m = certEmail_('Hello ' + x.name + ',\n\nEveryone has signed "' + d.title + '". ' + d.by + ' asked for you to get a copy for your records; you do not need to sign anything. It is attached.', cert, d);
        GmailApp.sendEmail(x.email, (d.t ? 'TEST: ' : '') + 'Signed: ' + d.title, m.plain, mailOpts_(d, { htmlBody: m.html, attachments: [blob.copyBlob().setName(d.n)] }));
        logEv_(d, { e: 'copied', to: x.email, nm: x.name });
      } catch (e) { logEv_(d, { e: 'notcopied', to: x.email, nm: x.name, reason: String(e && e.message || e).slice(0, 120) }); }
    });
    if ((d.cc || []).length) saveDoc_(d);
    callback_(d, 'completed', { sha256: hDone, name: d.n, pdf: Utilities.base64Encode(bytes), record: publicLog_(d), certificate: certificate_(d, hDone).text });
    return { done: true, by: d.by, signed: who.name, ref: d.ref, redirect: d.rd && d.rd.d || '' };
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
    const file = f.createFile(Utilities.newBlob(bytes, 'application/pdf', name));
    try { d.fid = file.getId(); } catch (e) { /* the email has it too */ }
    const path = base.getName() + (d.fd.sub ? '/' + f.getName() : '') + '/' + name;
    logEv_(d, { e: 'filed', path: path });
    return path;
  } catch (e) {
    logEv_(d, { e: 'notfiled', reason: String(e && e.message || e).slice(0, 200) });
    return '';
  }
}

/** The signer agrees to sign electronically (v13): once, by their own link, on Google's clock,
 *  before they sign. In the record and the certificate as "Agreed to sign electronically". */
function signerConsent_(body) {
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const d = docByKey_(String(body.t || ''));
    if (!checkCode_(d, body.code)) throw new Error('This document needs its access code');
    if (!verified_(d, body.vt)) throw new Error('Confirm your email with the code first');
    const had = d.log.filter(function (x) { return x.e === 'consented' && x.i === d.i; }).pop();
    if (had) return { at: had.at };
    const c = client_(body);
    logEv_(d, { e: 'consented', i: d.i, ip: c.ip, ua: c.ua });
    const at = d.log[d.log.length - 1].at;
    saveDoc_(d);
    callback_(d, 'consented', { signer: { key: d.s[d.i].key, name: d.s[d.i].name, email: d.s[d.i].email } });
    return { at: at };
  } finally {
    lock.releaseLock();
  }
}

/* ----- a one-time code by email before the document opens (v16; never by text: that costs) ----- */
const CODE_MINUTES = 10, CODE_TRIES = 5, CODE_SENDS_PER_HOUR = 5;
function langOf_(d) { const who = d.s && d.s[d.i]; return (who && who.ln) || d.ln || ''; }
function maskEmail_(e) {
  const m = String(e || '').match(/^([^@]*)@(.*)$/);
  if (!m) return '';
  return m[1].slice(0, Math.min(2, m[1].length)) + '***@' + m[2];
}
function tokenHash_(v) { return sha_(Utilities.newBlob(String(v)).getBytes()); }
function verified_(d, vt) {
  const who = d.s[d.i];
  if (!who || !who.ve) return true;
  return !!(vt && who.vh && tokenHash_(vt) === who.vh);
}
// Sends a code unless one is still good; answers whether one went now.
function sendCodeIfNone_(d) {
  const c = d.ec;
  if (c && c.i === d.i && Date.now() - c.at < CODE_MINUTES * 60000 && (c.tries || 0) < CODE_TRIES) return false;
  sendCode_(d);
  return true;
}
function sendCode_(d) {
  const who = d.s[d.i];
  const now = Date.now();
  // Counted per signer, so a signer who asked often never blocks the next one.
  const win = who.cw && now - who.cw < 3600000 ? who.cw : now;
  const n = win === who.cw ? (who.cn || 0) : 0;
  if (n >= CODE_SENDS_PER_HOUR) throw new Error('Too many codes asked for. Try again in an hour');
  const code = String(parseInt(newKey_().slice(0, 8), 16) % 1000000);
  const six = ('000000' + code).slice(-6);
  const salt = newKey_().slice(0, 16);
  d.ec = { i: d.i, s: salt, h: codeHash_(salt, six), at: now, tries: 0 };
  who.cw = win; who.cn = n + 1;
  GmailApp.sendEmail(who.email, w_(d, 'codeSubject', { c: six }), w_(d, 'codeBody', { t: d.title, by: d.by, c: six }), mailOpts_(d));
  logEv_(d, { e: 'codesent', i: d.i });
  saveDoc_(d);
}
/** Send the code again (the signer asked). */
function signerCode_(body) {
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const d = docByKey_(String(body.t || ''));
    if (!checkCode_(d, body.code)) throw new Error('This document needs its access code');
    if (!d.s[d.i].ve) return { sent: false, to: '' };
    sendCode_(d);
    return { sent: true, to: maskEmail_(d.s[d.i].email) };
  } finally {
    lock.releaseLock();
  }
}
/** The code they got by email: right, and they get a key for this device (vt); five wrong tries
 *  and they must ask for a new code. */
function signerVerify_(body) {
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const d = docByKey_(String(body.t || ''));
    if (!checkCode_(d, body.code)) throw new Error('This document needs its access code');
    const who = d.s[d.i];
    if (!who.ve) return { vt: '' };
    const c = d.ec;
    if (!c || c.i !== d.i || Date.now() - c.at > CODE_MINUTES * 60000) throw new Error('That code has expired. Ask for a new one');
    if ((c.tries || 0) >= CODE_TRIES) throw new Error('Too many wrong codes. Ask for a new one');
    const typed = String(body.ecode || '').replace(/\D/g, '');
    if (codeHash_(c.s, typed) !== c.h) {
      c.tries = (c.tries || 0) + 1; saveDoc_(d);
      throw new Error('That code is not right (' + Math.max(0, CODE_TRIES - c.tries) + ' tries left)');
    }
    const vt = newKey_();
    who.vh = tokenHash_(vt);
    delete d.ec;
    const cl = client_(body);
    logEv_(d, { e: 'verified', i: d.i, ip: cl.ip, ua: cl.ua });
    saveDoc_(d);
    callback_(d, 'verified', { signer: { key: who.key, name: who.name, email: who.email } });
    return { vt: vt };
  } finally {
    lock.releaseLock();
  }
}

/** Someone else should sign in their place (v16), when the sender allowed it: the turn passes to
 *  the person they name, who gets their own link (the old one stops working). Who passed it on,
 *  to whom and why is in the record. An access code is not passed on. */
function signerReassign_(body) {
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const key = String(body.t || '');
    const d = docByKey_(key);
    if (!checkCode_(d, body.code)) throw new Error('This document needs its access code');
    if (!verified_(d, body.vt)) throw new Error('Confirm your email with the code first');
    if (!d.ra) throw new Error(d.by + ' did not allow passing this to someone else');
    const email = String(body.email || '').trim();
    if (!/^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/.test(email)) throw new Error('Not an email address: ' + email);
    const name = String(body.name || '').replace(/[\r\n<>"]/g, ' ').trim().slice(0, 80);
    if (!name) throw new Error('Their name is needed');
    const old = d.s[d.i];
    if (addressOf_(email) === addressOf_(old.email)) throw new Error('That is your own address');
    if ((old.was || []).length >= 3) throw new Error('This has been passed on too many times. Ask ' + d.by + ' to send it again');
    const reason = String(body.reason || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 300);
    const cl = client_(body);
    const props = PropertiesService.getScriptProperties();
    props.deleteProperty('K:' + key);
    const passed = { name: old.name, email: old.email, at: Date.now(), reason: reason };
    const now = { key: old.key, name: name, email: email, was: (old.was || []).concat([passed]) };
    if (old.ve) now.ve = 1;
    if (old.ln) now.ln = old.ln;
    if (old.ask) now.ask = old.ask;
    d.s[d.i] = now;
    delete d.ec; d.rem = 0;
    logEv_(d, { e: 'reassigned', i: d.i, ip: cl.ip, ua: cl.ua, reason: (passed.name + ' <' + passed.email + '> to ' + name + ' <' + email + '>' + (reason ? ': ' + reason : '')).slice(0, 300) });
    d.key = newKey_();
    askSigner_(d, currentPdf_(d), false);
    saveDoc_(d);
    props.setProperty('K:' + d.key, d.ref);
    callback_(d, 'reassigned', { from: { name: passed.name, email: passed.email }, to: { name: name, email: email }, reason: reason, step: d.i + 1, of: d.s.length });
    callback_(d, 'sent', turn_(d));
    return { to: maskEmail_(email), name: name, by: d.by };
  } finally {
    lock.releaseLock();
  }
}

/** A signer will not sign: the sender is told, with their reason, and the link is used up. */
function signerDecline_(body) {
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const key = String(body.t || '');
    const d = docByKey_(key);
    if (!checkCode_(d, body.code)) throw new Error('This document needs its access code');
    if (!verified_(d, body.vt)) throw new Error('Confirm your email with the code first');
    PropertiesService.getScriptProperties().deleteProperty('K:' + key);
    const who = d.s[d.i];
    const reason = String(body.reason || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 500);
    const c = client_(body);
    d.status = 'declined';
    logEv_(d, { e: 'declined', i: d.i, ip: c.ip, ua: c.ua, reason: reason });
    saveDoc_(d);
    const m = certEmail_(who.name + ' <' + who.email + '> declined to sign "' + d.title + '"' + (reason ? ': "' + reason + '"' : '.'), certificate_(d, ''), d);
    if (d.o) {
      try { find_(d.o).msg.reply(m.plain, { htmlBody: m.html }); } catch (e) { GmailApp.sendEmail(d.owner, 'Declined: ' + d.title, m.plain, { htmlBody: m.html }); }
    } else if (d.owner) {
      GmailApp.sendEmail(d.owner, 'Declined: ' + d.title, m.plain, { htmlBody: m.html });
    }
    callback_(d, 'declined', { signer: { name: who.name, email: who.email, key: who.key }, reason: reason });
    return { declined: true, by: d.by, redirect: d.rd && d.rd.x || '' };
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
      GmailApp.sendEmail(who.email, w_(d, 'cancelled') + d.title, w_(d, 'cancelBody', { by: d.by, t: d.title }), mailOpts_(d));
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
    signers: d.s.map(function (x, i) { return { key: x.key, name: x.name, email: x.email, state: st(i), signed: at(i, 'signed'), opened: at(i, 'opened'), consented: at(i, 'consented'), verified: at(i, 'verified'), texted: at(i, 'texted'), phone: x.p ? x.p.slice(-4) : '', passedFrom: (x.was || []).map(function (w) { return { name: w.name, email: w.email, at: w.at, reason: w.reason || '' }; }) }; }),
    reason: dec ? dec.reason || '' : '', reminded: d.log.filter(function (x) { return x.e === 'reminded'; }).length,
    reminders: d.reminders !== false,
    cc: (d.cc || []).map(function (x) { return { name: x.name, email: x.email }; }),
    locked: !!d.locked,
    test: !!d.t,
    expires: d.exp || (d.status === 'out' ? d.sentAt + ROUTE_DAYS * 86400000 : 0),
    publicLink: d.pub || ''
  };
}

/* ----- one public signing link (v16): anyone who opens it gets their own copy to sign ----- */
// The first signer is whoever opens the link: they give their name and email, confirm the email
// with a code, and sign their own copy; the signers after them (a landlord countersigning) are
// fixed. Each copy is an ordinary request. The PDF is kept in an email to you. Limits keep a
// stranger from making your Gmail send much: a number of copies a day, and one copy per address
// every 6 hours.
const PUBLIC_DAY_DEFAULT = 20, PUBLIC_DAY_MAX = 50;
function publish_(body) {
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    if (!Array.isArray(body.next) || !body.next.length || !body.next[0] || body.next[0].public !== true) throw new Error('next[0] must be { public: true }: the person who opens the link');
    const first = body.next[0];
    const rest = body.next.length > 1 ? signerList_(body.next.slice(1)).map(function (x, k) {
      if (!body.next[k + 1].key) x.key = 'signer' + (k + 2);
      return x;
    }) : [];
    const opts = requestOptions_(body);
    checkEditableDates_(opts, [String(first.key || '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 24) || 'signer1'].concat(rest.map(function (x) { return x.key; })));
    const fields = fieldList_(body.fields, rest.length + 1, opts.g);
    const bytes = pdfBytes_(body.pdf);
    const owner = String(Session.getEffectiveUser().getEmail() || '');
    const lim = body.perDay == null ? PUBLIC_DAY_DEFAULT : Number(body.perDay);
    if (!(lim >= 1 && lim <= PUBLIC_DAY_MAX && Math.floor(lim) === lim)) throw new Error('perDay is a whole number from 1 to ' + PUBLIC_DAY_MAX);
    const pid = newKey_().slice(0, 20);
    const P = {
      pid: pid, base: linkBase_(body.url), n: String(body.name || 'signed.pdf').slice(0, 200), title: cleanTitle_(String(body.title || '').replace(/\.pdf$/i, '')),
      by: String(body.by || '').replace(/[\r\n<>"]/g, ' ').trim().slice(0, 80) || owner || 'Quick Sign', owner: owner,
      pk: String(first.key || '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 24) || 'signer1',
      pask: String(first.ask || '').replace(/[\r\n<>]+/g, ' ').trim().slice(0, 200), pln: first.lang && LANGS[first.lang] ? first.lang : '',
      rest: rest, cc: copyList_(body.cc), t: body.test === true, o: opts, on: true, made: Date.now(), lim: lim, day: '', dn: 0, total: 0,
      cb: body.callback && /^https:\/\/[^\s]+$/.test(String(body.callback.url || '')) ? { url: String(body.callback.url).slice(0, 300), secret: String(body.callback.secret || '').slice(0, 200), tag: String(body.callback.tag || '').slice(0, 100) } : null,
      fd: body.folder && body.folder.base ? { base: folderName_(body.folder.base), sub: body.folder.sub ? folderName_(body.folder.sub) : '', name: String(body.folder.name || '').replace(/[\\/]/g, '-').slice(0, 200) } : null
    };
    const link = APP_URL + '#public=' + P.base + '~' + pid;
    P.pm = GmailApp.createDraft(owner, 'Quick Sign public link: ' + P.title,
      'Anyone who opens this link gets their own copy of "' + P.title + '" to sign:\n' + link + '\n\nUp to ' + lim + ' copies a day. Keep this email: the PDF attached is the one each copy starts from. Turn the link off in Quick Sign (or with unpublish).',
      { attachments: [Utilities.newBlob(bytes, 'application/pdf', P.n)] }).send().getId();
    const raw = JSON.stringify(P);
    if (raw.length > 8800) throw new Error('Too much to keep for one public link: fewer signers after the first, or a shorter title');
    PropertiesService.getScriptProperties().setProperty('P:' + pid, raw);
    if (fields.length) {
      const fr = JSON.stringify(fields);
      if (fr.length > 8800) throw new Error('Too many fields to keep (' + fields.length + ')');
      PropertiesService.getScriptProperties().setProperty('F:P' + pid, fr);
    }
    return { pid: pid, link: link, perDay: lim };
  } finally {
    lock.releaseLock();
  }
}
function loadPublic_(pid) {
  if (!/^[a-f0-9]{20}$/.test(String(pid || ''))) throw new Error('This link is not valid');
  const raw = PropertiesService.getScriptProperties().getProperty('P:' + pid);
  if (!raw) throw new Error('This link is not valid');
  return JSON.parse(raw);
}
function publicGet_(pid) {
  const P = loadPublic_(pid);
  if (!P.on) throw new Error(P.by + ' turned this link off');
  return { title: P.title, by: P.by, lang: P.pln || (P.o && P.o.ln) || '', test: !!P.t };
}
/** Someone opened the link and gave their name and email: their own copy, sent to them, with
 *  their email to confirm by code before it opens. */
function publicStart_(body) {
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const P = loadPublic_(body.p);
    if (!P.on) throw new Error(P.by + ' turned this link off');
    const name = String(body.name || '').replace(/[\r\n<>"]/g, ' ').trim().slice(0, 80);
    const email = String(body.email || '').trim();
    if (!name) throw new Error('Your name is needed');
    if (!/^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/.test(email)) throw new Error('That is not an email address');
    const cache = CacheService.getScriptCache();
    const onceKey = 'pub:' + P.pid + ':' + addressOf_(email);
    if (cache.get(onceKey)) throw new Error('A copy was sent to this address in the last few hours. Look for the email from ' + P.by);
    const today = Utilities.formatDate(new Date(), 'UTC', 'yyyy-MM-dd');
    if (P.day !== today) { P.day = today; P.dn = 0; }
    if (P.dn >= P.lim) throw new Error('This link has reached its limit for today. Try again tomorrow');
    forgetOld_();
    const msg = GmailApp.getMessageById(P.pm);
    const att = msg && pdfs_(msg)[0];
    if (!att) throw new Error('The document for this link is no longer available');
    const bytes = att.getBytes();
    const first = { key: P.pk, name: name, email: email, ve: 1 };
    if (P.pask) first.ask = P.pask;
    if (P.pln) first.ln = P.pln;
    const d = {
      ref: newKey_().slice(0, 24), o: '', base: P.base, n: P.n, title: P.title, by: P.by, owner: P.owner,
      s: [first].concat(JSON.parse(JSON.stringify(P.rest || []))), i: 0, status: 'out', at: Date.now(), rem: 0, log: [], cb: P.cb, cc: P.cc || [], t: !!P.t, fd: P.fd, pub: P.pid
    };
    applyOptions_(d, P.o || {});
    const c = client_(body);
    logEv_(d, { e: 'started', ip: c.ip, ua: c.ua, from: 'public link' });
    d.key = newKey_();
    const fr = PropertiesService.getScriptProperties().getProperty('F:P' + P.pid);
    if (fr) PropertiesService.getScriptProperties().setProperty('F:' + d.ref, fr);
    askSigner_(d, bytes, false);
    d.reminders = ensureReminders_();
    saveDoc_(d);
    PropertiesService.getScriptProperties().setProperty('K:' + d.key, d.ref);
    P.dn += 1; P.total = (P.total || 0) + 1;
    PropertiesService.getScriptProperties().setProperty('P:' + P.pid, JSON.stringify(P));
    cache.put(onceKey, '1', 21600);
    callback_(d, 'sent', turn_(d));
    return { key: d.key, base: d.base, to: maskEmail_(email) };
  } finally {
    lock.releaseLock();
  }
}
function unpublish_(body) {
  const P = loadPublic_(body.pid);
  P.on = false;
  PropertiesService.getScriptProperties().setProperty('P:' + P.pid, JSON.stringify(P));
  return { pid: P.pid, on: false };
}
function publicStatus_(body) {
  const pids = Array.isArray(body.pids) ? body.pids.slice(0, 50) : [];
  return { links: pids.map(function (p) { try { const P = loadPublic_(p); return { pid: P.pid, title: P.title, on: !!P.on, total: P.total || 0, today: P.day === Utilities.formatDate(new Date(), 'UTC', 'yyyy-MM-dd') ? P.dn : 0, perDay: P.lim, made: P.made }; } catch (e) { return { pid: p, gone: true }; } }) };
}

/** The link of the signer whose turn it is now (v13), e.g. for a "Sign your lease" button in
 *  BlueKeys' tenant portal. Only the current signer's: the next one's does not exist yet. */
function link_(body) {
  const d = loadDoc_(body.ref);
  if (d.status !== 'out') return { status: d.status };
  if (d.locked) return Object.assign({ status: 'out', locked: true }, turn_(d));
  return Object.assign({ status: 'out' }, turn_(d));
}

/** The finished copy again (v14), for a caller that missed the completed callback: read from
 *  the email it went out in (or its Drive copy, or the original thread), and given back only if
 *  it is the very file that was finished (its SHA-256 matches the one recorded then). While the
 *  record exists: 60 days after it finished. */
function fetch_(body) {
  const d = loadDoc_(body.ref);
  if (d.status !== 'done') return { status: d.status, test: !!d.t };
  const done = d.log.filter(function (x) { return x.e === 'completed'; }).pop();
  const want = done && done.h;
  // Each place to look; the Drive copy may carry its own file name, the emails carry d.n.
  const tries = [];
  if (d.fm) tries.push({ get: function () { const m = GmailApp.getMessageById(d.fm); return m ? m.getAttachments() : []; } });
  if (d.fid) tries.push({ anyName: true, get: function () { return [DriveApp.getFileById(d.fid).getBlob()]; } });
  if (d.o) tries.push({ get: function () { return [].concat.apply([], find_(d.o).msg.getThread().getMessages().reverse().map(function (m) { return m.getAttachments(); })); } });
  // A request finished before v14 kept no email id: its copy to you, by subject.
  tries.push({ get: function () {
    const q = 'subject:"Signed: ' + String(d.title || '').replace(/["\\]/g, ' ') + '" has:attachment newer_than:70d';
    return [].concat.apply([], GmailApp.search(q, 0, 10).map(function (t) { return [].concat.apply([], t.getMessages().map(function (m) { return m.getAttachments(); })); }));
  } });
  for (let i = 0; i < tries.length; i++) {
    let atts = [];
    try { atts = tries[i].get() || []; } catch (e) { atts = []; }
    for (let j = 0; j < atts.length; j++) {
      const a = atts[j];
      if (!tries[i].anyName && String(a.getName() || '') !== d.n) continue;
      const bytes = a.getBytes();
      const h = sha_(bytes);
      if (want && h !== want) continue;
      return { status: 'done', name: d.n, sha256: h, pdf: Utilities.base64Encode(bytes), certificate: certificate_(d, h).text, test: !!d.t };
    }
  }
  throw new Error('The finished copy was not found: the email it went out in may have been deleted');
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
    if (Date.now() - d.sentAt < 3600000 && !d.locked) throw new Error('They were sent it less than an hour ago');
    d.locked = false; d.tries = 0; // sending it again unlocks a link locked by wrong codes
    askSigner_(d, currentPdf_(d), true);
    d.rem = (d.rem || 0) + 1;
    saveDoc_(d);
    callback_(d, 'reminded', turn_(d));
    return { to: d.s[d.i].email, name: d.s[d.i].name };
  } finally {
    lock.releaseLock();
  }
}

/** Runs by itself every 12 hours (made the first time you send a PDF on): anyone who has had
 *  their link for 2 days without signing gets a reminder, at most 3 times. */
function remindSigners() {
  // The privacy policy says a request's record is removed 60 days after it ends: removed here
  // too (v15), not only when the next request is sent.
  try { forgetOld_(); } catch (e) { /* the next run tries again */ }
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

/* ===================== tamper seal (2026-12-26) ===================== */
// His pick, option A: a free, self-made certificate. When everyone has signed, the finished PDF
// gets a digital signature over the whole file (a certification signature, no changes allowed),
// so Adobe Reader says "altered" if anything changes afterwards. The app prepares the PDF with
// an empty signature slot; this script fills it. The key is made here, once, and kept in this
// script's own properties: it never leaves your Google account. Adobe shows the signer as "not
// verified" until someone chooses to trust the certificate (Settings → Tamper seal gives it).
// Everything is plain JavaScript (BigInt), because Apps Script has no RSA key maker.

const SEAL_HEX = 16384;                 // the slot the app leaves: 8 KB of signature
const SEAL_MAX_BYTES = 15 * 1024 * 1024; // larger files are sent unsealed (Apps Script memory)
const SEAL_PLACEHOLDER = /\/ByteRange\s*\[\s*0\s+9999999999\s+9999999999\s+9999999999\s*\]/g;

// ---- bytes and DER ----
function u8_(signed) { const out = new Array(signed.length); for (let i = 0; i < signed.length; i++) out[i] = signed[i] & 255; return out; }
function s8_(unsigned) { const out = new Array(unsigned.length); for (let i = 0; i < unsigned.length; i++) out[i] = unsigned[i] > 127 ? unsigned[i] - 256 : unsigned[i]; return out; }
function sha256u_(bytes) { return u8_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, s8_(bytes))); }
function sha1u_(bytes) { return u8_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_1, s8_(bytes))); }
function hexOf_(bytes) { return bytes.map(function (b) { return ('0' + b.toString(16)).slice(-2); }).join(''); }
function derLen_(n) {
  if (n < 128) return [n];
  const out = []; while (n > 0) { out.unshift(n & 255); n = Math.floor(n / 256); }
  return [128 + out.length].concat(out);
}
function der_(tag, content) { return [tag].concat(derLen_(content.length), content); }
function seq_() { return der_(0x30, [].concat.apply([], arguments)); }
function set_() { return der_(0x31, [].concat.apply([], arguments)); }
function oid_(text) {
  const p = text.split('.').map(Number);
  const out = [40 * p[0] + p[1]];
  for (let i = 2; i < p.length; i++) {
    let v = p[i]; const stack = [v & 127]; v = Math.floor(v / 128);
    while (v > 0) { stack.unshift(128 + (v & 127)); v = Math.floor(v / 128); }
    Array.prototype.push.apply(out, stack);
  }
  return der_(0x06, out);
}
function bigBytes_(n) { let h = n.toString(16); if (h.length % 2) h = '0' + h; const out = []; for (let i = 0; i < h.length; i += 2) out.push(parseInt(h.substr(i, 2), 16)); return out; }
function int_(n) { let b = typeof n === 'bigint' ? bigBytes_(n) : n.slice(); while (b.length > 1 && b[0] === 0 && b[1] < 128) b.shift(); if (b[0] > 127) b.unshift(0); return der_(0x02, b); }
function utf8_(s) { return u8_(Utilities.newBlob(String(s)).getBytes()); }
function utf8Str_(s) { return der_(0x0c, utf8_(s)); }
function octets_(b) { return der_(0x04, b); }
function bits_(b) { return der_(0x03, [0].concat(b)); }
const NULL_ = [0x05, 0x00];
function time_(d) {
  const z = function (n, w) { return ('000' + n).slice(-w); };
  const y = d.getUTCFullYear();
  const s = z(d.getUTCMonth() + 1, 2) + z(d.getUTCDate(), 2) + z(d.getUTCHours(), 2) + z(d.getUTCMinutes(), 2) + z(d.getUTCSeconds(), 2) + 'Z';
  if (y < 2050) return der_(0x17, utf8_(z(y % 100, 2) + s));
  return der_(0x18, utf8_(z(y, 4) + s));
}

// ---- RSA, in BigInt ----
// Never BigInt literals (1n): Apps Script's save check rejects them ("Unexpected token ILLEGAL",
// his first paste, 2026-12-26). BigInt() itself runs fine in its V8 runtime.
const B0_ = BigInt(0), B1_ = BigInt(1), B2_ = BigInt(2), B4_ = BigInt(4), B65537_ = BigInt(65537);
function bytesBig_(b) { let h = ''; for (let i = 0; i < b.length; i++) h += ('0' + b[i].toString(16)).slice(-2); return BigInt('0x' + (h || '0')); }
function modPow_(base, exp, m) {
  let r = B1_; base %= m;
  while (exp > B0_) { if (exp & B1_) r = (r * base) % m; exp >>= B1_; if (exp) base = (base * base) % m; }
  return r;
}
function modInv_(a, m) {
  let t = B0_, nt = B1_, r = m, nr = ((a % m) + m) % m;
  while (nr !== B0_) { const q = r / nr; [t, nt] = [nt, t - q * nt]; [r, nr] = [nr, r - q * nr]; }
  if (r !== B1_) throw new Error('no inverse');
  return t < B0_ ? t + m : t;
}
// Random bytes from Google's UUIDs (Java's SecureRandom), hashed.
function randomBytes_(n) {
  const out = [];
  let i = 0;
  while (out.length < n) {
    const seed = Utilities.getUuid() + Utilities.getUuid() + Utilities.getUuid() + ':' + (i++) + ':' + Date.now();
    Array.prototype.push.apply(out, sha256u_(utf8_(seed)));
  }
  return out.slice(0, n);
}
const SMALL_PRIMES_ = (function () { const out = []; for (let n = 3; n < 2000; n += 2) { let p = true; for (let d = 3; d * d <= n; d += 2) if (n % d === 0) { p = false; break; } if (p) out.push(BigInt(n)); } return out; })();
function probablePrime_(n, rounds) {
  for (const p of SMALL_PRIMES_) { if (n === p) return true; if (n % p === B0_) return false; }
  let d = n - B1_, s = 0; while ((d & B1_) === B0_) { d >>= B1_; s++; }
  for (let k = 0; k < rounds; k++) {
    const a = B2_ + bytesBig_(randomBytes_(64)) % (n - B4_);
    let x = modPow_(a, d, n);
    if (x === B1_ || x === n - B1_) continue;
    let ok = false;
    for (let r = 1; r < s; r++) { x = (x * x) % n; if (x === n - B1_) { ok = true; break; } }
    if (!ok) return false;
  }
  return true;
}
function randomPrime_(bits) {
  for (;;) {
    const b = randomBytes_(bits / 8);
    b[0] |= 0xc0; b[b.length - 1] |= 1; // top two bits set (n has the full length), odd
    let c = bytesBig_(b);
    for (let step = 0; step < 4000; step++, c += B2_) {
      if ((c - B1_) % B65537_ === B0_) continue;
      if (probablePrime_(c, 8)) return c;
    }
  }
}
function newRsaKey_() {
  const e = B65537_;
  for (;;) {
    const p = randomPrime_(1024), q = randomPrime_(1024);
    if (p === q) continue;
    const n = p * q;
    const phi = (p - B1_) * (q - B1_);
    const d = modInv_(e, phi);
    return { n: n, e: e, d: d, p: p, q: q, dp: d % (p - B1_), dq: d % (q - B1_), qi: modInv_(q, p) };
  }
}
// RSASSA-PKCS1-v1_5 with SHA-256, signed with the private key (CRT) and checked with the public one.
function rsaSign_(key, messageBytes) {
  const digestInfo = seq_(seq_(oid_('2.16.840.1.101.3.4.2.1'), NULL_), octets_(sha256u_(messageBytes)));
  const k = bigBytes_(key.n).length;
  const pad = [0, 1]; while (pad.length < k - digestInfo.length - 1) pad.push(255); pad.push(0);
  const m = bytesBig_(pad.concat(digestInfo));
  const m1 = modPow_(m, key.dp, key.p), m2 = modPow_(m, key.dq, key.q);
  let h = (key.qi * (m1 - m2)) % key.p; if (h < B0_) h += key.p;
  const s = m2 + h * key.q;
  if (modPow_(s, key.e, key.n) !== m) throw new Error('the seal did not check out');
  const out = bigBytes_(s); while (out.length < k) out.unshift(0);
  return out;
}

// ---- the certificate ----
const SHA256_RSA_ = function () { return seq_(oid_('1.2.840.113549.1.1.11'), NULL_); };
function sealName_() {
  const email = String(Session.getEffectiveUser().getEmail() || 'Quick Sign');
  return seq_(set_(seq_(oid_('2.5.4.3'), utf8Str_('Quick Sign seal for ' + email).slice(0))),
    set_(seq_(oid_('2.5.4.10'), utf8Str_('Quick Sign'))));
}
function newSealCert_(key) {
  const name = sealName_();
  const now = new Date();
  const from = new Date(now.getTime() - 86400000), until = new Date(Date.UTC(now.getUTCFullYear() + 20, now.getUTCMonth(), now.getUTCDate()));
  const rsaPublic = seq_(int_(key.n), int_(key.e));
  const spki = seq_(seq_(oid_('1.2.840.113549.1.1.1'), NULL_), bits_(rsaPublic));
  const serial = randomBytes_(16); serial[0] &= 0x7f; serial[0] |= 0x10;
  const extensions = der_(0xa3, seq_(
    seq_(oid_('2.5.29.19'), octets_(seq_())),                                   // basic constraints: not a CA
    seq_(oid_('2.5.29.15'), [0x01, 0x01, 0xff], octets_([0x03, 0x02, 0x06, 0xc0])), // key usage (critical): signatures, non-repudiation
    seq_(oid_('2.5.29.14'), octets_(octets_(sha1u_(rsaPublic))))                 // subject key identifier
  ));
  const tbs = seq_(der_(0xa0, int_([2])), int_(serial), SHA256_RSA_(), name, seq_(time_(from), time_(until)), name, spki, extensions);
  return seq_(tbs, SHA256_RSA_(), bits_(rsaSign_(key, tbs)));
}
/** The seal's key and certificate, made the first time they are needed. */
function sealKey_() {
  const props = PropertiesService.getScriptProperties();
  const raw = props.getProperty('SEAL_KEY'), cert = props.getProperty('SEAL_CERT');
  if (raw && cert) {
    const j = JSON.parse(raw), key = {};
    Object.keys(j).forEach(function (k) { key[k] = BigInt('0x' + j[k]); });
    return { key: key, cert: u8_(Utilities.base64Decode(cert)) };
  }
  const key = newRsaKey_();
  const certBytes = newSealCert_(key);
  const store = {}; Object.keys(key).forEach(function (k) { store[k] = key[k].toString(16); });
  props.setProperty('SEAL_KEY', JSON.stringify(store));
  props.setProperty('SEAL_CERT', Utilities.base64Encode(s8_(certBytes)));
  return { key: key, cert: certBytes };
}
function sealInfo_() {
  const s = sealKey_();
  return { cert: Utilities.base64Encode(s8_(s.cert)), fingerprint: hexOf_(sha256u_(s.cert)).toUpperCase().match(/../g).join(':'),
    subject: 'Quick Sign seal for ' + String(Session.getEffectiveUser().getEmail() || '') };
}

// ---- the signature (CMS, detached: adbe.pkcs7.detached) ----
function cmsSignature_(seal, contentDigest) {
  // The certificate's issuer and serial, read back out of it.
  const cert = seal.cert;
  const read = function (b, at) { // [tag, start of content, length, end]
    let len = b[at + 1], off = at + 2;
    if (len > 127) { const n = len - 128; len = 0; for (let i = 0; i < n; i++) len = len * 256 + b[off + i]; off += n; }
    return { tag: b[at], start: off, len: len, end: off + len };
  };
  const top = read(cert, 0), tbs = read(cert, top.start);
  let at = tbs.start;
  const ver = read(cert, at); at = ver.end;                     // [0] version
  const serial = read(cert, at); const serialDer = cert.slice(at, serial.end); at = serial.end;
  const alg = read(cert, at); at = alg.end;
  const issuer = read(cert, at); const issuerDer = cert.slice(at, issuer.end);
  const attrs = [
    seq_(oid_('1.2.840.113549.1.9.3'), set_(oid_('1.2.840.113549.1.7.1'))),   // content type: data
    seq_(oid_('1.2.840.113549.1.9.5'), set_(time_(new Date()))),               // signing time
    seq_(oid_('1.2.840.113549.1.9.4'), set_(octets_(contentDigest)))           // message digest
  ];
  const signedAttrs = set_.apply(null, attrs);                                  // signed as a SET (tag 31)
  const signature = rsaSign_(seal.key, signedAttrs);
  const signerInfo = seq_(int_([1]), seq_(issuerDer, serialDer), seq_(oid_('2.16.840.1.101.3.4.2.1'), NULL_),
    [0xa0].concat(signedAttrs.slice(1)),                                         // [0] IMPLICIT in the message
    seq_(oid_('1.2.840.113549.1.1.1'), NULL_), octets_(signature));
  const signedData = seq_(int_([1]), set_(seq_(oid_('2.16.840.1.101.3.4.2.1'), NULL_)), seq_(oid_('1.2.840.113549.1.7.1')),
    der_(0xa0, cert), set_(signerInfo));
  return seq_(oid_('1.2.840.113549.1.7.2'), der_(0xa0, signedData));
}

/** Fills the empty signature slot the app left. Returns the sealed bytes (signed, Apps Script style) or throws why not. */
function seal_(signedBytes) {
  if (signedBytes.length > SEAL_MAX_BYTES) throw new Error('the file is over 15 MB');
  const b = u8_(signedBytes);
  let text = '';
  for (let i = 0; i < b.length; i += 8192) text += String.fromCharCode.apply(null, b.slice(i, i + 8192));
  const ranges = []; let m; SEAL_PLACEHOLDER.lastIndex = 0;
  while ((m = SEAL_PLACEHOLDER.exec(text))) ranges.push({ at: m.index, len: m[0].length });
  if (!ranges.length) throw new Error('no seal slot in the PDF (the signer\'s Quick Sign was out of date)');
  if (ranges.length > 1) throw new Error('more than one seal slot in the PDF');
  const br = ranges[0];
  // The empty /Contents of the same signature: the zero-filled hex string nearest the ByteRange.
  const re = /\/Contents\s*<(0+)>/g; let best = null;
  while ((m = re.exec(text))) {
    if (m[1].length !== SEAL_HEX) continue;
    const gap = Math.abs(m.index - br.at);
    if (!best || gap < best.gap) best = { gap: gap, lt: m.index + m[0].indexOf('<') };
  }
  if (!best || best.gap > 4096) throw new Error('the seal slot is incomplete');
  const a = best.lt, c = a + SEAL_HEX + 2;
  const range = '/ByteRange [0 ' + a + ' ' + c + ' ' + (b.length - c) + ']';
  if (range.length > br.len) throw new Error('the seal slot is too small');
  const rangeText = range + ' '.repeat(br.len - range.length);
  for (let i = 0; i < rangeText.length; i++) b[br.at + i] = rangeText.charCodeAt(i);
  if (b[a] !== 60 || b[c - 1] !== 62) throw new Error('the seal slot moved');
  const digest = sha256u_(b.slice(0, a).concat(b.slice(c)));
  const cms = cmsSignature_(sealKey_(), digest);
  const hex = hexOf_(cms);
  if (hex.length > SEAL_HEX) throw new Error('the seal is larger than its slot');
  const filled = hex + '0'.repeat(SEAL_HEX - hex.length);
  for (let i = 0; i < SEAL_HEX; i++) b[a + 1 + i] = filled.charCodeAt(i);
  return s8_(b);
}
/** Seals if it can; the finished copy goes out either way, and the record says which. */
function sealOrKeep_(d, bytes) {
  if (PropertiesService.getScriptProperties().getProperty('SEAL_OFF')) return bytes;
  try {
    const out = seal_(bytes);
    if (d) logEv_(d, { e: 'sealed' });
    return out;
  } catch (e) {
    if (d) logEv_(d, { e: 'notsealed', reason: String(e && e.message || e).slice(0, 160) });
    return bytes;
  }
}

/* ===================== automatic updates (2026-12-28) ===================== */
// His words: "why do I have to keep on posting a new script in Google?". After a one-time
// setup (the manifest below, with the two permissions this needs, and the Apps Script API
// switched on in his Google account), this script updates itself from Quick Sign's GitHub:
// every 6 hours, and whenever the app sees a newer version. It writes the new code, saves a
// version and points the web app at it, so the web app address never changes.
// What it can never do: Google's permission screen. An update that needs a new permission
// is written but not used: the web app keeps running the version before it, and you are
// emailed the page to allow it; the next run after you allow puts it in use.

const UPDATE_BASE = 'https://raw.githubusercontent.com/michaelhomere-spec/Quiksign/main/apps-script/';
const UPDATE_EVERY_HOURS = 6;
const SCRIPT_API = 'https://script.googleapis.com/v1/projects/';

/** The timer's own handler (every 6 hours). */
function autoUpdate() {
  try { update_({ timer: true }); } catch (e) { /* written to UPDATE_LAST */ }
}

function ensureUpdater_() {
  try {
    if (ScriptApp.getProjectTriggers().some(function (t) { return t.getHandlerFunction() === 'autoUpdate'; })) return true;
    ScriptApp.newTrigger('autoUpdate').timeBased().everyHours(UPDATE_EVERY_HOURS).create();
    return true;
  } catch (e) { return false; }
}

// The web app (a deployed version) says which version it runs, so the timer (the current
// code) can tell whether the web app is behind.
function servedState_() {
  try {
    const props = PropertiesService.getScriptProperties();
    if (props.getProperty('SERVED_V') !== String(VERSION)) props.setProperty('SERVED_V', String(VERSION));
    return updateState_();
  } catch (e) { return null; }
}

function updateState_() {
  const props = PropertiesService.getScriptProperties();
  let last = null, pending = null;
  try { last = JSON.parse(props.getProperty('UPDATE_LAST') || 'null'); } catch (e) { last = null; }
  try { pending = JSON.parse(props.getProperty('UPDATE_PENDING') || 'null'); } catch (e) { pending = null; }
  return { on: props.getProperty('AUTO_UPDATE') !== 'off', served: Number(props.getProperty('SERVED_V') || VERSION), last: last, pending: pending };
}

function updateLast_(o) {
  o.at = Date.now();
  PropertiesService.getScriptProperties().setProperty('UPDATE_LAST', JSON.stringify(o));
  return o;
}

function fetchText_(url) {
  const res = UrlFetchApp.fetch(url + '?t=' + Date.now(), { muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) throw new Error('GitHub answered ' + res.getResponseCode() + ' for ' + url.split('/').pop());
  return res.getContentText();
}

function scriptApi_(method, path, body) {
  const opts = { method: method, contentType: 'application/json', muteHttpExceptions: true, headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() } };
  if (body) opts.payload = JSON.stringify(body);
  const res = UrlFetchApp.fetch(SCRIPT_API + ScriptApp.getScriptId() + path, opts);
  const code = res.getResponseCode();
  let j = {};
  try { j = JSON.parse(res.getContentText() || '{}'); } catch (e) { j = {}; }
  if (code >= 200 && code < 300) return j;
  throw new Error(String(j && j.error && j.error.message || ('the Apps Script API answered ' + code)));
}

/** What went wrong, in words, and what to do about it. */
function updateHelp_(msg) {
  const s = String(msg || '');
  if (/has not enabled the Apps Script API|usersettings/i.test(s)) return { need: 'api', words: 'Turn on the Apps Script API: open script.google.com/home/usersettings and switch "Google Apps Script API" on. Then Quick Sign updates itself.' };
  const link = s.match(/https:\/\/console\.(?:developers|cloud)\.google\.com\/\S+/);
  if (/has not been used in project|is disabled/i.test(s) && link) return { need: 'enable', url: link[0], words: 'Google says the Apps Script API is off for this script. Open this page and press Enable: ' + link[0] };
  if (/insufficient authentication scopes|insufficient permission|ACCESS_TOKEN_SCOPE_INSUFFICIENT/i.test(s)) return { need: 'manifest', words: 'Your script is missing the Quick Sign manifest (appsscript.json, with the update permissions). Quick Sign Settings, Automatic updates, shows the one-time steps.' };
  if (/permission/i.test(s)) return { need: 'auth', words: PERMISSION_FIX };
  return { need: '', words: s.slice(0, 300) };
}

function ownDeployId_() {
  const props = PropertiesService.getScriptProperties();
  const saved = props.getProperty('DEPLOY_ID');
  if (saved) return saved;
  const m = String(ScriptApp.getService().getUrl() || '').match(/\/s\/([\w-]+)\/exec/);
  if (m) return m[1];
  throw new Error('Quick Sign does not know your web app address yet: open Quick Sign\'s Settings once, then it can update');
}

/**
 * Brings the script up to the newest Quick Sign version on GitHub. opts.url (from the app) is
 * the web app address the app uses, which names the deployment to update; opts.force runs it
 * even when automatic updates are off; opts.timer says the timer runs it (the current code,
 * which only runs at all once Google has every permission that code asks for).
 */
function update_(opts) {
  opts = opts || {};
  const props = PropertiesService.getScriptProperties();
  if (opts.url) { try { props.setProperty('DEPLOY_ID', linkBase_(opts.url)); } catch (e) { /* not a web app address */ } }
  if (props.getProperty('AUTO_UPDATE') === 'off' && !opts.force) return updateState_();
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return updateState_();
  try {
    const served = Number(props.getProperty('SERVED_V') || VERSION);
    const code = fetchText_(UPDATE_BASE + 'QuickSignInbox.gs');
    const latest = Number((code.match(/^const VERSION = (\d+);/m) || [])[1] || 0);
    if (!latest || code.indexOf('function doGet(') < 0 || code.indexOf('function authorizeQuickSign(') < 0) {
      updateLast_({ ok: false, words: 'The update on GitHub did not look like Quick Sign, so nothing changed.' });
      return updateState_();
    }
    let pending = null;
    try { pending = JSON.parse(props.getProperty('UPDATE_PENDING') || 'null'); } catch (e) { pending = null; }
    if (latest <= served && !pending) { updateLast_({ ok: true, upToDate: true, latest: latest }); return updateState_(); }
    const manifest = JSON.parse(fetchText_(UPDATE_BASE + 'appsscript.json'));

    // The project as it is: one code file (this one) and the manifest.
    const files = scriptApi_('get', '/content').files || [];
    const codeFiles = files.filter(function (f) { return f.type === 'SERVER_JS'; });
    const mine = codeFiles.length === 1 ? codeFiles[0] : codeFiles.filter(function (f) { return /function authorizeQuickSign\(/.test(f.source || ''); })[0];
    if (!mine) throw new Error('Your script has more than one code file, so Quick Sign could not tell which one to update. Keep only Code.gs.');
    const man = files.filter(function (f) { return f.name === 'appsscript' && f.type === 'JSON'; })[0];
    let cur = {};
    try { cur = JSON.parse(man ? man.source : '{}'); } catch (e) { cur = {}; }
    // His own time zone and web app settings stay; the permissions come from Quick Sign.
    const want = Object.assign({}, manifest, { timeZone: cur.timeZone || manifest.timeZone, webapp: cur.webapp || manifest.webapp });
    const added = (want.oauthScopes || []).filter(function (s) { return (cur.oauthScopes || []).indexOf(s) < 0; });
    if (mine.source !== code || JSON.stringify(cur) !== JSON.stringify(want)) {
      mine.source = code;
      const text = JSON.stringify(want, null, 2);
      if (man) man.source = text; else files.push({ name: 'appsscript', type: 'JSON', source: text });
      scriptApi_('put', '/content', { files: files });
    }

    // A new permission: only Google's screen can give it. The web app stays on the version it
    // runs; the timer (the code just written) runs only once you have allowed it, and then
    // puts it in use.
    if (added.length || (pending && pending.v === latest && !opts.timer)) {
      if (!pending || pending.v !== latest) {
        const auth = authState_();
        props.setProperty('UPDATE_PENDING', JSON.stringify({ v: latest, scopes: added, at: Date.now() }));
        try {
          const owner = String(Session.getEffectiveUser().getEmail() || '');
          if (owner) GmailApp.sendEmail(owner, 'Quick Sign: an update needs your OK',
            'Quick Sign has an update (version ' + latest + ') that needs Google\'s permission for something new. Until you allow it, Quick Sign keeps working as before (reminders pause).\n\n' +
            (auth && auth.url ? 'Allow it here: ' + auth.url + '\n\nOr: ' : '') + 'open your Quick Sign script at script.google.com, tap Run (authorizeQuickSign is picked), then Review permissions, your account, Advanced, Go to Quick Sign (unsafe), Allow. The update then goes in by itself within 6 hours.');
        } catch (e) { /* the app's Settings says it too */ }
      }
      updateLast_({ ok: true, waiting: true, latest: latest, words: 'An update needs your OK in Google first (new permission). Until then Quick Sign keeps working as before.' });
      return updateState_();
    }

    const ver = scriptApi_('post', '/versions', { description: 'Quick Sign version ' + latest + ' (automatic update)' });
    scriptApi_('put', '/deployments/' + ownDeployId_(), {
      deploymentConfig: { scriptId: ScriptApp.getScriptId(), versionNumber: ver.versionNumber, manifestFileName: 'appsscript', description: 'Quick Sign version ' + latest }
    });
    props.setProperty('SERVED_V', String(latest));
    props.deleteProperty('UPDATE_PENDING');
    updateLast_({ ok: true, updated: true, from: served, latest: latest });
    return updateState_();
  } catch (e) {
    const help = updateHelp_(e && e.message || e);
    updateLast_({ ok: false, need: help.need, url: help.url || '', words: help.words });
    return updateState_();
  } finally {
    lock.releaseLock();
  }
}

/* ===================== a test document, from your own Gmail (2026-12-28) ===================== */
// His words: "can you send me another test". A test sent through an AI's Gmail connector had
// its link rewritten into a google.com redirect, which shows Google's "Redirect Notice". This
// one is sent by your own Gmail script: a test PDF the app made, to you, with a button.
function selfTest_(body) {
  const owner = String(Session.getEffectiveUser().getEmail() || '');
  if (!owner) throw new Error('Could not tell your email address');
  const name = String(body.name || 'Quick Sign test.pdf').replace(/[\\/:*?"<>|\r\n]/g, '-').slice(0, 120);
  const signer = String(body.signer || 'Test Signer').replace(/[\r\n<>"]/g, ' ').trim().slice(0, 60) || 'Test Signer';
  let phone = String(body.phone || '').replace(/\D/g, '');
  if (phone.length === 11 && phone.charAt(0) === '1') phone = phone.slice(1);
  if (phone && !/^[2-9]\d{2}[2-9]\d{6}$/.test(phone)) throw new Error('Not a US mobile number');
  const link = APP_URL + '?inbox=' + encodeURIComponent(name);
  const signersLine = 'Signers: ' + signer + ' <' + owner + '>' + (phone ? ' ' + phone : '');
  const plain = 'This is a Quick Sign test document. It went only to you.\n\nOpen it in Quick Sign: ' + link + '\n\n' + signersLine + '\n';
  const esc = function (t) { return String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); };
  const html = '<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.5;color:#1f2937">' +
    '<p>This is a Quick Sign test document. It went only to you.</p>' +
    '<p><a href="' + esc(link) + '" style="display:inline-block;background:#1d4ed8;color:#ffffff;text-decoration:none;padding:13px 26px;border-radius:10px;font-weight:bold;font-size:16px">Open in Quick Sign</a></p>' +
    '<p style="color:#475569;font-size:14px">Sign your part, then tap Complete: it goes to "' + esc(signer) + '" (you)' + (phone ? ', by email and by text' : ', by email') + ', so you see what a signer sees.</p>' +
    '<p style="color:#94a3b8;font-size:12px">' + esc(signersLine) + '</p></div>';
  const pdf = Utilities.newBlob(pdfBytes_(body.pdf), 'application/pdf', name);
  GmailApp.sendEmail(owner, SUBJECT_WORD + ': Test document', plain, { htmlBody: html, attachments: [pdf] });
  return { to: owner, name: name };
}
