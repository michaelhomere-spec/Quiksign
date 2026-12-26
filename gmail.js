/* Quick Sign: the Inbox through Google sign-in (2026-12-26).

   His ask: "I want to give Quick Sign to a few people so they can use it with their own email
   and credentials, with nothing tied to my Gmail or my data. Each person signs in with their
   own Google account ... and gets their own inbox from their own Gmail."

   So the Inbox has a second kind of connection beside the Gmail Apps Script (his own setup,
   which stays as it is): Sign in with Google, and this phone talks to that person's Gmail
   directly (the Gmail API, from the browser, with their one-hour access key). No server and
   no script in the middle: nothing passes through anyone else's account.

   It does exactly what the script does (apps-script/QuickSignInbox.gs), so an AI assistant or
   a person sends PDFs the same way to anyone:
   - list:     emails with "QuickSign" in the subject and a PDF attached, from the last 60 days,
               the newest 40, not labelled QuickSign-Done. Each PDF is one item.
   - get:      the PDF of one item.
   - complete: a reply on the same thread, to whoever sent it (Reply-To, else From), with the
               signed PDF attached; then the thread is labelled QuickSign-Done, so it leaves the
               list. Never twice (2026-12-26: his first real test sent the reply twice): one
               send at a time per email, the same send key is not sent again, and a signed
               copy already on the thread (same file name) is not sent again unless the app
               asks for a deliberate resend.
   - ping:     the Gmail address, to show who is connected.
   Google's sign-in, the key and the scopes are drive.js's (QS.google). */
(() => {
  'use strict';
  const QS = window.QS;
  const G = 'https://gmail.googleapis.com/gmail/v1/users/me';
  const GU = 'https://gmail.googleapis.com/upload/gmail/v1/users/me';
  const SUBJECT_WORD = 'QuickSign';
  const DONE_LABEL = 'QuickSign-Done';
  const SEARCH_DAYS = 60;
  const MAX_THREADS = 40;
  const REPLY_TEXT = 'Signed and completed in Quick Sign. The signed copy is attached.';
  const SENT_KEY = 'qs.gmailSent';
  const SCOPE = 'https://www.googleapis.com/auth/gmail.modify';

  const api = (url, opts) => QS.google.api(url, opts, 'Gmail');
  const enc = encodeURIComponent;
  const b64urlToB64 = (s) => { let t = String(s || '').replace(/-/g, '+').replace(/_/g, '/'); while (t.length % 4) t += '='; return t; };
  const header = (m, name) => {
    const h = ((m.payload && m.payload.headers) || []).find((x) => x.name.toLowerCase() === name.toLowerCase());
    return h ? h.value : '';
  };
  // Every PDF attachment in a message, by its part id (stable; attachment ids are not).
  function pdfParts(payload) {
    const out = [];
    const walk = (p) => {
      if (!p) return;
      const name = p.filename || '';
      if (name && p.body && p.body.attachmentId && (p.mimeType === 'application/pdf' || /\.pdf$/i.test(name))) {
        out.push({ partId: p.partId, name, attachmentId: p.body.attachmentId });
      }
      (p.parts || []).forEach(walk);
    };
    walk(payload);
    return out;
  }
  const splitId = (id) => { const i = String(id).indexOf('.'); return i < 0 ? [id, ''] : [id.slice(0, i), id.slice(i + 1)]; };

  async function list() {
    const q = `subject:${SUBJECT_WORD} has:attachment filename:pdf newer_than:${SEARCH_DAYS}d -label:${DONE_LABEL}`;
    const r = await api(`${G}/messages?q=${enc(q)}&maxResults=${MAX_THREADS}`);
    const msgs = await Promise.all((r.messages || []).map((m) => api(`${G}/messages/${enc(m.id)}?format=full`).catch(() => null)));
    const items = [];
    for (const m of msgs) {
      if (!m) continue;
      const subject = header(m, 'Subject');
      if (!new RegExp(SUBJECT_WORD, 'i').test(subject)) continue;
      pdfParts(m.payload).forEach((p) => items.push({
        id: `${m.id}.${p.partId}`, name: p.name, subject, from: header(m, 'From'),
        date: Number(m.internalDate) || 0, thread: m.threadId
      }));
    }
    items.sort((a, b) => b.date - a.date);
    return { ok: true, items };
  }

  async function get({ id }) {
    const [msgId, partId] = splitId(id);
    const m = await api(`${G}/messages/${enc(msgId)}?format=full`);
    const part = pdfParts(m.payload).find((p) => p.partId === partId) || pdfParts(m.payload)[0];
    if (!part) throw new Error('That email has no PDF any more');
    const a = await api(`${G}/messages/${enc(msgId)}/attachments/${enc(part.attachmentId)}`);
    return { ok: true, data: b64urlToB64(a.data), name: part.name, subject: header(m, 'Subject'), from: header(m, 'From') };
  }

  // MIME words for headers and file names with letters outside plain ASCII.
  const mimeWord = (s) => /^[\x20-\x7e]*$/.test(s) ? s : '=?UTF-8?B?' + btoa(unescape(encodeURIComponent(s))) + '?=';
  const wrap76 = (b64) => b64.replace(/(.{76})/g, '$1\r\n');
  function replyMime({ to, subject, inReplyTo, references, name, pdfB64 }) {
    const b = 'qs' + Math.random().toString(16).slice(2) + Date.now().toString(16);
    const safeName = name.replace(/["\r\n\\]/g, '');
    const subj = /^\s*re:/i.test(subject) ? subject : 'Re: ' + subject;
    const lines = [
      `To: ${to}`,
      `Subject: ${mimeWord(subj)}`,
      ...(inReplyTo ? [`In-Reply-To: ${inReplyTo}`, `References: ${[references, inReplyTo].filter(Boolean).join(' ')}`] : []),
      'MIME-Version: 1.0',
      `Content-Type: multipart/mixed; boundary="${b}"`,
      '',
      `--${b}`,
      'Content-Type: text/plain; charset="UTF-8"',
      '',
      REPLY_TEXT,
      `--${b}`,
      `Content-Type: application/pdf; name="${mimeWord(safeName)}"`,
      `Content-Disposition: attachment; filename="${mimeWord(safeName)}"`,
      'Content-Transfer-Encoding: base64',
      '',
      wrap76(pdfB64),
      `--${b}--`,
      ''
    ];
    return lines.join('\r\n');
  }

  async function doneLabelId(create) {
    const r = await api(`${G}/labels`);
    const l = (r.labels || []).find((x) => x.name === DONE_LABEL);
    if (l || !create) return l ? l.id : null;
    const made = await api(`${G}/labels`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: DONE_LABEL, labelListVisibility: 'labelShow', messageListVisibility: 'show' })
    });
    return made.id;
  }

  const sentKeys = () => { const m = QS.readJSON(SENT_KEY) || {}; const now = Date.now(); for (const k of Object.keys(m)) if (now - m[k] > 6 * 3600e3) delete m[k]; return m; };

  // One send at a time per email: a second call while the first is still going gets the
  // first one's answer, never a second reply.
  const sending = new Map();
  function complete(args) {
    const k = String(args.id);
    if (sending.has(k)) return sending.get(k);
    const p = sendReply(args).finally(() => sending.delete(k));
    sending.set(k, p);
    return p;
  }

  async function sendReply({ id, name, pdf, key }) {
    const [msgId] = splitId(id);
    const m = await api(`${G}/messages/${enc(msgId)}?format=metadata&metadataHeaders=Subject&metadataHeaders=From&metadataHeaders=Reply-To&metadataHeaders=Message-ID&metadataHeaders=References`);
    const to = header(m, 'Reply-To') || header(m, 'From');
    // Not twice: the same send from this phone, or a thread already answered.
    const sent = sentKeys();
    if (key && sent[key]) return { ok: true, to, duplicate: true };
    // ...or this signed copy already sent on the thread (from another phone, say). By its
    // file name, so a second PDF on the same email is still sent.
    const fname = name || 'signed.pdf';
    const sentHere = async () => {
      const t = await api(`${G}/threads/${enc(m.threadId)}?format=full`);
      return (t.messages || []).some((x) => x.id !== m.id && (x.labelIds || []).includes('SENT') && pdfParts(x.payload).some((pp) => pp.name === fname));
    };
    if (!String(key || '').includes('#r') && await sentHere().catch(() => false)) return { ok: true, to, duplicate: true };
    const raw = replyMime({ to, subject: header(m, 'Subject'), inReplyTo: header(m, 'Message-ID'), references: header(m, 'References'), name: fname, pdfB64: pdf });
    const bnd = 'qsup' + Date.now().toString(16);
    const body = `--${bnd}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({ threadId: m.threadId })}\r\n--${bnd}\r\nContent-Type: message/rfc822\r\n\r\n${raw}\r\n--${bnd}--\r\n`;
    const started = Date.now();
    try {
      await api(`${GU}/messages/send?uploadType=multipart`, { method: 'POST', headers: { 'Content-Type': `multipart/related; boundary=${bnd}` }, body });
    } catch (e) {
      // The reply may have gone and only Gmail's answer been lost: look in the thread for a
      // message this account sent since (Gmail clocks may differ a little).
      if (e && e.signIn) throw e;
      let went = false;
      try {
        const t = await api(`${G}/threads/${enc(m.threadId)}?format=minimal`);
        went = (t.messages || []).some((x) => (x.labelIds || []).includes('SENT') && Number(x.internalDate) >= started - 120000 && x.id !== m.id);
      } catch (e2) { /* still unknown */ }
      if (!went) throw e;
    }
    if (key) { sent[key] = Date.now(); QS.writeJSON(SENT_KEY, sent); }
    try {
      const lid = await doneLabelId(true);
      await api(`${G}/threads/${enc(m.threadId)}/modify`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ addLabelIds: [lid] }) });
    } catch (e) { console.warn('Quick Sign: sent, but could not label the thread', e); }
    return { ok: true, to };
  }

  async function ping() {
    const p = await api(`${G}/profile`);
    return { ok: true, email: p.emailAddress || '' };
  }

  QS.gmail = {
    SCOPE,
    async call(action, params = {}) {
      if (action === 'list') return list();
      if (action === 'get') return get(params);
      if (action === 'complete') return complete(params);
      if (action === 'ping') return ping();
      throw new Error('unknown action');
    },
    // Back from Google's sign-in for the Inbox (drive.js calls it): keep the connection.
    async connected() {
      const { email } = await ping();
      QS.writeJSON('qs.inbox', { method: 'google', email });
      return email;
    }
  };
})();
