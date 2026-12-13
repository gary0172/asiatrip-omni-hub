package com.gary0172.asiatrip;

import android.content.Context;
import android.content.SharedPreferences;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.IOException;
import java.net.URL;
import java.util.HashMap;
import java.util.Map;

/**
 * 使用者自己架設的 AI（llama.cpp llama-server 等 OpenAI 相容 API）。
 * 只接受 https；網址、金鑰、模型存在手機，金鑰不會交給網頁端。
 */
class LocalAi {

    private static final String PREFS = "local_ai";

    private final SharedPreferences prefs;

    LocalAi(Context ctx) {
        prefs = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    /** 統一成 https://主機[:埠]/…/v1 的形式。 */
    static String normalize(String raw) throws IOException {
        String s = raw == null ? "" : raw.trim();
        while (s.endsWith("/")) s = s.substring(0, s.length() - 1);
        if (s.endsWith("/chat/completions")) s = s.substring(0, s.length() - "/chat/completions".length());
        if (s.endsWith("/models")) s = s.substring(0, s.length() - "/models".length());
        URL u;
        try {
            u = new URL(s);
        } catch (Exception e) {
            throw new IOException("網址格式不正確");
        }
        if (!"https".equalsIgnoreCase(u.getProtocol())) throw new IOException("只接受 https:// 開頭的網址");
        if (u.getHost() == null || u.getHost().isEmpty()) throw new IOException("網址格式不正確");
        if (!s.endsWith("/v1")) s = s + "/v1";
        return s;
    }

    /** 沒有重新輸入金鑰、但網址相同時，沿用已儲存的金鑰。 */
    private String resolveKey(String base, String key) {
        key = key == null ? "" : key.trim();
        if (key.isEmpty() && base.equals(prefs.getString("url", ""))) key = prefs.getString("key", "");
        return key;
    }

    private static Map<String, String> auth(String key) {
        Map<String, String> h = new HashMap<>();
        h.put("Accept", "application/json");
        if (!key.isEmpty()) h.put("Authorization", "Bearer " + key);
        return h;
    }

    private static String check(Http.Res r) throws IOException {
        if (r.status == 401 || r.status == 403) throw new IOException("金鑰錯誤或沒有權限（HTTP " + r.status + "）");
        if (r.status >= 400) {
            String msg = "HTTP " + r.status;
            try {
                JSONObject j = new JSONObject(r.body);
                Object e = j.opt("error");
                if (e instanceof JSONObject) msg = ((JSONObject) e).optString("message", msg);
                else if (e instanceof String) msg = (String) e;
            } catch (Exception ignored) { }
            throw new IOException(msg);
        }
        return r.body;
    }

    /** 讀取模型清單（GET /v1/models）。 */
    String models(String url, String key) throws Exception {
        String base = normalize(url);
        return check(Http.request("GET", base + "/models", auth(resolveKey(base, key)), null, 10000, 20000));
    }

    /** 送出只要求回覆幾個字的測試，成功才儲存設定。 */
    void testAndSave(String url, String key, String model) throws Exception {
        String base = normalize(url);
        String k = resolveKey(base, key);
        if (model == null || model.trim().isEmpty()) throw new IOException("請先選擇模型");
        JSONObject body = new JSONObject()
                .put("model", model.trim())
                .put("messages", new JSONArray().put(new JSONObject().put("role", "user").put("content", "Reply with: OK")))
                .put("max_tokens", 3)
                .put("temperature", 0)
                .put("stream", false);
        String res = check(Http.request("POST", base + "/chat/completions", auth(k), body.toString(), 10000, 120000));
        if (new JSONObject(res).optJSONArray("choices") == null) throw new IOException("回應格式不是 OpenAI 相容格式");
        prefs.edit().putString("url", base).putString("key", k).putString("model", model.trim()).apply();
    }

    boolean enabled() {
        return !prefs.getString("url", "").isEmpty() && !prefs.getString("model", "").isEmpty();
    }

    String config() {
        try {
            String k = prefs.getString("key", "");
            return new JSONObject()
                    .put("enabled", enabled())
                    .put("url", prefs.getString("url", ""))
                    .put("model", prefs.getString("model", ""))
                    .put("hasKey", !k.isEmpty())
                    .put("keyHint", k.length() <= 4 ? "" : "••••" + k.substring(k.length() - 4))
                    .toString();
        } catch (Exception e) {
            return "{}";
        }
    }

    void clear() {
        prefs.edit().clear().apply();
    }

    /** 對話（POST /v1/chat/completions），回傳原始 JSON。 */
    String chat(String messagesJson, int maxTokens) throws Exception {
        if (!enabled()) throw new IOException("尚未設定本地 AI");
        JSONObject body = new JSONObject()
                .put("model", prefs.getString("model", ""))
                .put("messages", new JSONArray(messagesJson))
                .put("max_tokens", Math.max(1, Math.min(maxTokens, 2000)))
                .put("temperature", 0.2)
                .put("stream", false);
        String base = prefs.getString("url", "");
        return check(Http.request("POST", base + "/chat/completions", auth(prefs.getString("key", "")),
                body.toString(), 10000, 180000));
    }
}
