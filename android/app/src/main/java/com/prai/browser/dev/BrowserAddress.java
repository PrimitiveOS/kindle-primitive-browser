package com.prai.browser.dev;

import android.net.Uri;

import java.util.Locale;

final class BrowserAddress {
    private BrowserAddress() {}

    static boolean isWebUrl(String value) {
        if (value == null) {
            return false;
        }
        for (int index = 0; index < value.length(); index++) {
            if (Character.isISOControl(value.charAt(index)) || Character.isWhitespace(value.charAt(index))) {
                return false;
            }
        }
        String lower = value.toLowerCase(Locale.US);
        if (!lower.startsWith("https://") && !lower.startsWith("http://")) {
            return false;
        }
        Uri uri = Uri.parse(value);
        String host = uri.getHost();
        return host != null && !host.isEmpty() && uri.getUserInfo() == null;
    }

}
