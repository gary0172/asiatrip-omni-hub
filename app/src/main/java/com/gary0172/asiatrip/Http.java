package com.gary0172.asiatrip;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Map;

/** 簡單的 HTTP 呼叫（不跟隨轉址，避免金鑰被送到其他網站）。 */
final class Http {

    static final class Res {
        final int status;
        final String body;

        Res(int status, String body) {
            this.status = status;
            this.body = body;
        }
    }

    private Http() { }

    static Res request(String method, String url, Map<String, String> headers, String body,
                       int connectMs, int readMs) throws IOException {
        return request(method, url, headers, body, connectMs, readMs, null, null);
    }

    /** sf / hv 不為 null 時用於 https 連線（本地 AI 的憑證釘選）。 */
    static Res request(String method, String url, Map<String, String> headers, String body,
                       int connectMs, int readMs, javax.net.ssl.SSLSocketFactory sf,
                       javax.net.ssl.HostnameVerifier hv) throws IOException {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        if (c instanceof javax.net.ssl.HttpsURLConnection) {
            if (sf != null) ((javax.net.ssl.HttpsURLConnection) c).setSSLSocketFactory(sf);
            if (hv != null) ((javax.net.ssl.HttpsURLConnection) c).setHostnameVerifier(hv);
        }
        c.setInstanceFollowRedirects(false);
        c.setConnectTimeout(connectMs);
        c.setReadTimeout(readMs);
        c.setRequestMethod(method);
        c.setRequestProperty("User-Agent", "AsiaTripOmniHub-Android");
        if (headers != null) for (Map.Entry<String, String> h : headers.entrySet()) c.setRequestProperty(h.getKey(), h.getValue());
        if (body != null) {
            c.setDoOutput(true);
            c.setRequestProperty("Content-Type", "application/json; charset=utf-8");
            try (OutputStream out = c.getOutputStream()) {
                out.write(body.getBytes(StandardCharsets.UTF_8));
            }
        }
        int status = c.getResponseCode();
        InputStream in = status >= 400 ? c.getErrorStream() : c.getInputStream();
        String text = in == null ? "" : readAll(in);
        c.disconnect();
        return new Res(status, text);
    }

    static String readAll(InputStream in) throws IOException {
        try (InputStream s = in) {
            ByteArrayOutputStream bos = new ByteArrayOutputStream();
            byte[] buf = new byte[32 * 1024];
            int n;
            while ((n = s.read(buf)) != -1) bos.write(buf, 0, n);
            return bos.toString(StandardCharsets.UTF_8.name());
        }
    }
}
