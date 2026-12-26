# Guided signing in Quick Sign

Quick Sign walks the signer through a PDF one field at a time, like DocuSign:
it opens on the first field, the signer taps **Sign here** (or the yellow box),
and it scrolls to the next field until every field is done. Then **✓ Complete**
(Inbox documents) or **⬇ Save PDF**.

This page is for whoever *prepares* the PDFs (a person or an AI assistant):
how to name the fields, and how to deliver a PDF to the Quick Sign Inbox.

## 1. Name the fields

Add ordinary **AcroForm form fields** to the PDF where each mark should go.
Quick Sign reads the field's **name** and its **rectangle** on the page.

| Field name starts with | What Quick Sign puts there |
| --- | --- |
| `sig_` (or `signature_`) | the signer's saved signature |
| `init_` (or `initial_`, `initials_`) | the signer's saved initials (drawn once, then reused) |
| `date_` | today's date, as `MM/DD/YYYY` |

Rules, all checked by Quick Sign's tests:

- **Only the start of the name matters**, case ignored. Use the rest to keep
  names unique: `sig_member_1`, `init_page_3`, `date_member_1`.
  For a field inside a group (`agreement.sig_member_1`) the last part counts.
- **Any field type works**: a text field is simplest. A signature (`/Sig`)
  field works too.
- **Order is reading order**: page by page, top to bottom, left to right
  (fields within 1% of the page height of each other count as one line).
  The number in the name does not set the order.
- **The rectangle is the spot.** A signature is scaled to fit the field's width,
  sits on the field's bottom edge, and may stand up to 1.6 times the field's
  height (more for very thin fields). The date is written inside the field.
- **Suggested sizes** (PDF points, 72 to the inch): signature 200 × 28,
  initials 60 × 22, date 110 × 20.
- **Fields for someone else** (a co-signer, a witness, a notary): give them a
  name that does **not** start with `sig_`, `init_` or `date_`, for example
  `witness_sig_1` or `notary_date_1`. Quick Sign leaves those alone. A guided
  field can also be skipped with **Skip**.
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

A PDF shared into Quick Sign from another app (Share → Quick Sign), or opened
with **Open a PDF**, gets the same guided signing; only Inbox documents have
**Complete**, the others end with **Save PDF**.
