package com.gary0172.asiatrip;

import android.content.Context;
import android.content.SharedPreferences;
import android.net.Uri;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Iterator;
import java.util.regex.Pattern;

/**
 * SerpApi（Google 機票 / Google 飯店）查詢。API 金鑰只存在手機的 SharedPreferences，
 * 不會交給網頁端，也只會送往 serpapi.com。
 */
class FlightApi {

    private static final String PREFS = "flight_api";
    private static final String KEY_SERP = "serpapi_key";
    private static final String SEARCH_URL = "https://serpapi.com/search.json";
    private static final String ACCOUNT_URL = "https://serpapi.com/account.json";
    /** 網頁端只能使用 Google 機票 / Google 飯店，且只能帶入這些參數。 */
    private static final Pattern ALLOWED_ENGINE = Pattern.compile("google_flights|google_hotels");
    private static final Pattern ALLOWED_PARAM = Pattern.compile(
            "departure_id|arrival_id|outbound_date|return_date|type|travel_class|currency|hl|gl|adults"
                    + "|stops|sort_by|departure_token|booking_token|show_hidden|deep_search"
                    + "|q|check_in_date|check_out_date|property_token|rating|hotel_class|next_page_token");

    private final SharedPreferences prefs;

    FlightApi(Context ctx) {
        prefs = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    String key() {
        return prefs.getString(KEY_SERP, "");
    }

    boolean hasKey() {
        return !key().isEmpty();
    }

    void setKey(String k) {
        prefs.edit().putString(KEY_SERP, k == null ? "" : k.trim()).apply();
    }

    /** 只回傳末 4 碼給畫面顯示。 */
    String keyHint() {
        String k = key();
        return k.length() <= 4 ? k : "••••" + k.substring(k.length() - 4);
    }

    /** 執行 Google 機票查詢，回傳 SerpApi 原始 JSON 字串。 */
    String search(String paramsJson) throws Exception {
        if (!hasKey()) throw new IOException("尚未設定 SerpApi 金鑰");
        JSONObject p = new JSONObject(paramsJson);
        String engine = p.optString("engine", "google_flights");
        if (!ALLOWED_ENGINE.matcher(engine).matches()) throw new IOException("不支援的查詢類型");
        Uri.Builder b = Uri.parse(SEARCH_URL).buildUpon().appendQueryParameter("engine", engine);
        for (Iterator<String> it = p.keys(); it.hasNext(); ) {
            String name = it.next();
            if (ALLOWED_PARAM.matcher(name).matches()) b.appendQueryParameter(name, p.getString(name));
        }
        b.appendQueryParameter("api_key", key());
        return get(b.build().toString());
    }

    /** 查詢帳號剩餘次數（不計入查詢額度）。 */
    String account() throws Exception {
        if (!hasKey()) throw new IOException("尚未設定 SerpApi 金鑰");
        return get(Uri.parse(ACCOUNT_URL).buildUpon().appendQueryParameter("api_key", key()).build().toString());
    }

    private static String get(String url) throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setConnectTimeout(15000);
        c.setReadTimeout(60000);
        c.setRequestProperty("User-Agent", "AsiaTripOmniHub-Android");
        int status = c.getResponseCode();
        InputStream in = status >= 400 ? c.getErrorStream() : c.getInputStream();
        String body = in == null ? "" : readAll(in);
        if (status >= 400) {
            String msg = "HTTP " + status;
            try { msg = new JSONObject(body).optString("error", msg); } catch (Exception ignored) { }
            throw new IOException(msg);
        }
        return body;
    }

    /**
     * Google 機票的訂票連結需以 POST 送出，這裡取得轉址後的實際網址，
     * 讓系統瀏覽器可以直接開啟訂票網站。失敗時回傳 null。
     */
    static String resolveBookingUrl(String url, String postData) {
        try {
            HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
            c.setInstanceFollowRedirects(false);
            c.setConnectTimeout(15000);
            c.setReadTimeout(20000);
            c.setRequestProperty("User-Agent",
                    "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Mobile Safari/537.36");
            if (postData != null && !postData.isEmpty()) {
                c.setRequestMethod("POST");
                c.setDoOutput(true);
                c.setRequestProperty("Content-Type", "application/x-www-form-urlencoded");
                try (OutputStream out = c.getOutputStream()) {
                    out.write(postData.getBytes(StandardCharsets.UTF_8));
                }
            }
            int status = c.getResponseCode();
            String loc = c.getHeaderField("Location");
            c.disconnect();
            if (status >= 300 && status < 400 && loc != null) {
                return new URL(new URL(url), loc).toString();
            }
            return (postData == null || postData.isEmpty()) ? url : null;
        } catch (Exception e) {
            return null;
        }
    }

    private static String readAll(InputStream in) throws IOException {
        try (InputStream s = in) {
            ByteArrayOutputStream bos = new ByteArrayOutputStream();
            byte[] buf = new byte[32 * 1024];
            int n;
            while ((n = s.read(buf)) != -1) bos.write(buf, 0, n);
            return bos.toString(StandardCharsets.UTF_8.name());
        }
    }
}
