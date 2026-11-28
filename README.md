# PDF Quick Sign

A small phone app for signing PDFs. Share a PDF to it from any app, drop in your saved signature, add text or today's date, then export a signed PDF or JPEG images.

It's an installable web app (PWA). No server, no account: everything runs on the phone, and your signature is stored only in the phone's browser storage.

## Features
- **Share to app**: shows up in the Android Share menu for PDFs once installed
- **Saved signatures**: keep several (e.g. Michael, Remi, Initials). Redraw, rename or delete any of them. Upload a photo instead of drawing and the paper background is removed
- **Sign / Text / Date**: drag to move, blue handle to resize, red × to delete, ✎ or tap again to edit text
- **Draw**: write or draw freehand on any page in black, blue or red, with thin, medium or thick lines, plus Undo
- **Auto-save**: every document you open is saved with your signatures and text. Close the app anytime and pick up from *Recent documents*
- **Trash**: deleted documents and signatures stay for 30 days and can be restored
- **Export PDF**: keeps the original PDF (sharp text) and adds your signature and text
- **Export JPEG**: one image per page
- Share or save the result to Downloads
- Works offline after the first load

## Install on Android
1. Open the GitHub Pages link in **Chrome**
2. Chrome menu (⋮) → **Install app** (or **Add to Home screen** → Install)
3. Open a PDF anywhere → Share → **Quick Sign**

## Hosting
GitHub Pages: Settings → Pages → Source: *Deploy from a branch* → `main` / `(root)`.

## Files
- `index.html`, `style.css`, `app.js`: the app
- `sw.js`: offline cache and the Share-menu receiver
- `manifest.json`: app name, icons, share target
- `vendor/`: pdf.js 3.11.174 (renders pages) and pdf-lib 1.17.1 (writes the PDF)

## Notes
- Added text uses Helvetica, so it only supports Latin characters in the PDF export.
- Clearing Chrome's site data for this app deletes the saved signatures. Draw them again under "My signatures".

## Inbox (DocuSign-style signing requests)
An assistant (or anyone) emails a PDF to your Gmail with **QuickSign** in the subject. It shows up under **📥 Inbox** in the app. Sign it, tap **✓ Complete**, and the signed PDF is sent back as a reply on the same email thread.

Set up once with `apps-script/QuickSignInbox.gs`:
1. Create a new Apps Script project at script.google.com, paste the file, save.
2. Deploy → New deployment → Web app. Execute as **Me**, access **Anyone**. Copy the Web app URL.
3. Run `setup()`. It emails you a connect link. Open it on your phone and paste the Web app URL.

Optional: `sendTestRequest()` emails you a sample document, and `testList()` logs what's waiting.
