# PDF Quick Sign

A small phone app for signing PDFs. Share a PDF to it from any app, drop in your saved signature, add text or today's date, then export a signed PDF or JPEG images.

It's an installable web app (PWA). No server, no account: everything runs on the phone, and your signature is stored only in the phone's browser storage.

## Features
- **Share to app**: shows up in the Android Share menu for PDFs once installed
- **Saved signatures**: keep several (e.g. Michael, Remi, Initials). Redraw, rename or delete any of them. Upload a photo instead of drawing and the paper background is removed
- **Type it**: instead of drawing, type your name (it is filled in for you; on a signing link it is the signer's name, and initials for an initials field) and pick one of five handwriting styles. The fonts are free and open-license and come with the app: see [fonts/README.md](fonts/README.md)
- **Sign / Text / Date**: drag to move, blue handle to resize, red × to delete, ✎ or tap again to edit text
- **Guided signing**: a PDF with form fields named `sig_*`, `init_*` or `date_*` opens on the first one; each tap fills one (your signature, your initials, today's date) and scrolls to the next until all are done. See [docs/GUIDED_SIGNING.md](docs/GUIDED_SIGNING.md) for the field names and how to send a PDF to the Inbox
- **Draw**: write or draw freehand on any page in black, blue or red, with thin, medium or thick lines, plus Undo
- **Auto-save**: every document you open is saved with your signatures and text. Close the app anytime and pick up from *Recent documents*
- **Trash**: deleted documents and signatures stay for 30 days and can be restored
- **Export PDF**: keeps the original PDF (sharp text) and adds your signature and text
- **Export JPEG**: one image per page
- Share or save the result to Downloads
- Works offline after the first load

### Tools (2026-12-08)
- **Scan a document**: in the Android app, Google's document scanner (ML Kit) finds the edges, straightens the page and removes shadows, stains and fingers; many pages make one PDF. Long-press the app icon for "Scan a document". In a browser, Scan takes photos instead.
- **Scan look**: a scan arrives cleaned up like CamScanner's: black & white with white paper, dark edges and fingers at the border removed, highlighter shown as a box with its writing. "Change look" (or Tools → Scan look) switches to Clean color, Gray or As scanned; each starts from the scan as it came. The last look picked is used for the next scan.
- **Photos to PDF**: pick or take photos; *Clean* evens out shadows and makes the paper white, or choose Gray or Black & white
- **Tools menu** (🧰 in the editor):
  - Mark up: highlight, box, circle, arrow, stamps (Approved, Paid, Received...), **Redact** and **Blur**. A page with Redact or Blur becomes a picture when exported, so the covered words are gone for good
  - Pages: reorder, rotate, delete, add PDFs or photos (merge), split a two-page spread in half, save some pages as a new document, and Undo
  - ID card copy: front and back of a card on one page at its real size
  - Make searchable / Copy text: reads scanned pages on the phone (English, Spanish, Portuguese) and adds invisible words so the PDF can be searched and copied
  - Watermark and page numbers, shown on the pages and added when exporting
- **After exporting a PDF**: *Make smaller* (photos inside saved at about 150 dpi) and *Add password* (AES-256). A locked PDF opened in Quick Sign asks for its password
- **QR code** reader on the home screen (Chrome on Android)
- Libraries in `vendor/`, licences beside them: Tesseract.js 7 and its language data (Apache-2.0), qpdf compiled to WebAssembly (ISC; qpdf is Apache-2.0)

## Install on Android
1. Open the GitHub Pages link in **Chrome**
2. Chrome menu (⋮) → **Install app** (or **Add to Home screen** → Install)
3. Open a PDF anywhere → Share → **Quick Sign**

## Open with (Android app)
Chrome on Android cannot put an installed web app on the **Open with** list. The Android app in `android/` (Google's Bubblewrap, a Trusted Web Activity) can: tap a PDF in Gmail or Downloads → **Open with** → **Quick Sign**, and it opens ready to sign.
- Install: https://github.com/michaelhomere-spec/Quiksign/releases/latest/download/quicksign.apk (built by `.github/workflows/android-app.yml`, run by hand from the Actions tab).
- It opens this site in Chrome, so saved signatures carry over.
- Chrome hands it the PDF only once the site is verified: `https://michaelhomere-spec.github.io/.well-known/assetlinks.json` must list the app's key fingerprint (in each release's notes). That file lives in the `michaelhomere-spec.github.io` repo, with a `.nojekyll` so GitHub Pages serves `.well-known`.
- One signing key for every build, so a new version installs over the old one as an update. It is made on the first run that has the repo secret `QS_SIGNING_PASSPHRASE` (20+ characters, set in Settings → Secrets and variables → Actions) and kept in the repo only locked with it (`android/signing/quicksign.p12.enc`). Without the secret a build uses a throwaway key and the old app must be uninstalled first. Add the key's fingerprint to assetlinks.json once.
- Regenerate `android/` with Bubblewrap (`@bubblewrap/core`) after changing `manifest.json`.
- After regenerating, take `.pdf` out of the share filter's types (`twa-manifest.json`, `app/build.gradle`, `AndroidManifest.xml`): Bubblewrap copies it from `share_target`, and Android refuses to install an app with a file type that has no slash. The build checks for it.

## Hosting
GitHub Pages: Settings → Pages → Source: *Deploy from a branch* → `main` / `(root)`.

## Files
- `index.html`, `style.css`, `app.js`: the app
- `tools.js`: scanning, photos, the Tools menu, page tools, reading text, watermark, page numbers, smaller PDFs, passwords, QR
- `drive.js`: Settings, Google sign-in, and saving PDFs to Google Drive
- `gmail.js`: the Inbox through Google sign-in (Gmail API, from the phone)
- `sw.js`: offline cache and the Share-menu receiver
- `manifest.json`: app name, icons, share target, file handler (Open with)
- `android/`: the Android app for Open with, generated by Bubblewrap
- `vendor/`: pdf.js 3.11.174 (renders pages), pdf-lib 1.17.1 (writes the PDF), `tesseract/` (reads text), `qpdf/` (passwords, tidying)

## Notes
- Added text uses Helvetica, so it only supports Latin characters in the PDF export.
- Clearing Chrome's site data for this app deletes the saved signatures. Draw them again under "My signatures".

## Inbox (DocuSign-style signing requests)
An assistant (or anyone) emails a PDF to your Gmail with **QuickSign** in the subject. It shows up under **📥 Inbox** in the app. Sign it, tap **✓ Complete**, and the signed PDF is sent back as a reply on the same email thread.

**Text links** (2026-12-26): with the code from BlueKeys pasted in Settings → Text signing links, a signer given a mobile number also gets their signing link by text from the BlueKeys number (about 2 cents a text). [docs/GUIDED_SIGNING.md](docs/GUIDED_SIGNING.md#signing-links-by-text-message-through-bluekeys).

**In-person signing** (2026-12-26): hand your phone to a signer; they sign their own places with their own signature (never kept on your phone), and the record says they signed in person. [docs/GUIDED_SIGNING.md](docs/GUIDED_SIGNING.md#in-person-signing-hand-over-the-phone).

**Copies and access codes** (2026-12-26): people who only get the finished copy (a CPA, a housing authority), and a code a signer must type before their link opens (you give it to them; only a fingerprint is kept). [docs/GUIDED_SIGNING.md](docs/GUIDED_SIGNING.md#copies-and-access-codes).

**Signer uploads** (2026-12-26): ask a signer to attach files (photo ID, pay stubs); their signing page has an Attach files button, and the files come only to you, by email and with the finished copy. [docs/GUIDED_SIGNING.md](docs/GUIDED_SIGNING.md#signer-uploads-photo-id-pay-stubs).

**Bulk send** (2026-12-26): one PDF, a separate copy for each person on a list (up to 25), each with their own link; Out for signing shows them as one group with how many signed. [docs/GUIDED_SIGNING.md](docs/GUIDED_SIGNING.md#bulk-send-one-pdf-a-separate-copy-for-each-person).

**The Gmail script updates itself** (2026-12-28, script v12): after a one-time setup (Settings → Automatic updates), a merged change reaches your Apps Script within hours, with no pasting. Only Google's own permission screen, when an update needs something new, stays yours. Settings → Send yourself a test emails you a test document from your own Gmail. [docs/GUIDED_SIGNING.md](docs/GUIDED_SIGNING.md#automatic-updates-of-the-gmail-script-script-v12).

**For BlueKeys** (2026-12-28, script v13): a request can place fields by position (page, x, y, size, type, signer, required, a starting value), mark itself a test, and get each signer's link back (`link`); each signer agrees to sign electronically once before signing (on the certificate), required fields must be filled on a signing link, and callbacks (sent, opened, consented, signed, completed ...) are signed with HMAC-SHA256. The contract: [docs/GUIDED_SIGNING.md](docs/GUIDED_SIGNING.md#starting-a-request-from-another-system-bluekeys).

**Tamper seal** (2026-12-26, free): when everyone has signed, the Gmail script seals the finished PDF with a digital signature over the whole file (its own key, kept in its own properties), so Adobe Reader shows it as altered if anything changes afterwards. [docs/GUIDED_SIGNING.md](docs/GUIDED_SIGNING.md#tamper-seal-free-self-made-certificate).

**Sign now link** (2026-12-26): the email can carry `https://michaelhomere-spec.github.io/Quiksign/#inbox=<file name, URL-encoded>`. Tapping it opens that document straight in Quick Sign, ready to sign: the newest unsigned Inbox PDF with that file name (else that subject). The link holds only the file name; the Inbox key stays on the phone. Details: [docs/GUIDED_SIGNING.md](docs/GUIDED_SIGNING.md#a-sign-now-link-in-the-email).

**Other signers on the same PDF** (2026-12-26, Gmail script only): fields named `remi_sig_1` are Remi's, and a `Signers: Remi Gill <remi@example.com>` line in the email gives her address and the order. After you sign, Complete sends the same PDF to Remi with a link that opens Quick Sign in her browser (no app or account); after the last signer, the finished PDF is the reply on the original thread, and each signer gets one copy. For any PDF, **Tools → Signers & order** sets signer 1, 2, 3… with their emails and marks where each signs, then **✉ Send**. Details: [docs/GUIDED_SIGNING.md](docs/GUIDED_SIGNING.md#3-other-signers-on-the-same-pdf).

**Sign in with Google** (anyone, 2026-12-26): Settings → **Gmail Inbox** → Sign in with Google. Quick Sign reads that person's own Gmail from their phone, with no script and nothing passing through anyone else. Settings → **Your AI assistant** gives the words to paste into their assistant. Giving Quick Sign to other people, and the owner's one-time Google Cloud steps (Gmail API on, each person added as a test user): [docs/SHARING.md](docs/SHARING.md).

**Through a Gmail script** (the original setup, still supported). Set up once with `apps-script/QuickSignInbox.gs`:
1. Create a new Apps Script project at script.google.com, paste the file, save.
2. Deploy → New deployment → Web app. Execute as **Me**, access **Anyone**. Copy the Web app URL.
3. Run `setup()`. It emails you a connect link. Open it on your phone and paste the Web app URL.

Optional: `sendTestRequest()` emails you a sample document, and `testList()` logs what's waiting.

## Google Drive (Settings → Google Drive)
**Sign in with Google** (on since 2026-12-08: `GOOGLE_CLIENT_ID` in `drive.js` is the Quick Sign client): anyone taps Sign in with Google, approves Google's screen, and Quick Sign saves straight to a folder in their Drive. Access is `drive.file`: only files Quick Sign itself saves, nothing else in their Drive. There is no server: Google sends the person back with a one-hour key, so after an hour a save asks for one tap (Google answers with no screen when it can). The key stays on their phone.

To turn it on, once, in Google Cloud (console.cloud.google.com): make a project, enable the Google Drive API, set up the OAuth consent screen (External, scope `drive.file`, add each person's Gmail as a test user while it is in Testing), then create an OAuth client of type Web application with the JavaScript origin `https://michaelhomere-spec.github.io` and the redirect URI `https://michaelhomere-spec.github.io/Quiksign/`. Put its Client ID in `GOOGLE_CLIENT_ID` (a client ID is not a secret). Publishing beyond 100 test users needs a domain Google accepts; a github.io address may not be.

**Through the Gmail script** (for someone who already set up the Inbox):
Signed PDFs can be saved to one folder in your Google Drive ("Quick Sign" unless you type another). It goes through the same Apps Script as the Inbox, so there is no second sign-in. With **Save automatically** on, every PDF you export or complete is saved there; saving the same document again replaces its earlier copy (the old one goes to the Drive trash, after the new one is saved). **Save to Google Drive** on the export screen saves one by hand. PDFs only, 30 MB at most. The script only writes into that folder and only replaces copies it saved there.

**Folders by property** (in the same card): a rule such as "169 Thomas" → "Sotrel Thomas LLC" puts every PDF whose name or email subject has those words in that folder inside the Quick Sign folder. A document sent to other signers is filed there by the script when the last person signs, as "<document> - signed YYYY-MM-DD.pdf".

**Templates**: Tools → Save as template keeps a document's signer spots, signers and fixed text (never a signature or a filled field, never a signer's email but your own). The home screen lists them; tap one to start a new document from it. See `docs/GUIDED_SIGNING.md`.

A script set up before December 2026 needs one update (Settings shows these steps and copies the new script for you): paste `apps-script/QuickSignInbox.gs` over the old code and save, press **Run** (`authorizeQuickSign` is the first function, so it is already picked) and allow everything Google asks, then **Deploy → Manage deployments → the pencil (Edit) → Version: New version → Deploy**. Deploying a new version never asks for a permission the old code did not use; running a function does (2026-12-27: texts and Drive were refused until then). Settings shows an **Allow** button when the script reports a permission is missing. The Web app URL stays the same, so the Inbox stays connected.
