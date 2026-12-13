package com.gary0172.asiatrip;

import android.content.Context;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.os.Build;

import org.json.JSONObject;

import java.io.IOException;
import java.security.MessageDigest;
import java.util.HashMap;
import java.util.Map;

/**
 * Google 地點 API（Places API New）文字搜尋：列出地區飯店、Google 評分與評論數。
 * 金鑰只存在手機，只送往 places.googleapis.com，並附上 App 套件名稱與簽章，
 * 讓使用者可在 Google Cloud 把金鑰限制為只有這個 App 能用。
 */
class PlacesApi {

    private static final String PREFS = "places_api";
    private static final String KEY = "key";
    private static final String URL = "https://places.googleapis.com/v1/places:searchText";
    private static final String FIELDS = "places.id,places.displayName,places.formattedAddress,places.location,"
            + "places.rating,places.userRatingCount,places.googleMapsUri,nextPageToken";

    private final SharedPreferences prefs;
    private final String pkg;
    private final String certSha1;

    PlacesApi(Context ctx) {
        prefs = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        pkg = ctx.getPackageName();
        certSha1 = signingSha1(ctx);
    }

    boolean hasKey() {
        return !prefs.getString(KEY, "").isEmpty();
    }

    String keyHint() {
        String k = prefs.getString(KEY, "");
        return k.length() <= 4 ? k : "••••" + k.substring(k.length() - 4);
    }

    void clear() {
        prefs.edit().remove(KEY).apply();
    }

    /** 用最便宜的欄位（只取地點編號）測試金鑰，成功才儲存。 */
    void testAndSave(String key) throws Exception {
        key = key == null ? "" : key.trim();
        if (key.length() < 20) throw new IOException("請貼上完整的 Google API 金鑰");
        JSONObject body = new JSONObject().put("textQuery", "Tokyo hotel").put("pageSize", 1);
        post(key, "places.id", body);
        prefs.edit().putString(KEY, key).apply();
    }

    /** 參數：textQuery、minRating（選填）、pageToken（選填）。 */
    String search(String paramsJson) throws Exception {
        String key = prefs.getString(KEY, "");
        if (key.isEmpty()) throw new IOException("尚未設定 Google 地點 API 金鑰");
        JSONObject in = new JSONObject(paramsJson);
        String q = in.optString("textQuery", "").trim();
        if (q.isEmpty() || q.length() > 200) throw new IOException("搜尋文字不正確");
        JSONObject body = new JSONObject()
                .put("textQuery", q)
                .put("languageCode", "zh-TW")
                .put("regionCode", "TW")
                .put("includedType", "lodging")
                .put("strictTypeFiltering", true)
                .put("pageSize", 20);
        double minRating = in.optDouble("minRating", 0);
        if (minRating > 0 && minRating <= 5) body.put("minRating", minRating);
        String token = in.optString("pageToken", "");
        if (!token.isEmpty()) body.put("pageToken", token);
        return post(key, FIELDS, body);
    }

    private String post(String key, String fields, JSONObject body) throws Exception {
        Map<String, String> h = new HashMap<>();
        h.put("X-Goog-Api-Key", key);
        h.put("X-Goog-FieldMask", fields);
        h.put("X-Android-Package", pkg);
        if (certSha1 != null) h.put("X-Android-Cert", certSha1);
        Http.Res r = Http.request("POST", URL, h, body.toString(), 15000, 30000);
        if (r.status >= 400) {
            String msg = "HTTP " + r.status;
            try {
                JSONObject e = new JSONObject(r.body).optJSONObject("error");
                if (e != null) msg = e.optString("message", msg);
            } catch (Exception ignored) { }
            throw new IOException(msg);
        }
        return r.body;
    }

    @SuppressWarnings("deprecation")
    private static String signingSha1(Context ctx) {
        try {
            PackageManager pm = ctx.getPackageManager();
            Signature[] sigs;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                PackageInfo pi = pm.getPackageInfo(ctx.getPackageName(), PackageManager.GET_SIGNING_CERTIFICATES);
                sigs = pi.signingInfo.getApkContentsSigners();
            } else {
                sigs = pm.getPackageInfo(ctx.getPackageName(), PackageManager.GET_SIGNATURES).signatures;
            }
            if (sigs == null || sigs.length == 0) return null;
            byte[] d = MessageDigest.getInstance("SHA-1").digest(sigs[0].toByteArray());
            StringBuilder sb = new StringBuilder();
            for (byte b : d) sb.append(String.format("%02X", b));
            return sb.toString();
        } catch (Exception e) {
            return null;
        }
    }
}
