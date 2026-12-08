package com.sotrel.quicksign;

import android.app.Activity;
import android.content.ClipData;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.IntentSender;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.MediaStore;
import android.widget.Toast;

import androidx.core.content.FileProvider;

import com.google.mlkit.vision.documentscanner.GmsDocumentScanner;
import com.google.mlkit.vision.documentscanner.GmsDocumentScannerOptions;
import com.google.mlkit.vision.documentscanner.GmsDocumentScanning;
import com.google.mlkit.vision.documentscanner.GmsDocumentScanningResult;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.Locale;
import java.util.UUID;

/**
 * Scan a document (2026-12-08). Opens Google's ML Kit document scanner, which finds the
 * edges, straightens the page and can remove shadows, stains and fingers, all on the phone.
 * The PDF it makes is handed to Quick Sign the same way as Share → Quick Sign: a SEND to the
 * launcher, which Chrome posts to the page's share target (sw.js). (It went through "Open
 * with" first, which delivered nothing on his phone.)
 *
 * Google's launcher refuses a file from the app's own storage unless it is trusted
 * (LauncherActivity.isTrustedContentUri), so the scan carries a one-time token that only
 * this activity knows; see {@link #isOwnScan}.
 *
 * Opened by the page's Scan button (intent://scan#Intent;scheme=quicksign;...) or by the
 * "Scan a document" shortcut on the app icon.
 */
public class ScanActivity extends Activity {
    private static final int REQUEST_SCAN = 7301;
    static final String EXTRA_TOKEN = "com.sotrel.quicksign.SCAN_TOKEN";
    /** Sent as the share's text; the page's service worker reads it to know the PDF is a scan. */
    static final String SCAN_MARK = "quicksign-scan";
    private static final String PREFS = "quicksign_scan";
    private static final long TOKEN_LIFETIME_MS = 2 * 60 * 1000;
    private static final long KEEP_SCANS_MS = 24L * 60 * 60 * 1000;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        if (savedInstanceState != null) return; // the scanner is already open; wait for its result
        GmsDocumentScannerOptions options = new GmsDocumentScannerOptions.Builder()
                .setGalleryImportAllowed(true)
                .setPageLimit(50)
                .setResultFormats(GmsDocumentScannerOptions.RESULT_FORMAT_PDF)
                .setScannerMode(GmsDocumentScannerOptions.SCANNER_MODE_FULL)
                .build();
        GmsDocumentScanner scanner = GmsDocumentScanning.getClient(options);
        scanner.getStartScanIntent(this)
                .addOnSuccessListener(sender -> {
                    try {
                        startIntentSenderForResult(sender, REQUEST_SCAN, null, 0, 0, 0);
                    } catch (IntentSender.SendIntentException e) {
                        fail(e);
                    }
                })
                .addOnFailureListener(this::fail);
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != REQUEST_SCAN) return;
        if (resultCode != RESULT_OK || data == null) { finish(); return; } // backed out: nothing to do
        GmsDocumentScanningResult result = GmsDocumentScanningResult.fromActivityResultIntent(data);
        if (result == null || result.getPdf() == null) { fail(null); return; }
        try {
            File dir = new File(getCacheDir(), "scans");
            if (!dir.isDirectory() && !dir.mkdirs()) throw new IllegalStateException("no scans folder");
            File[] old = dir.listFiles();
            if (old != null) {
                for (File f : old) if (System.currentTimeMillis() - f.lastModified() > KEEP_SCANS_MS) f.delete();
            }
            String name = "Scan " + new SimpleDateFormat("yyyy-MM-dd HH.mm", Locale.US).format(new Date()) + ".pdf";
            File out = new File(dir, name);
            try (InputStream in = getContentResolver().openInputStream(result.getPdf().getUri());
                 OutputStream os = new FileOutputStream(out)) {
                if (in == null) throw new IllegalStateException("the scan could not be read");
                byte[] buf = new byte[64 * 1024];
                int n;
                while ((n = in.read(buf)) > 0) os.write(buf, 0, n);
            }
            Uri uri = FileProvider.getUriForFile(this, getString(R.string.providerAuthority), out);
            // A second copy in Downloads > Quick Sign (2026-12-08, third fix). Chrome posted the
            // scan's tag with no file twice on his phone, and nothing on this side can say why.
            // The scan now goes two ways, this app's own file and a Downloads copy (a different
            // provider, the one Gallery and Files share from), and the page reports which
            // arrived. If neither does, the page opens the file picker on the Downloads copy, so
            // a scan is never lost.
            Uri saved = saveToDownloads(out, name);
            String token = UUID.randomUUID().toString();
            prefs(this).edit()
                    .putString("token", token)
                    .putString("uri", uri.toString())
                    .putString("uri2", saved != null ? saved.toString() : null)
                    .putLong("at", System.currentTimeMillis())
                    .apply();
            ArrayList<Uri> streams = new ArrayList<>();
            streams.add(uri);
            if (saved != null && canHandOn(saved)) streams.add(saved);
            // Handed over the way Share -> Quick Sign does: a SEND to the launcher, which Chrome
            // posts to the page's share target (sw.js). The text says it is a scan and whether
            // the Downloads copy was made ("dl=1").
            Intent open = new Intent(streams.size() > 1 ? Intent.ACTION_SEND_MULTIPLE : Intent.ACTION_SEND);
            open.setClassName(this, getPackageName() + ".LauncherActivity");
            open.setType("application/pdf");
            if (streams.size() > 1) open.putParcelableArrayListExtra(Intent.EXTRA_STREAM, streams);
            else open.putExtra(Intent.EXTRA_STREAM, uri);
            open.putExtra(Intent.EXTRA_TEXT, SCAN_MARK + " dl=" + (saved != null ? 1 : 0));
            open.putExtra(EXTRA_TOKEN, token);
            ClipData clip = ClipData.newRawUri(name, uri);
            if (saved != null) clip.addItem(new ClipData.Item(saved));
            open.setClipData(clip);
            open.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(open);
        } catch (Exception e) {
            fail(e);
            return;
        }
        finish();
    }

    /**
     * Copies the scan to Downloads > Quick Sign (Android 10 and later; no permission needed for the
     * app's own files there). Returns its content URI, or null if it could not be saved; the scan
     * still goes the first way then.
     */
    private Uri saveToDownloads(File src, String name) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return null;
        Uri item = null;
        try {
            ContentResolver cr = getContentResolver();
            ContentValues v = new ContentValues();
            v.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
            v.put(MediaStore.MediaColumns.MIME_TYPE, "application/pdf");
            v.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/Quick Sign");
            v.put(MediaStore.MediaColumns.IS_PENDING, 1);
            item = cr.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
            if (item == null) return null;
            try (InputStream in = new java.io.FileInputStream(src);
                 OutputStream os = cr.openOutputStream(item)) {
                if (os == null) throw new IllegalStateException("no output");
                byte[] buf = new byte[64 * 1024];
                int n;
                while ((n = in.read(buf)) > 0) os.write(buf, 0, n);
            }
            ContentValues done = new ContentValues();
            done.put(MediaStore.MediaColumns.IS_PENDING, 0);
            cr.update(item, done, null, null);
            return item;
        } catch (Exception e) {
            if (item != null) {
                try { getContentResolver().delete(item, null, null); } catch (Exception ignored) { }
            }
            return null;
        }
    }

    /**
     * The launcher hands each shared file on to Chrome with grantUriPermission, which throws for a
     * URI this app may not grant, and that would end the whole hand-over. Try it here first; a copy
     * that cannot be handed on stays in Downloads for the file picker.
     */
    private boolean canHandOn(Uri item) {
        try {
            grantUriPermission("com.android.chrome", item, Intent.FLAG_GRANT_READ_URI_PERMISSION);
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    private void fail(Exception e) {
        String why = e != null && e.getMessage() != null ? ": " + e.getMessage() : "";
        Toast.makeText(this, "The scanner could not open" + why, Toast.LENGTH_LONG).show();
        finish();
    }

    private static SharedPreferences prefs(Context c) {
        return c.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    /** True only for the PDF this activity just made, opened with its own token, within two minutes. */
    static boolean isOwnScan(Context c, Uri uri, Intent intent) {
        if (uri == null || intent == null) return false;
        String token = intent.getStringExtra(EXTRA_TOKEN);
        if (token == null) return false;
        SharedPreferences p = prefs(c);
        String u = uri.toString();
        return token.equals(p.getString("token", null))
                && (u.equals(p.getString("uri", null)) || u.equals(p.getString("uri2", null)))
                && System.currentTimeMillis() - p.getLong("at", 0) < TOKEN_LIFETIME_MS;
    }
}
