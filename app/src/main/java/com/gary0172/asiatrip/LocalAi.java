package com.gary0172.asiatrip;

import android.content.Context;
import android.content.SharedPreferences;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.net.URL;
import java.security.KeyStore;
import java.security.MessageDigest;
import java.security.cert.CertificateException;
import java.security.cert.X509Certificate;
import java.util.HashMap;
import java.util.Map;

import javax.net.ssl.HostnameVerifier;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLSocket;
import javax.net.ssl.SSLSocketFactory;
import javax.net.ssl.TrustManager;
import javax.net.ssl.TrustManagerFactory;
import javax.net.ssl.X509TrustManager;

/**
 * 使用者自己架設的 AI（llama.cpp llama-server 等 OpenAI 相容 API）。
 * 只接受 https；網址、金鑰、模型存在手機，金鑰不會交給網頁端。
 * 自簽憑證：使用者比對指紋並同意後，只信任「這台主機的這一張憑證」（憑證釘選），
 * 其他所有連線仍使用系統預設的憑證驗證。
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
        return check(send("GET", base, "/models", auth(resolveKey(base, key)), null, 20000));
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
        String res = check(send("POST", base, "/chat/completions", auth(k), body.toString(), 120000));
        if (new JSONObject(res).optJSONArray("choices") == null) throw new IOException("回應格式不是 OpenAI 相容格式");
        prefs.edit().putString("url", base).putString("key", k).putString("model", model.trim()).apply();
        // 釘選的憑證只保留給目前使用的主機
        if (!hostPort(base).equals(prefs.getString("pin_host", ""))) prefs.edit().remove("pin").remove("pin_host").apply();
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
                    .put("pinned", !prefs.getString("pin", "").isEmpty())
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
        return check(send("POST", base, "/chat/completions", auth(prefs.getString("key", "")),
                body.toString(), 180000));
    }

    // ------------------------------------------------------------ 憑證釘選

    private static String hostPort(String base) throws IOException {
        URL u = new URL(base);
        return u.getHost().toLowerCase() + ":" + (u.getPort() == -1 ? 443 : u.getPort());
    }

    private Http.Res send(String method, String base, String path, Map<String, String> h, String body,
                          int readMs) throws Exception {
        String pin = prefs.getString("pin", "");
        if (!pin.isEmpty() && hostPort(base).equals(prefs.getString("pin_host", ""))) {
            final String expected = pin;
            HostnameVerifier hv = (host, session) -> {
                try {
                    java.security.cert.Certificate[] chain = session.getPeerCertificates();
                    if (chain.length > 0 && expected.equalsIgnoreCase(sha256(chain[0].getEncoded()))) return true;
                } catch (Exception ignored) { }
                return javax.net.ssl.HttpsURLConnection.getDefaultHostnameVerifier().verify(host, session);
            };
            return Http.request(method, base + path, h, body, 10000, readMs, pinnedFactory(expected), hv);
        }
        return Http.request(method, base + path, h, body, 10000, readMs);
    }

    /** 指紋與釘選相同才放行；不同時交給系統預設驗證（例如伺服器改用正式憑證）。 */
    private static SSLSocketFactory pinnedFactory(String pin) throws Exception {
        TrustManagerFactory tmf = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm());
        tmf.init((KeyStore) null);
        X509TrustManager sys = null;
        for (TrustManager t : tmf.getTrustManagers()) if (t instanceof X509TrustManager) sys = (X509TrustManager) t;
        final X509TrustManager system = sys;
        X509TrustManager tm = new X509TrustManager() {
            @Override
            public void checkClientTrusted(X509Certificate[] chain, String authType) throws CertificateException {
                throw new CertificateException("not supported");
            }

            @Override
            public void checkServerTrusted(X509Certificate[] chain, String authType) throws CertificateException {
                if (chain != null && chain.length > 0 && pin.equalsIgnoreCase(sha256(chain[0].getEncoded()))) return;
                if (system == null) throw new CertificateException("憑證指紋不符");
                system.checkServerTrusted(chain, authType);
            }

            @Override
            public X509Certificate[] getAcceptedIssuers() {
                return system != null ? system.getAcceptedIssuers() : new X509Certificate[0];
            }
        };
        SSLContext ctx = SSLContext.getInstance("TLS");
        ctx.init(null, new TrustManager[]{tm}, null);
        return ctx.getSocketFactory();
    }

    static String sha256(byte[] der) throws CertificateException {
        try {
            byte[] d = MessageDigest.getInstance("SHA-256").digest(der);
            StringBuilder sb = new StringBuilder();
            for (byte b : d) sb.append(String.format("%02X", b));
            return sb.toString();
        } catch (Exception e) {
            throw new CertificateException(e);
        }
    }

    /**
     * 只做 TLS 交握、讀取伺服器憑證給使用者比對，不送出任何資料或金鑰。
     * （這裡刻意不驗證憑證，因為目的就是把憑證內容拿給使用者確認。）
     */
    String fetchCert(String url) throws Exception {
        String base = normalize(url);
        URL u = new URL(base);
        int port = u.getPort() == -1 ? 443 : u.getPort();
        final X509Certificate[][] got = new X509Certificate[1][];
        X509TrustManager capture = new X509TrustManager() {
            @Override
            public void checkClientTrusted(X509Certificate[] chain, String authType) throws CertificateException {
                throw new CertificateException("not supported");
            }

            @Override
            public void checkServerTrusted(X509Certificate[] chain, String authType) {
                got[0] = chain;
            }

            @Override
            public X509Certificate[] getAcceptedIssuers() {
                return new X509Certificate[0];
            }
        };
        SSLContext ctx = SSLContext.getInstance("TLS");
        ctx.init(null, new TrustManager[]{capture}, null);
        try (Socket raw = new Socket()) {
            raw.connect(new InetSocketAddress(u.getHost(), port), 10000);
            raw.setSoTimeout(10000);
            try (SSLSocket s = (SSLSocket) ctx.getSocketFactory().createSocket(raw, u.getHost(), port, true)) {
                s.startHandshake();
            }
        }
        if (got[0] == null || got[0].length == 0) throw new IOException("伺服器沒有提供憑證");
        X509Certificate c = got[0][0];
        String fp = sha256(c.getEncoded());
        String old = hostPort(base).equals(prefs.getString("pin_host", "")) ? prefs.getString("pin", "") : "";
        return new JSONObject()
                .put("sha256", fp)
                .put("host", hostPort(base))
                .put("subject", c.getSubjectX500Principal().getName())
                .put("issuer", c.getIssuerX500Principal().getName())
                .put("notAfter", new java.text.SimpleDateFormat("yyyy-MM-dd", java.util.Locale.US).format(c.getNotAfter()))
                .put("selfSigned", c.getSubjectX500Principal().equals(c.getIssuerX500Principal()))
                .put("changed", !old.isEmpty() && !old.equalsIgnoreCase(fp))
                .toString();
    }

    /** 使用者確認指紋後呼叫：之後只信任這台主機的這一張憑證。 */
    void trustCert(String url, String sha256) throws Exception {
        String fp = sha256 == null ? "" : sha256.replace(":", "").trim().toUpperCase();
        if (!fp.matches("[0-9A-F]{64}")) throw new IOException("指紋格式不正確");
        prefs.edit().putString("pin", fp).putString("pin_host", hostPort(normalize(url))).apply();
    }
}
