# Guided signing in Quick Sign

Quick Sign walks the signer through a PDF one field at a time, like DocuSign:
it opens on the first field, the signer taps **Sign here** (or the yellow box),
and it scrolls to the next field until every field is done. Then **✓ Complete**
(Inbox documents) or **⬇ Save PDF**.

This page is for whoever *prepares* the PDFs (a person or an AI assistant):
how to name the fields, how to deliver a PDF to the Quick Sign Inbox, and how
to have several people sign the same PDF in turn (section 3).

## 1. Name the fields

Add ordinary **AcroForm form fields** to the PDF where each mark should go.
Quick Sign reads the field's **name** and its **rectangle** on the page.

| Field name starts with | What Quick Sign puts there |
| --- | --- |
| `sig_` (or `signature_`) | the signer's saved signature |
| `init_` (or `initial_`, `initials_`) | the signer's saved initials (drawn or typed once, then reused) |
| `date_` | today's date, as `MM/DD/YYYY` |
| `text_` | words the signer types (a name, an address) |
| `check_` (or `checkbox_`) | an X in the box |
| `choice_` (or `dropdown_`, `select_`) | one of the dropdown's own choices (a PDF dropdown field), or typed words |

`text_`, `check_` and `choice_` need the `_`: a plain `Text1` from a form maker
is not a guided field. A field that already has a value (filled in before the
PDF was sent, for example a tenant's name and rent) is left exactly as it is
and never asked for again.

**SignWell and Dropbox Sign tags work too**, as field names or as hidden text
on the page, the way BlueKeys prepares its leases for SignWell today. Each
number is a signer in order (1 the tenant, 2 the landlord, 3 a co-tenant):

| Tag | What it is |
| --- | --- |
| `{{s:1}}`, `{{s:1:y::::240:64}}` | signer 1's signature (the size, if given, is the box) |
| `{{i:2}}` | signer 2's initials |
| `{{d:1}}` | signer 1's date |
| `{{t:1:r}}`, `{{text:2:y}}` | text signer 1 or 2 types (BlueKeys uses these for dates beside a signature) |
| `{{c:1}}` | a checkbox for signer 1 |
| `[sig\|req\|signer1]`, `[text\|req\|signer0]` | Dropbox Sign style (counted from `signer0` when a document uses it) |

`tenant_…` and `landlord_…` fields beside numbered tags are signer 1 and 2.
Name the numbered signers in the email's `Signers:` line with their number:
`Signers: 1 Tagesia Rhodes <t@example.com>, 2 Michael Homere <michael@example.com>`.

Rules, all checked by Quick Sign's tests:

- **Only the start of the name matters**, case ignored. Use the rest to keep
  names unique: `sig_member_1`, `init_page_3`, `date_member_1`.
  For a field inside a group (`agreement.sig_member_1`) the last part counts.
- **Any field type works**: a text field is simplest. A signature (`/Sig`)
  field works too.
- **Order is reading order**: page by page, top to bottom, left to right
  (fields within 1% of the page height of each other count as one line).
  The number in the name does not set the order.
- **The rectangle is the spot.** A signature or initials fit inside the field,
  sitting on its bottom edge, scaled down to the field's height if needed. The
  date is written inside the field.
- **Suggested sizes** (PDF points, 72 to the inch): signature 200 × 28,
  initials 60 × 22, date 110 × 20.
- **Fields for another signer** start with that person's first name:
  `remi_sig_1`, `remi_init_1`, `remi_date_1`. They are shown with the name and
  never filled from the first signer's phone; section 3 sends the PDF on to
  them. A field for someone who signs on paper or elsewhere (a notary) should
  not use this pattern at all: `notary_line_1`. A guided field can also be
  skipped with **Skip**.
- **The signed copy drops the guided fields that were filled**, so an empty
  field box never prints over the signature. A field left empty, and every
  other field (for example a typed `name`), stays in the PDF.
- What fills a field is an ordinary Quick Sign mark: it can be moved, resized
  or deleted. Deleting it opens the field again.
- These are drawn signatures (images on the page), not cryptographic digital
  signatures.

### Making a PDF with fields

Python (reportlab), tested with Quick Sign:

```python
from reportlab.lib.pagesizes import letter
from reportlab.pdfgen import canvas

c = canvas.Canvas("operating-agreement-signature-page.pdf", pagesize=letter)
c.setFont("Helvetica", 11)
c.drawString(72, 214, "Member signature:")
c.acroForm.textfield(name="sig_member_1", x=180, y=204, width=200, height=28, borderWidth=1, forceBorder=True)
c.drawString(400, 214, "Date:")
c.acroForm.textfield(name="date_member_1", x=440, y=208, width=110, height=20, borderWidth=1, forceBorder=True)
c.drawString(72, 120, "Initials:")
c.acroForm.textfield(name="init_page_1", x=130, y=114, width=60, height=22, borderWidth=1, forceBorder=True)
c.showPage()
c.save()
```

To add fields to an existing PDF (for example an attorney's document), draw the
fields on a blank page of the same size with reportlab, or use pdf-lib
(JavaScript), also tested with Quick Sign:

```js
const { PDFDocument } = require('pdf-lib');
const doc = await PDFDocument.load(existingPdfBytes);
const form = doc.getForm();
const page = doc.getPages()[doc.getPageCount() - 1]; // the signature page
form.createTextField('sig_member_1').addToPage(page, { x: 180, y: 204, width: 200, height: 28, borderWidth: 1 });
form.createTextField('date_member_1').addToPage(page, { x: 440, y: 208, width: 110, height: 20, borderWidth: 1 });
const bytes = await doc.save();
```

`x`, `y` are from the **bottom-left** corner of the page, in points. Put the
field over the signature line: its bottom edge on the line.

## 2. Deliver it to the Quick Sign Inbox

The Inbox is the signer's own Gmail. It is connected one of two ways: **Sign in
with Google** in Quick Sign's Settings (anyone; see [SHARING.md](SHARING.md)),
or a Google Apps Script deployed in that Gmail account
(`apps-script/QuickSignInbox.gs`, the original setup). Either way it lists every
email that:

- is in that Gmail account (sent to it, or sent from it to itself),
- has the word **`QuickSign`** in the subject (one word, any case),
- has at least one **PDF attachment**,
- is from the last **60 days**, among the newest **40** matching emails,
- and is not yet labelled **`QuickSign-Done`**.

So, to send a document for signing: email the PDF **to the signer's own Gmail
address** (the account their Quick Sign Inbox is connected to) with a subject
like:

```
QuickSign: Sotrel Holdings LLC Operating Agreement
QuickSign: Trust package - Certification of Trust
```

- One PDF per email is clearest; each PDF attachment shows as its own item, by
  its file name, so name files plainly (`Sotrel Holdings LLC - Operating Agreement.pdf`).
- The email body is optional; the sender and subject show in the Inbox.
- Keep each PDF under about 20 MB (the script refuses saves over 35 MB; Gmail
  itself takes 25 MB an email).

On the phone: open Quick Sign → **Inbox** (or **Waiting for you** on the home
screen) → tap the document. Guided signing starts on the first field. After the
last one, **✓ Complete** replies on the same email thread with the signed PDF
attached and labels the thread `QuickSign-Done` (and saves it to Google Drive
if that is turned on in Settings). Complete sends once: a second tap does
nothing while it is sending, a document already sent asks before sending
again, and if the answer is lost after the reply went, Quick Sign checks and
counts it as sent rather than sending it twice.

### A "Sign now" link in the email

Put a link in the email body and the signer taps it to open the document in
Quick Sign, ready to sign, with no trip through the Inbox and no "open with"
question:

```
https://michaelhomere-spec.github.io/Quiksign/#inbox=<the PDF's file name, URL-encoded>
```

For example, for an attachment named `Lease - 169 Thomas 3L.pdf`:

```
https://michaelhomere-spec.github.io/Quiksign/#inbox=Lease%20-%20169%20Thomas%203L.pdf
```

- It opens the **newest unsigned** Inbox document whose **file name** matches
  (any case; `.pdf` may be left off). If no file name matches, it tries the
  **subject** (without `QuickSign:`), exactly, then a subject that contains it.
- Nothing matching (signed already, or the email has not arrived yet): the
  Inbox list opens and says so.
- The link holds only the file name. The Inbox connection (the script key or the
  Google sign-in) stays on the phone and is never in a link, so the link only
  works on a phone whose Inbox is that Gmail. Not connected yet: it says to
  connect first.
- On a phone with the Quick Sign app, a link to
  `michaelhomere-spec.github.io/Quiksign/` opens in the app.
- The PDF must still be attached: the Inbox finds documents by their attachment.
- The same link works as a query: `https://michaelhomere-spec.github.io/Quiksign/?inbox=<file name>`
  (2026-12-28). Put it behind a button in an HTML email where you can.
- **An email sent through an AI's Gmail connector gets its links rewritten** into
  `https://www.google.com/url?q=...` before it is sent (seen in his Gmail on
  2026-12-27), and tapping such a link shows Google's "Redirect Notice". Emails
  from the Gmail script, and test documents from Settings → Send yourself a
  test, are not touched. An assistant that sends through such a connector can
  leave the link out: Quick Sign finds the PDF in its Inbox by the subject.

### Automatic updates of the Gmail script (script v12)

From script v12 the script updates itself from this repository: every 6 hours,
and whenever the app is opened (at most every 6 hours) or Settings → Automatic
updates → Check for updates now is tapped. It writes the new `Code.gs` and the
permissions from `apps-script/appsscript.json` (keeping your own time zone and
web app settings), saves a version, and points your web app deployment at it,
so the web app address never changes. Google keeps every earlier version.

- **One-time setup** (Settings shows it with copy buttons): switch on the Apps
  Script API at script.google.com/home/usersettings; show `appsscript.json` in
  Project Settings and paste the manifest; paste the script; press Run and
  allow; deploy a New version.
- **What it can never do:** Google's permission screen. An update that needs a
  new permission is written but not put in use: the web app keeps the version
  before it, you get an email with the steps, and the timer puts it in use the
  first time it runs after you allow (it cannot run before).
- Updates come only from `main` of this repository, and only code that looks
  like Quick Sign (its version line, `doGet`, `authorizeQuickSign`) is written.
  Settings has an off switch.

### Send yourself a test

Settings → Send yourself a test: the app makes a small test PDF (your fields
and a "Test Signer" who is also you) and your Gmail script emails it to you,
with an **Open in Quick Sign** button and a `Signers:` line. Sign your part,
tap Complete, and it comes back to you as the other signer, by email and, with
your mobile number, by text: the whole path a signer sees, nobody else involved.

A PDF shared into Quick Sign from another app (Share → Quick Sign), or opened
with **Open a PDF**, gets the same guided signing; only Inbox documents have
**Complete**, the others end with **Save PDF**.

## 3. Other signers on the same PDF

Several people can sign **one** PDF, in turn, so every signature ends up in the
same file (not separate copies). It works with the Gmail script Inbox; through
Sign in with Google, the other signers' fields stay empty for now.

**Name each person's fields with their first name** in front:

| Who | Field names |
| --- | --- |
| The person whose Inbox it arrives in (signs first) | `sig_…`, `init_…`, `date_…` |
| Remi | `remi_sig_1`, `remi_init_1`, `remi_date_1` |
| Tom | `tom_sig_1`, `tom_date_1` |

The prefix is one word of letters and digits (`remi`, `tom2`), then `_`, then
`sig`, `init` or `date`. Case does not matter.

**Say who signs, in order, in the email** that carries the PDF, on a line of
its own starting with `Signers:`:

```
Subject: QuickSign: Second Amendment

Please sign.
Signers: Remi Gill <remi@example.com>, Tom Lee <tom@example.com>
```

The first word of each name matches the field prefix (`Remi Gill` → `remi_`).
The line lists only the people **after** the first signer, in signing order.
A name with no address, or a signer missing from the line, can be filled in
on the phone; a blank address skips that person.

What happens:

1. The first signer signs their own fields as usual. The other signers'
   fields show as grey boxes with their names.
2. **✓ Complete** asks "Who signs next", with the names and addresses from the
   `Signers:` line (editable) and the signer's own name as the others will see
   it. **Send to Remi** sends the PDF on; **Send back now** sends it back
   unfinished, as before.
3. The Gmail script emails Remi from the first signer's Gmail: subject
   `Please sign: Second Amendment`, a **Review and sign** link, and the PDF
   attached to read. The link opens Quick Sign in her browser (phone or
   computer; no app, no account), on her fields only. She draws her signature
   once (or taps **Type it**: her name is already filled in, and she picks one
   of five handwriting styles), fills each field and taps **✓ Finish**.
4. The next signer gets their own link with the PDF as it now stands, and so
   on.
5. After the last signer, the finished PDF (every signature in one file, named
   `<file>-signed.pdf`) is sent as the **reply on the original email thread**,
   with the text "Everyone has signed. The signed copy is attached.", and each
   signer gets **one** copy by email. No one gets two: a signer whose address
   is the first signer's own, or the address the reply goes to, or listed
   twice, gets no extra copy.

Each link works for one person, **once**, for **30 days**. A used or expired
link says so and opens nothing. The original email leaves the Inbox when it is
sent on (it is labelled `QuickSign-Done`).

### Setting the signers in the app (any PDF)

The sender can also set everything on the phone, for a PDF from anywhere (the
Inbox, Share, a scan, Open a PDF), with no field names prepared:

1. **Tools → Signers & order**: add each person (name and email). They sign in
   the order listed; **↑ / ↓** change it, **✕** removes someone.
2. Under each person, **Sign / Initial / Date** drops a spot for them on the
   page on screen; drag it into place (and **⤡** to resize). Spots become that
   person's fields in the copy sent to them, so their link guides them there.
   Someone with no spot marked signs wherever they choose.
3. **✉ Send** (or **✓ Complete** for an Inbox PDF) asks "Who signs next" with
   that order, and sends it on.

For an Inbox PDF the finished copy goes back on its email thread, as above.
For a PDF from anywhere else there is no thread: the finished copy is emailed
to the sender and to each signer, once each. Signers set in the app are kept
with the document, ahead of any `Signers:` line or field prefixes.

### The signing record and certificate

Every document sent on keeps a signing record in the sender's Gmail script:
who was sent it, opened it, signed or declined, when (Google's clock), the IP
address and device each signer's browser reported (the IP is looked up at
ipify.org by the browser, because Google's script cannot see it), and a
SHA-256 fingerprint of each version.

- The finished PDF ends with a **Certificate of completion** page (one page for
  a usual document): the document, its status, who sent it and when, then a
  card for each signer with their email and each step (sent the link, opened,
  signed) with its time, IP and device ("Chrome 146 on Android 15"), and the
  fingerprints (SHA-256) of the original document and the signed pages. The
  last signature is timed from that signer's device, as it was sent.
- The finished-copy emails carry the same certificate, laid out as an HTML
  email (a plain-text copy for mail apps that show only text), including the
  finished file's own SHA-256, so the file can be checked later. Copies,
  Google Drive and the tamper seal are on it too. Times are in the script's
  time zone (Apps Script: Project Settings → Time zone).
- Something Google has not given the script permission for (texting a link,
  saving to Drive) is said in words on the certificate, with a **Give the
  permission now** button. Script `v: 11`.

### Decline, cancel, reminders, and where each one stands

- **Decline**: a signer's page has a **Decline** button; they can say why. The
  sender is told (on the original thread, or by email), the link stops working,
  and the document shows as declined.
- **Out for signing** on the sender's home screen lists each document sent on:
  waiting for whom (and whether they opened it), signed by everyone, declined,
  cancelled or expired. Tapping one shows each signer, with **Remind now**
  (at most once an hour) and **Cancel this request** (the link stops working
  and the person it waits on is told).
- **Reminders** go by themselves: after 2 days without signing, the same link
  again, at most 3 times. The script sets itself a 12-hourly timer the first
  time it sends a PDF on (Google asks to allow it when the script is deployed).

### Templates

A lease, an addendum or any form you send often is set up once:

1. Open it, set **Tools → Signers & order**, and mark each person's spots.
2. **Tools → Save as template**, and name it ("Lease, 169 Thomas").
3. The home screen lists it under **Templates**. Tap it to start a new
   document: its own copy, with the same spots, the same signers in the same
   order, and any fixed text. The template itself never changes; **⋯** renames
   or deletes it (documents started from it are kept).

A template never keeps a signature, a drawing or a filled-in field: those
belong to one document. It keeps the signers' names but not their emails (the
next lease is someone else's), except your own. Saving under a template's name
again asks, then replaces it.

### Filed in Google Drive by property

With Google Drive on (Settings → Google Drive) and **Save automatically** on,
the finished copy of a document sent to other signers is saved by the Gmail
script when the last person signs, named "<document> - signed YYYY-MM-DD.pdf".
Your copy of the signing record says where.

**Folders by property** (Settings → Google Drive) picks the folder: a rule of
words and a folder, such as "169 Thomas" → "Sotrel Thomas LLC". The first rule
whose words are in the document's name or its email subject wins, and the copy
goes in that folder inside the Quick Sign folder (made the first time). No rule
matches: the Quick Sign folder itself. The same rules apply to every PDF you
export or complete. If Drive refuses (full, or the script's Drive permission
is gone), the finished copy still goes out by email and the record says it was
not saved.

### Signing links by text message (through BlueKeys)

Each signer can also get their signing link by text, from the BlueKeys number,
as well as by email. Gmail-script Inbox only.

- **Set up once:** in BlueKeys, Settings → Notifications → **Quick Sign: text
  the signing link** → Make a code → Copy. In Quick Sign, Settings → **Text
  signing links** → paste → Turn on text links. The code is kept by your Gmail
  script (never on the phone); Turn off forgets it. A new code in BlueKeys
  switches the old one off.
- **Per signer:** "Who signs next" has a **Mobile** box under each email. The
  email's Signers line can carry it after the address:
  `Signers: 1 Rasheed Brown <r@example.com> (973) 555-0123, 2 Michael Homere <m@example.com>`.
  A US mobile number only; anything else is refused before anything is sent.
  A number is remembered on the phone by its email address, never by "signer 1".
- **What they get:** "Sotrel Management: Michael Homere asks you to sign
  "Lease ...". Open it here: <link> Reply STOP to opt out." (BlueKeys writes
  the words; reminders say "reminder"). The email still goes. About 2 cents a
  text (2 segments), on the BlueKeys Twilio bill; BlueKeys texts at most 40 a
  day and 5 to one number, and never to a number that texted STOP.
- **The record says what happened:** "was texted the link", or "was not texted
  the link" with BlueKeys' reason (STOP, a wrong code, BlueKeys unreachable).
  Status shows "texted to …0123" (the last 4 digits only); other signers never
  see anyone's number.
- The script calls BlueKeys over the internet for this, so after the update
  Google asks you to allow external requests. It reports `v: 6`.

### In-person signing (hand over the phone)

On "Who signs next" (or Tools → Signers & order), each signer has **They are
here: sign in person on this phone**. Quick Sign switches to that person's
places to sign (yellow), with a bar saying who is signing. What they draw fills
this document only and is never kept among the phone's signatures. **Done,
hand it back** returns the phone; the document records who signed, when, the
IP the phone reports and the device. They are not asked again: Send goes on to
the next signer (the signing record says "signed in person, on the sender's
phone", and the certificate page lists them), and Complete on an Inbox
document says so in the reply. **Cancel** takes off what they put on. Script
`v: 9` for the record; the signing itself works with no script.

### Copies and access codes

- **Copies** (people who get the finished PDF and never sign: a CPA, a housing
  authority): "Who signs next" has a **Copies** list; **+ Add someone who gets
  a copy**. The email can carry them on a line of its own:
  `Copies: Anderson CPA <cpa@example.com>, Union County HA <ha@example.com>`.
  When everyone has signed, each gets one copy ("you do not need to sign
  anything"), and the signing record says so. Status lists them.
- **Access code** (optional, per signer): type it in the box under their email
  and give it to them yourself (by phone, in person). Their link asks for it
  before anything of the document is sent; their email says a code is needed
  and never prints it. The script keeps only a salted fingerprint of the code.
  Any case works; 4 to 20 letters, numbers or dashes. Five wrong tries lock
  the link; **Remind now** sends it again and unlocks it.
- Script `v: 8`.

### Signer uploads (photo ID, pay stubs)

- **Ask for files** (optional, per signer): "Who signs next" has a box under
  each signer, **Ask them to attach**, for example `Photo ID and 2 pay stubs`.
- Their signing page shows the ask and an **Attach files** button: PDFs and
  pictures (JPEG, PNG, HEIC, WebP, GIF), at most 6 files, 8 MB each, 18 MB in
  all. Anything else is refused by name. If you asked and they attach
  nothing, they are asked to confirm before finishing.
- The files go only to you: one email, "Files from NAME: title", as soon as
  that signer finishes. They are never sent to the next signer. The finished
  reply and your own copy carry them again, and the signing record says who
  attached what.
- Script `v: 10`.

### Bulk send (one PDF, a separate copy for each person)

- On "Who signs next", under the first signer, **Send separate copies to several
  people** turns their place into a list: one person per line, for example
  `Jose Alvarez, jose@example.com, (973) 555-0123` or
  `Rasheed Brown <rasheed@example.com>`. A mobile number after the address
  gets the link by text too. A repeated address is left out; a line with no
  address is named and Send waits.
- Each person gets their own request and their own link: nobody sees the
  others. Anyone after them (you, countersigning) signs each copy. Copies and
  "Ask them to attach" apply to every copy; an access code is per person, so
  it is not offered here.
- At most 25 at a time: a Gmail script can send about 100 emails a day, and
  each copy sends one now and more when it is finished.
- Each finished copy goes to you and that person by email. From the Inbox,
  the copies are not replies on that email (it would get one reply per
  person), and the email leaves Waiting for you on this phone.
- A copy that does not go is named, with **Try them again**. Each person's
  request has its own key, so trying again never sends anyone a second one.
- **Out for signing** shows the group as one row ("2 of 25 signed · 23
  waiting"). Tap it for each person, **Remind the ones not signed yet**, or one
  person's record (Remind, Cancel).
- No script update needed: it uses the same sending as one signer.

### Tamper seal (free, self-made certificate)

When everyone has signed, the finished PDF is sealed: a digital signature over
the whole file (a certification signature that allows no changes). If anyone
changes the file afterwards, Adobe Reader says it was altered since it was
signed. Gmail-script Inbox only (script `v: 7`).

- **Free, and the key stays in Google.** The Gmail script makes its own RSA key
  and certificate the first time it is needed and keeps them in its own
  properties. The key never leaves the Google account; the phone never sees it.
- **How it works.** The last signer's Quick Sign adds the signing certificate
  page, then an empty, invisible signature slot (8 KB); the script fills the
  slot with its signature over every byte but the slot. The record sent with
  the finished copy says "the finished file was sealed", and its
  "Finished file SHA-256" is the sealed file's. The certificate page prints the
  fingerprint of the signed pages.
- **Complete** on an Inbox document (sent straight back, no other signers) is
  sealed too.
- **Not verified, until trusted.** A self-made certificate is not on Adobe's
  trusted list, so Adobe shows the signer as "validity unknown / not verified"
  while still catching any change. Settings → **Tamper seal** → Show the seal
  certificate → Save the certificate gives a `.cer` file; in Adobe Reader:
  Preferences → Signatures → Identities & Trusted Certificates → Trusted
  Certificates → Import, then tick "Use this certificate as a trusted root" and
  "Certified documents". Adobe's green check for everyone needs a paid (AATL)
  certificate, which was not chosen.
- **When it is not sealed** (the signer's Quick Sign was out of date, or the file
  is over 15 MB), the finished copy still goes, and the record says it was not
  sealed and why. Phone PDF viewers mostly do not show digital signatures; Adobe
  Reader does.

### Starting a request from another system (BlueKeys)

A system that holds the script's address (its Web app URL, `.../exec`) and private
key (`TOKEN`, the same one the app uses) can start a request itself, the same way
the app does. It POSTs JSON. Apps Script answers 302 to
`script.googleusercontent.com`: follow it as a GET (a normal `fetch` does). The
HTTP status is always 200; read `ok` (`{ ok: false, error }` on a refusal,
`"unauthorized"` for a wrong token). Script v13 is needed for everything marked
v13 (`ping` answers `v: 13`), v16 for everything marked v16.

```json
{ "token": "<the script's private key>", "action": "route",
  "title": "Lease - 169 Thomas St Unit 3L", "name": "lease_agreement-signed.pdf",
  "url": "<the script's Web app URL>", "by": "Sotrel Management",
  "key": "<a key of your own: the same key within 6 hours sends nothing twice>",
  "pdf": "<base64 PDF, 25 MB at most>",
  "next": [ { "name": "Tagesia Rhodes", "email": "t@example.com", "phone": "9735550123", "code": "4821", "ask": "Photo ID" },
            { "name": "Michael Homere", "email": "michael@example.com" } ],
  "cc": [ { "name": "Anderson CPA", "email": "cpa@example.com" } ],
  "fields": [ { "page": 1, "x": 72, "y": 600, "w": 200, "h": 28, "type": "signature", "signer": 1 },
              { "page": 1, "x": 72, "y": 200, "w": 160, "h": 20, "type": "text", "signer": 1, "value": "Tagesia Rhodes", "label": "Print your name" },
              { "page": 9, "x": 300, "y": 600, "w": 60, "h": 22, "type": "initials", "signer": 2, "required": false } ],
  "test": true,
  "callback": { "url": "https://<system>/quicksign-webhook", "secret": "<shared secret>", "tag": "lease:<id>" } }
```

- **Signers** sign in the order listed, at most 10. A signer's `key` is what
  their fields are named by; with none (v13) it is their place: `signer1`,
  `signer2`, which is how SignWell tags (`{{s:1}}`, `{{t:2}}`) and placed fields
  name them. `phone` (a US mobile) is texted the link when texting is set up;
  `code` is an access code they type before the PDF opens (kept only as a
  salted fingerprint); `ask` asks them to attach files.
- **Fields placed by position (v13)**, instead of or beside tags in the PDF:
  `page` (1 = first), `x`, `y`, `w`, `h` in PDF points from the **top-left
  corner of the page as shown**, `type` (`signature`, `initials`, `date`,
  `text`, `checkbox`, `dropdown` with `options`), `signer` (1 = first in the
  order), `required` (default `true`; a signer cannot finish with a required
  field empty), `value` (a text or dropdown field starts filled with it, a
  checkbox starts ticked with `true`; the signer can change it), `label`. At
  most 150, kept beside the request (9 KB); the PDF itself is not changed.
- **`test: true` (v13)** marks it a test: the emails say TEST, every page of the
  signed copy says "TEST DOCUMENT - NOT A REAL AGREEMENT", and so does the
  certificate.
- **Consent (v13)**: each signer agrees to sign electronically once, before
  signing ("I agree", "Read the document first" or "Decline to sign"). It is
  recorded on Google's clock and shown on the certificate as "Agreed to sign
  electronically".

It answers `{ ok, ref, to, name, waiting, reminders, up }`, and from v13 also
`{ signer: { key, name, email }, step, of, link, needsCode, fields, test }`.
`ref` is the request's reference; `link` is the current signer's signing link.
Links exist one at a time: the next signer's link is made when it is their turn.

**Callbacks.** If `callback` is given, the script POSTs JSON to its `url` on
each step: `{ ref, event, title, status, at, tag, test }` plus:

| event | when | also |
| --- | --- | --- |
| `sent` (v13) | a signer's turn starts | `signer`, `step`, `of`, `link`, `needsCode` |
| `opened` (v13) | a signer first opens their link | `signer`, `step`, `of` |
| `consented` (v13) | a signer agrees to sign electronically | `signer` |
| `signed` | each signer finishes (not only the last) | `signer`, `sha256`, `step`, `of` |
| `reminded` (v13) | a reminder is sent by hand | as `sent` |
| `declined` | a signer declines | `signer`, `reason` |
| `void` | you cancel it | |
| `completed` | everyone has signed | `sha256`, `name`, `pdf` (base64, the certificate is its last page), `record`, `certificate` (v13, its text) |
| `verified` (v16) | a signer confirms their email with the code | `signer` |
| `reassigned` (v16) | a signer passes their turn to someone else | `from`, `to` (`{ name, email }` each), `reason`, `step`, `of`; then `sent` for the new person |
| `expired` (v16) | the link's time ran out | `step`, `of` |

A copy started from a public link (v16) carries `publicLink: "<link id>"` on every
callback.

From v13 a callback is signed: `X-QuickSign-Signature: t=<unix seconds>,v1=<hex
HMAC-SHA256(secret, t + "." + the raw body)>`. Check it against the raw body,
refuse a `t` more than 5 minutes off, compare in constant time. (Before v13 the
secret itself went in `X-QuickSign-Secret`.) Each callback is tried once; use
`status` as the record.

**Other actions**, each `{ token, action, ... }`:

- `status` with `refs` (50 at most): each request's `status` (`out`, `done`,
  `declined`, `void`, `expired`, `gone`), `step`, `of`, and each signer's
  `key`, `state` (`sent`, `opened`, `signed`, `declined`, `waiting`) and times
  (`opened`, `consented`, `signed`, `texted`), `cc`, `locked`, `test`.
- `void` with `ref`: cancels it; the link stops working and the person whose turn
  it was is told.
- `remind` with `ref`: sends the same link again (not within an hour of the last
  one; it also unlocks a link locked by five wrong access codes).
- `link` with `ref` (v13): the current signer's `link`, `signer`, `step`, `of`,
  `needsCode`, e.g. for a "Sign your lease" button. Only while it is `out`.
- `fetch` with `ref` (v14): the finished copy again, for a caller that missed the
  `completed` callback: `{ status: "done", name, sha256, pdf (base64), certificate,
  test }`. It is read from the email it went out in (or its Drive copy), and given
  back only if its SHA-256 is the one recorded when it finished. Before it is done:
  `{ status, test }` and no PDF. The record lasts 60 days after it finished; after
  that, and if that email was deleted, it says the copy was not found.

### What v16 adds (the free SignWell features)

Script v16 (`ping` answers `v: 16`, and `brand: { logo, replyTo }`). Everything
below is optional, and an older script ignores it, so check `v` before relying on
it. Nothing here costs anything: the email code goes by email, never by text.

**On `route`** (and `publish`, below):

```json
{ "expiresInDays": 7,
  "redirect": { "done": "https://<system>/thanks", "declined": "https://<system>/sorry" },
  "reassign": true,
  "lang": "es",
  "logo": "https://<system>/logo.png",
  "replyTo": "office@example.com",
  "next": [ { "name": "Tagesia Rhodes", "email": "t@example.com", "verify": "email", "lang": "es" } ],
  "groups": [ { "id": "term", "min": 1, "max": 1, "label": "Lease term" } ],
  "fields": [ "...see below..." ] }
```

- `expiresInDays` (1 to 30): the link stops working then, whoever's turn it is
  (without it, 30 days from when each signer's turn starts). The email says until
  when. `status` answers `expires` (milliseconds).
- `redirect`: https pages, 300 characters at most. The signer is taken there a
  moment after finishing (`done`) or declining (`declined`). `sdone` and
  `sdecline` answer `redirect` too.
- `reassign: true`: a signer may pass their turn to someone else (name, email,
  reason). The new person gets their own link, keeps the same signer key (the
  fields stay theirs), and still needs the email code if the first one did; an
  access code is not passed on. At most 3 times. The certificate shows who passed
  it to whom and why; `status` gives each signer's `passedFrom`.
- `lang` (`en`, `es`, `pt`), for everyone or per signer in `next`: their emails
  (signing, reminder, code, cancel) and their signing screens. Unset: emails in
  English, screens in the language of their phone if it is Spanish or Portuguese.
  The certificate stays English.
- `logo` (an https picture) and `replyTo`: on every email of this request. Set
  once for every request with `brand` (below), or per request here.
- `editableDates` (v17): signer keys, e.g. `["signer2"]`, whose date fields, from
  tags (`{{d:2}}`) or placed fields, they may change. Every other signer's date is
  the day they sign and is locked. A key that is not one of the request's signers
  is refused. `sget` tells the signer's page as `dateEditable`.
- `verify: "email"` on a signer: before the document opens, a 6-digit code is
  emailed to them (it works 10 minutes, 5 tries, at most 5 codes an hour). The
  `sent` callback, the route answer and `link` say `needsEmailCode: true`.
  Anything else for `verify` is refused (no text-message codes). The certificate
  shows "Confirmed their email with a code".

**Fields placed by position** take, besides v13's keys:

| key | what |
| --- | --- |
| `id` | a name other fields' rules use (letters, numbers, `-`, `_`; unique) |
| `showIf` | `{ "field": "<id>", "checked": true }`, `{ "field": "<id>", "equals": "Dog" }` or `{ "field": "<id>", "filled": true }`: the field shows only then. A hidden field is empty: whatever was put in it is taken out |
| `requireIf` | the same shape: the field is required only then (give it `"required": false`) |
| `group` | a checkbox's group `id` (declared in `groups`) |
| `validate` | on a text field: `"number"`, `"letters"`, `"email"`, `"phone"`, `"zip"`, or `{ "pattern": "<regex>", "message": "..." }` |
| `autofill` | on a text field: `"name"`, `"email"`, `"phone"`, `"company"`, `"title"`, `"address"`. Name and email come from the request, the rest from what the signer typed before on that phone |
| `editable` | on a date field: `true` lets the signer change it. Otherwise a date is the day they sign, on Google's clock, and cannot be changed |

Rules may only name fields of the same signer. `groups` are
`{ "id", "min" (default 0), "max" (default 1), "label" }`: `max: 1` is pick
one (picking another unpicks the first); a signer cannot finish below `min`.
Boxes with the same `label` fill together. Each is refused in words when wrong
(an unknown id, a group with no checkboxes, a pattern that does not compile).
In the stored compact form (what `sget` gives the signer's page) these are `id`,
`sh`, `rq` (`{ f, c | e | fl }`), `gr`, `va`, `af`, `ed`, and groups
`{ i, mn, mx, l }`.

**One public link** (`publish`, with the token): the same body as `route`, with
`next[0]` `{ "public": true, "lang": "es", "ask": "..." }` for whoever opens the
link, the people after them (a landlord countersigning) as usual, and `perDay`
(copies a day, default 20, at most 50). It answers `{ pid, link, perDay }`; the
link is `https://michaelhomere-spec.github.io/Quiksign/#public=<deploy id>~<pid>`.
Whoever opens it types their name and email, confirms the email with a code, and
signs their own copy, which is an ordinary request (its callbacks carry
`publicLink`). One copy per email address every 6 hours. `unpublish` with `pid`
turns it off (copies already sent still work); `pstatus` with `pids` gives each
link's `on`, `total`, `today`, `perDay`.

**`brand`** with `logo` and `replyTo` (either may be empty): the defaults for every
email. `ping` answers them as `brand`.

**Connecting a system in one paste.** In Quick Sign, Settings → Gmail Inbox (when
connected through a Gmail script) → **Copy connection code for BlueKeys** copies
`<Web app URL>#<private key>`, for example
`https://script.google.com/macros/s/AKfy...xyz/exec#0123...cdef`: the Web app URL
ending `/exec`, `#`, then the key (64 letters and digits today). The system splits
it at the `#`. If it ever leaks, run `newKey` in the script and connect again.

With no Inbox email to reply to, the finished copy goes to the script owner's
Gmail and to each signer, once each.

**To file the finished copy**, look on the original thread for a reply with
"Everyone has signed" and a PDF attached. A reply with only "Signed and
completed in Quick Sign" means it was sent back without the other signers.

A signer's optional `phone` (a US mobile number) is texted the link too, once
the BlueKeys code is set (above; `v: 6`). The Gmail script needs the version from 2026-12-26 for this (it answers `ping`
with `v: 5`; `v: 4` does all of it but file the finished copy in Drive; `v: 3`
sends to other signers without the record, decline, cancel, status or
reminders). An older script refuses, nothing is sent, and Settings → Gmail
Inbox shows how to update it.

