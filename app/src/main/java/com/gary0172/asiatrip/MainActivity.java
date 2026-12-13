package com.gary0172.asiatrip;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.graphics.Color;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;

import org.json.JSONObject;

/**
 * AsiaTrip Omni Hub — WebView 封裝。
 * 網頁放在 assets/index.html（由 scripts/prepare_web.py 從原始 .htm 產生）。
 */
public class MainActivity extends Activity {

    private static final String START_URL = "file:///android_asset/index.html";
    private static final int COLOR_LIGHT = Color.parseColor("#f8fafc");
    private static final int COLOR_DARK = Color.parseColor("#0b1120");

    private WebView webView;
    private FrameLayout root;
    private long lastBackPress = 0;
    private boolean isDark = false;
    private UpdateManager updater;
    private FlightApi flightApi;
    private PlacesApi placesApi;
    private LocalAi localAi;

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        root = new FrameLayout(this);
        root.setBackgroundColor(COLOR_LIGHT);
        webView = new WebView(this);
        webView.setBackgroundColor(COLOR_LIGHT);
        root.addView(webView, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        setContentView(root);

        setupInsets();

        WebSettings s = webView.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);          // localStorage：主題、收藏清單
        s.setAllowFileAccess(true);
        s.setSupportMultipleWindows(false);    // target="_blank" 交給 shouldOverrideUrlLoading
        s.setTextZoom(100);                    // 已移除網頁字體縮放，固定不受系統字級影響以免破版
        s.setMediaPlaybackRequiresUserGesture(true);

        webView.addJavascriptInterface(new Bridge(), "AndroidBridge");
        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return handleUrl(request.getUrl());
            }
        });

        updater = new UpdateManager(this);
        flightApi = new FlightApi(this);
        placesApi = new PlacesApi(this);
        localAi = new LocalAi(this);

        if (savedInstanceState != null) {
            webView.restoreState(savedInstanceState);
        } else {
            webView.loadUrl(START_URL);
            // 冷啟動時自動檢查 GitHub 是否有新版（可在「設定」關閉）
            if (updater.isAutoUpdate()) root.postDelayed(() -> updater.check(false), 2500);
        }
    }

    /** 外部網址（航空官網、訂房網、Google Maps）一律交給系統開啟：瀏覽器或 Google Maps App。 */
    private boolean handleUrl(Uri uri) {
        String scheme = uri.getScheme() == null ? "" : uri.getScheme();
        if (scheme.equals("file")) return false;
        try {
            Intent intent = new Intent(Intent.ACTION_VIEW, uri);
            intent.addCategory(Intent.CATEGORY_BROWSABLE);
            startActivity(intent);
        } catch (ActivityNotFoundException e) {
            Toast.makeText(this, R.string.no_app_for_link, Toast.LENGTH_SHORT).show();
        }
        return true;
    }

    /** 避開狀態列、瀏海與底部手勢列（Android 15 起強制 edge-to-edge）。 */
    private void setupInsets() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            getWindow().setDecorFitsSystemWindows(false);
        }
        root.setOnApplyWindowInsetsListener((v, insets) -> {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                Insets bars = insets.getInsets(WindowInsets.Type.systemBars()
                        | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                v.setPadding(bars.left, bars.top, bars.right, bars.bottom);
                return WindowInsets.CONSUMED;
            }
            return insets;
        });
    }

    /** 依網頁深淺主題同步系統列顏色與圖示明暗。 */
    @SuppressWarnings("deprecation")
    private void applySystemBars(boolean dark) {
        isDark = dark;
        int color = dark ? COLOR_DARK : COLOR_LIGHT;
        root.setBackgroundColor(color);
        webView.setBackgroundColor(color);
        Window w = getWindow();
        if (Build.VERSION.SDK_INT < 35) {
            w.setStatusBarColor(color);
            w.setNavigationBarColor(color);
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            WindowInsetsController c = w.getInsetsController();
            if (c != null) {
                int mask = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                        | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
                c.setSystemBarsAppearance(dark ? 0 : mask, mask);
            }
        } else {
            View d = w.getDecorView();
            int flags = d.getSystemUiVisibility();
            int light = View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
            d.setSystemUiVisibility(dark ? (flags & ~light) : (flags | light));
        }
    }

    /** 通知網頁端顯示／更新「新版本」視窗。 */
    void sendUpdateEvent(JSONObject ev) {
        if (webView == null) return;
        webView.evaluateJavascript("window.__onUpdateEvent && window.__onUpdateEvent(" + ev.toString() + ")", null);
    }

    /** 把更新狀態顯示在「設定」分頁。 */
    void reportUpdateStatus(String msg) {
        if (webView == null) return;
        webView.evaluateJavascript(
                "window.__onUpdateStatus && window.__onUpdateStatus(" + JSONObject.quote(msg) + ")", null);
    }

    private class Bridge {
        @JavascriptInterface
        public void onTheme(String theme) {
            runOnUiThread(() -> applySystemBars("dark".equals(theme)));
        }

        @JavascriptInterface
        public String getVersionName() {
            return updater.currentName();
        }

        @JavascriptInterface
        public boolean isAutoUpdate() {
            return updater.isAutoUpdate();
        }

        @JavascriptInterface
        public void setAutoUpdate(boolean enabled) {
            updater.setAutoUpdate(enabled);
        }

        @JavascriptInterface
        public void checkForUpdate() {
            runOnUiThread(() -> updater.check(true));
        }

        @JavascriptInterface
        public void updateInstall() {
            runOnUiThread(() -> updater.install());
        }

        @JavascriptInterface
        public void updateSkip() {
            runOnUiThread(() -> updater.skip());
        }

        @JavascriptInterface
        public void updateCancel() {
            updater.cancel();
        }

        // ---------------- 即時機票（SerpApi / Google 機票）----------------

        @JavascriptInterface
        public boolean hasFlightKey() {
            return flightApi.hasKey();
        }

        @JavascriptInterface
        public String getFlightKeyHint() {
            return flightApi.keyHint();
        }

        @JavascriptInterface
        public void setFlightKey(String key) {
            flightApi.setKey(key);
        }

        /** 非同步查詢；結果以 window.__flightApiCallback(reqId, ok, body) 回傳。 */
        @JavascriptInterface
        public void flightSearch(String reqId, String paramsJson) {
            new Thread(() -> {
                try {
                    deliver(reqId, true, flightApi.search(paramsJson));
                } catch (Exception e) {
                    deliver(reqId, false, e.getMessage() == null ? "查詢失敗" : e.getMessage());
                }
            }, "flight-search").start();
        }

        @JavascriptInterface
        public void flightAccount(String reqId) {
            new Thread(() -> {
                try {
                    deliver(reqId, true, flightApi.account());
                } catch (Exception e) {
                    deliver(reqId, false, e.getMessage() == null ? "查詢失敗" : e.getMessage());
                }
            }, "flight-account").start();
        }

        // ---------------- Google 地點 API（飯店清單、評分、評論數）----------------

        @JavascriptInterface
        public boolean hasPlacesKey() {
            return placesApi.hasKey();
        }

        @JavascriptInterface
        public String getPlacesKeyHint() {
            return placesApi.keyHint();
        }

        @JavascriptInterface
        public void clearPlacesKey() {
            placesApi.clear();
        }

        @JavascriptInterface
        public void placesTestSave(String reqId, String key) {
            async(reqId, () -> { placesApi.testAndSave(key); return "ok"; });
        }

        @JavascriptInterface
        public void placesSearch(String reqId, String paramsJson) {
            async(reqId, () -> placesApi.search(paramsJson));
        }

        // ---------------- 本地 AI（OpenAI 相容，例如 llama.cpp）----------------

        @JavascriptInterface
        public String aiGetConfig() {
            return localAi.config();
        }

        @JavascriptInterface
        public void aiClear() {
            localAi.clear();
        }

        @JavascriptInterface
        public void aiModels(String reqId, String url, String key) {
            async(reqId, () -> localAi.models(url, key));
        }

        @JavascriptInterface
        public void aiTestSave(String reqId, String url, String key, String model) {
            async(reqId, () -> { localAi.testAndSave(url, key, model); return localAi.config(); });
        }

        @JavascriptInterface
        public void aiFetchCert(String reqId, String url) {
            async(reqId, () -> localAi.fetchCert(url));
        }

        /** 回傳空字串表示成功，否則為錯誤訊息。 */
        @JavascriptInterface
        public String aiTrustCert(String url, String sha256) {
            try {
                localAi.trustCert(url, sha256);
                return "";
            } catch (Exception e) {
                return e.getMessage() == null ? "無法信任憑證" : e.getMessage();
            }
        }

        @JavascriptInterface
        public void aiChat(String reqId, String messagesJson, int maxTokens) {
            async(reqId, () -> localAi.chat(messagesJson, maxTokens));
        }

        /** 開啟訂票網站：先解析 Google 轉址，失敗時改開 fallbackUrl。 */
        @JavascriptInterface
        public void openBooking(String url, String postData, String fallbackUrl) {
            new Thread(() -> {
                String target = FlightApi.resolveBookingUrl(url, postData);
                String finalUrl = target != null ? target : fallbackUrl;
                if (finalUrl == null || finalUrl.isEmpty()) return;
                runOnUiThread(() -> handleUrl(Uri.parse(finalUrl)));
            }, "open-booking").start();
        }
    }

    private void async(String reqId, java.util.concurrent.Callable<String> task) {
        new Thread(() -> {
            try {
                deliver(reqId, true, task.call());
            } catch (Exception e) {
                String m = e.getMessage();
                if (e instanceof java.net.UnknownHostException) m = "找不到主機，請確認網址";
                else if (e instanceof java.net.SocketTimeoutException) m = "連線逾時";
                else if (e instanceof javax.net.ssl.SSLException) m = "CERT_UNTRUSTED：https 憑證無法驗證";
                else if (e instanceof java.net.ConnectException) m = "無法連線到伺服器";
                deliver(reqId, false, m == null ? "查詢失敗" : m);
            }
        }, "bridge-call").start();
    }

    private void deliver(String reqId, boolean ok, String body) {
        String js = "window.__flightApiCallback && window.__flightApiCallback("
                + JSONObject.quote(reqId) + "," + ok + "," + JSONObject.quote(body) + ")";
        runOnUiThread(() -> { if (webView != null) webView.evaluateJavascript(js, null); });
    }

    /** 返回鍵：先回到「機票比價」分頁，已在首頁時需連按兩次才離開。 */
    @SuppressWarnings("deprecation")
    @Override
    public void onBackPressed() {
        webView.evaluateJavascript(
                "(window.__androidBack ? window.__androidBack() : false)",
                result -> {
                    if ("true".equals(result)) return;
                    if (webView.canGoBack()) {
                        webView.goBack();
                        return;
                    }
                    long now = System.currentTimeMillis();
                    if (now - lastBackPress < 2000) {
                        finish();
                    } else {
                        lastBackPress = now;
                        Toast.makeText(this, R.string.press_back_again, Toast.LENGTH_SHORT).show();
                    }
                });
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        webView.saveState(outState);
    }

    @Override
    protected void onPause() {
        super.onPause();
        webView.onPause();
    }

    @Override
    protected void onResume() {
        super.onResume();
        webView.onResume();
        if (updater != null) updater.onResume();
    }

    @Override
    protected void onDestroy() {
        if (webView != null) webView.destroy();
        super.onDestroy();
    }
}
