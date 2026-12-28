# Giving Quick Sign to other people

Each person uses Quick Sign with their own Google account. Nothing they do goes
through the owner's Gmail, Drive or phone, and there is no Quick Sign server:
the app talks straight to Google from their phone.

| | Where it lives |
| --- | --- |
| Signature and initials | On their phone only (drawn under **My signatures**) |
| Documents they open | On their phone only |
| Inbox | Their own Gmail: emails with **QuickSign** in the subject and a PDF attached |
| Signed copies | A reply on the same email thread, from their Gmail |
| Google Drive (optional) | A "Quick Sign" folder in their own Drive |

## The owner's part, once (Google Cloud)

Quick Sign's sign-in uses the owner's Google Cloud project ("Quick Sign", the
same one that runs Google Drive saving). While that project is in **Testing**,
Google lets in only the people listed as test users.

1. **Turn on the Gmail API**: console.cloud.google.com → the Quick Sign project
   → **APIs & Services → Library** → search "Gmail API" → **Enable**.
2. **Add the Gmail permission**: **Google Auth Platform → Data access → Add or
   remove scopes** → tick (or paste)
   `https://www.googleapis.com/auth/gmail.modify` → **Update → Save**.
3. **Add each person**: **Google Auth Platform → Audience → Test users → Add
   users** → their Gmail address → **Save**. Up to 100 people.

That is all. Nobody else needs a Google Cloud project, a script or a key.

What they will see, because the project is in Testing:

- Google shows **"Google hasn't verified this app"**. They tap **Continue**.
- Google's permission screen says Quick Sign can **read, compose and send
  email** and **change labels**. That is the narrowest Gmail permission that
  allows replying on a thread and labelling it. Quick Sign itself only searches
  for emails with QuickSign in the subject and a PDF attached, replies on those
  threads, and labels them `QuickSign-Done`.
- Google may ask them to approve again about once a week while the project is
  in Testing. Each approval lasts an hour on the phone; after that Quick Sign
  asks Google again with no screen when it can, or shows a **Sign in with
  Google** button.

Going past 100 people, or removing the warning, needs Google to verify the app
for a restricted permission (a paid security review). Not set up.

## Their part (about two minutes)

1. **Install Quick Sign.**
   - Android: download the app from
     <https://github.com/michaelhomere-spec/Quiksign/releases/latest/download/quicksign.apk>
     and install it (Android asks to allow installs from Chrome once).
   - iPhone or a computer: open <https://michaelhomere-spec.github.io/Quiksign/>.
     On iPhone, Safari → Share → **Add to Home Screen**.
   - The owner can send both links at once: Settings → **Share Quick Sign**.
2. **Connect their Gmail**: open Quick Sign → the gear (Settings) → **Gmail
   Inbox** → **Sign in with Google** → pick their account → **Continue** past
   the warning → **Allow**. The Inbox opens and says
   "Connected: their address".
3. **Draw their signature and initials** under **My signatures** (or the first
   time a document asks for them).
4. **Optional, Google Drive**: Settings → **Google Drive** → Sign in with
   Google, to keep a copy of every signed PDF in their Drive.

## Hooking up their own AI assistant

Any assistant that can send email (Muse, a Gmail agent, a script) works the
same way as the owner's: it emails a PDF to the person's Gmail with
**QuickSign** in the subject, and gets the signed copy back as a reply on that
thread.

In Quick Sign: Settings → **Your AI assistant** → **Copy** (or Share), and paste
the text into the assistant's instructions once. It names their own address,
the subject word and the field names. The field rules are in
[GUIDED_SIGNING.md](GUIDED_SIGNING.md).

Having other people sign the same PDF after them (section 3 of that guide)
needs the Gmail script for now: through Sign in with Google, the other
signers' fields stay empty and Complete sends the PDF back as it is.

## The owner's own setup

Unchanged. A phone connected through the Gmail script (Settings shows
"Connected through your Gmail script") keeps using it. **Sign in with Google**
is offered only on a phone that is not connected yet.

The script from 2026-12-26 adds sending a PDF on to other signers (see
[GUIDED_SIGNING.md](GUIDED_SIGNING.md), section 3) and its own check against
sending the same signed copy twice. To get it, paste
`apps-script/QuickSignInbox.gs` over the old code, save, press **Run**
(`authorizeQuickSign` is already picked) and allow what Google asks, then **Deploy →
Manage deployments → the pencil (Edit) → Version: New version → Deploy**
(Settings → Gmail Inbox copies the script and shows these steps when it is
needed). The Web app URL stays the same. Without it, everything else works as
before; only sending to other signers is refused, and nothing is sent.
