package com.sotrel.quicksign;

import android.app.Activity;
import android.content.ClipData;
import android.content.Context;
import android.content.Intent;
import android.content.IntentSender;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Bundle;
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
            String token = UUID.randomUUID().toString();
            prefs(this).edit()
                    .putString("token", token)
                    .putString("uri", uri.toString())
                    .putLong("at", System.currentTimeMillis())
                    .apply();
            // Handed over the way Share → Quick Sign does (2026-12-08, second fix). Open with
            // (file handling, launchQueue) delivered no file on his phone, even with the app
            // started afresh: Chrome reloaded the page and nothing came. Sharing posts the PDF to
            // the page's share target as the page loads (sw.js), whether or not Quick Sign was
            // already open. The text "quicksign-scan" tells the page it is a scan.
            Intent open = new Intent(Intent.ACTION_SEND);
            open.setClassName(this, getPackageName() + ".LauncherActivity");
            open.setType("application/pdf");
            open.putExtra(Intent.EXTRA_STREAM, uri);
            open.putExtra(Intent.EXTRA_TEXT, SCAN_MARK);
            open.putExtra(EXTRA_TOKEN, token);
            open.setClipData(ClipData.newRawUri(name, uri));
            open.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(open);
        } catch (Exception e) {
            fail(e);
            return;
        }
        finish();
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
        return token.equals(p.getString("token", null))
                && uri.toString().equals(p.getString("uri", null))
                && System.currentTimeMillis() - p.getLong("at", 0) < TOKEN_LIFETIME_MS;
    }
}
