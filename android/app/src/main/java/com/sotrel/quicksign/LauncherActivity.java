/*
 * Copyright 2020 Google Inc.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *      http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */
package com.sotrel.quicksign;

import android.content.Intent;
import android.content.pm.ActivityInfo;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;

import androidx.annotation.Nullable;



public class LauncherActivity
        extends com.google.androidbrowserhelper.trusted.LauncherActivity {
    

    

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // A scan (ScanActivity) says, in the share's text, which of its files this app trusts
        // before Google's launcher filters them (2026-12-08): "t=1,1" is one digit per file. The
        // page's service worker reports the text, so a scan that arrives with no file shows
        // whether this app dropped it or Chrome did.
        Intent in = getIntent();
        if (in != null && in.hasExtra(ScanActivity.EXTRA_TOKEN)) {
            String text = in.getStringExtra(Intent.EXTRA_TEXT);
            if (text != null && text.startsWith(ScanActivity.SCAN_MARK)) {
                StringBuilder t = new StringBuilder();
                for (Uri u : streamsOf(in)) {
                    if (t.length() > 0) t.append(',');
                    t.append(ScanActivity.isOwnScan(this, Uri.parse(u.toString()), in) ? '1' : '0');
                }
                in.putExtra(Intent.EXTRA_TEXT, text + " t=" + t + " sdk=" + Build.VERSION.SDK_INT);
            }
        }
        super.onCreate(savedInstanceState);
        // Setting an orientation crashes the app due to the transparent background on Android 8.0
        // Oreo and below. We only set the orientation on Oreo and above. This only affects the
        // splash screen and Chrome will still respect the orientation.
        // See https://github.com/GoogleChromeLabs/bubblewrap/issues/496 for details.
        if (Build.VERSION.SDK_INT > Build.VERSION_CODES.O) {
            setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED);
        } else {
            setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED);
        }
    }

    private static java.util.List<Uri> streamsOf(Intent in) {
        java.util.List<Uri> out = new java.util.ArrayList<>();
        try {
            if (Intent.ACTION_SEND_MULTIPLE.equals(in.getAction())) {
                java.util.ArrayList<Uri> l = in.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
                if (l != null) out.addAll(l);
            } else {
                Uri u = in.getParcelableExtra(Intent.EXTRA_STREAM);
                if (u != null) out.add(u);
            }
        } catch (Exception ignored) { }
        return out;
    }

    // A PDF from Scan (ScanActivity) is in this app's own storage, which Google's launcher
    // refuses by default. Trust it only when it carries the scan's one-time token.
    @Override
    protected boolean isTrustedContentUri(@Nullable Uri uri) {
        if (ScanActivity.isOwnScan(this, uri, getIntent())) return true;
        return super.isTrustedContentUri(uri);
    }

    // A file launch (Open with, or a scan) gets a page address of its own (2026-12-08):
    // ?scanned=<time> for a scan, ?opened=<time> otherwise. The file-handling address is the
    // app's start page, so a launch while Quick Sign is open went to the page already showing
    // and could be treated as a reload, which carries no file. The page reads the mark too:
    // a scan that does not arrive is said instead of nothing happening (app.js).
    @Override
    protected Uri getLaunchingUrl() {
        Uri uri = super.getLaunchingUrl();
        Uri data = getIntent() != null ? getIntent().getData() : null;
        if (uri == null || data == null || !"content".equalsIgnoreCase(data.getScheme())) return uri;
        boolean scan = ScanActivity.isOwnScan(this, data, getIntent());
        return uri.buildUpon()
                .appendQueryParameter(scan ? "scanned" : "opened", String.valueOf(System.currentTimeMillis()))
                .build();
    }
}
