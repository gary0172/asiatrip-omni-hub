package com.gary0172.asiatrip;

import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.PackageInstaller;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InterruptedIOException;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * 從 GitHub Releases 檢查、下載並安裝新版 APK。
 * 版本判斷：Release tag 為 v{主版本}.{次版本}（每次 0.1 進版），versionCode = 主版本 × 10 + 次版本。
 */
class UpdateManager {

    private static final String LATEST_API =
            "https://api.github.com/repos/gary0172/asiatrip-omni-hub/releases/latest";
    private static final String PREFS = "app_update";
    private static final String KEY_AUTO = "auto_update";
    private static final String KEY_SKIP = "skipped_tag";

    static class Release {
        String tag;
        long code;
        String notes;
        String apkUrl;
        long size;
    }

    private final MainActivity act;
    private final SharedPreferences prefs;
    private final Handler main = new Handler(Looper.getMainLooper());
    private boolean checking = false;
    private boolean downloading = false;
    private volatile boolean cancelled = false;
    private Release waitingForPermission = null;

    UpdateManager(MainActivity act) {
        this.act = act;
        this.prefs = act.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    boolean isAutoUpdate() {
        return prefs.getBoolean(KEY_AUTO, true);
    }

    void setAutoUpdate(boolean enabled) {
        prefs.edit().putBoolean(KEY_AUTO, enabled).apply();
    }

    @SuppressWarnings("deprecation")
    long currentCode() {
        try {
            PackageInfo p = act.getPackageManager().getPackageInfo(act.getPackageName(), 0);
            return Build.VERSION.SDK_INT >= 28 ? p.getLongVersionCode() : p.versionCode;
        } catch (Exception e) {
            return 0;
        }
    }

    String currentName() {
        try {
            return act.getPackageManager().getPackageInfo(act.getPackageName(), 0).versionName;
        } catch (Exception e) {
            return "?";
        }
    }

    // ------------------------------------------------------------------ 檢查

    void check(boolean manual) {
        if (checking || downloading) return;
        checking = true;
        if (manual) act.reportUpdateStatus("正在檢查更新…");
        new Thread(() -> {
            try {
                Release r = fetchLatest();
                main.post(() -> {
                    checking = false;
                    onChecked(r, manual);
                });
            } catch (Exception e) {
                main.post(() -> {
                    checking = false;
                    if (manual) act.reportUpdateStatus("檢查失敗，請確認網路連線後再試一次");
                });
            }
        }, "update-check").start();
    }

    private Release fetchLatest() throws Exception {
        HttpURLConnection c = open(LATEST_API);
        c.setRequestProperty("Accept", "application/vnd.github+json");
        int status = c.getResponseCode();
        if (status == 404) throw new IOException("尚無發布版本");
        if (status != 200) throw new IOException("HTTP " + status);
        JSONObject j;
        try (InputStream in = c.getInputStream()) {
            j = new JSONObject(readAll(in));
        }
        Release r = new Release();
        r.tag = j.getString("tag_name");
        r.code = parseCode(r.tag);
        r.notes = j.optString("body", "").trim();
        JSONArray assets = j.getJSONArray("assets");
        for (int i = 0; i < assets.length(); i++) {
            JSONObject a = assets.getJSONObject(i);
            if (a.optString("name").toLowerCase().endsWith(".apk")) {
                r.apkUrl = a.getString("browser_download_url");
                r.size = a.optLong("size", -1);
                break;
            }
        }
        if (r.apkUrl == null) throw new IOException("Release 中找不到 APK");
        return r;
    }

    static long parseCode(String tag) {
        Matcher m = Pattern.compile("^v?(\\d+)\\.(\\d)$").matcher(tag.trim());
        return m.find() ? Long.parseLong(m.group(1)) * 10 + Long.parseLong(m.group(2)) : -1;
    }

    private Release pending = null;

    private void onChecked(Release r, boolean manual) {
        if (act.isFinishing()) return;
        if (r.code <= currentCode()) {
            if (manual) act.reportUpdateStatus("已是最新版本（v" + currentName() + "）");
            return;
        }
        if (!manual && r.tag.equals(prefs.getString(KEY_SKIP, ""))) return;
        pending = r;
        act.reportUpdateStatus("發現新版本 " + r.tag);
        try {
            // 更新視窗由網頁端繪製（跟隨深淺主題）
            act.sendUpdateEvent(new JSONObject()
                    .put("state", "available")
                    .put("tag", r.tag)
                    .put("current", "v" + currentName())
                    .put("notes", r.notes)
                    .put("size", r.size));
        } catch (Exception ignored) { }
    }

    /** 網頁端按下「下載並安裝」。 */
    void install() {
        Release r = pending;
        if (r == null || downloading) return;
        if (!act.getPackageManager().canRequestPackageInstalls()) {
            waitingForPermission = r;
            event("permission", null);
            act.startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:" + act.getPackageName())));
            return;
        }
        download(r);
    }

    void skip() {
        if (pending == null) return;
        prefs.edit().putString(KEY_SKIP, pending.tag).apply();
        act.reportUpdateStatus("已略過 " + pending.tag + "（仍可手動檢查更新）");
    }

    void cancel() {
        cancelled = true;
    }

    /** 從系統設定返回後，若已取得安裝權限就繼續更新。 */
    void onResume() {
        if (waitingForPermission != null && act.getPackageManager().canRequestPackageInstalls()) {
            Release r = waitingForPermission;
            waitingForPermission = null;
            download(r);
        }
    }

    private void event(String state, JSONObject extra) {
        try {
            JSONObject j = extra != null ? extra : new JSONObject();
            act.sendUpdateEvent(j.put("state", state));
        } catch (Exception ignored) { }
    }

    // ------------------------------------------------------------------ 下載與安裝

    private void download(Release r) {
        if (downloading) return;
        downloading = true;
        cancelled = false;
        event("downloading", null);
        act.reportUpdateStatus("正在下載 " + r.tag + "…");

        new Thread(() -> {
            PackageInstaller installer = act.getPackageManager().getPackageInstaller();
            int sessionId = -1;
            try {
                PackageInstaller.SessionParams params =
                        new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
                params.setAppPackageName(act.getPackageName());
                sessionId = installer.createSession(params);

                try (PackageInstaller.Session session = installer.openSession(sessionId)) {
                    HttpURLConnection c = open(r.apkUrl);
                    c.setRequestProperty("Accept", "application/octet-stream");
                    if (c.getResponseCode() != 200) throw new IOException("HTTP " + c.getResponseCode());
                    long total = c.getContentLengthLong() > 0 ? c.getContentLengthLong() : r.size;

                    try (InputStream in = c.getInputStream();
                         OutputStream out = session.openWrite("update.apk", 0, total > 0 ? total : -1)) {
                        byte[] buf = new byte[64 * 1024];
                        long done = 0;
                        int lastPct = -1;
                        int n;
                        while ((n = in.read(buf)) != -1) {
                            if (cancelled) throw new InterruptedIOException("cancelled");
                            out.write(buf, 0, n);
                            done += n;
                            if (total > 0) {
                                int pct = (int) Math.min(100, done * 100 / total);
                                if (pct != lastPct) {
                                    lastPct = pct;
                                    final long d = done, t = total;
                                    main.post(() -> {
                                        try {
                                            event("progress", new JSONObject().put("pct", pct).put("done", d).put("total", t));
                                        } catch (Exception ignored) { }
                                    });
                                }
                            }
                        }
                        session.fsync(out);
                    }

                    Intent cb = new Intent(act, InstallReceiver.class);
                    int flags = PendingIntent.FLAG_UPDATE_CURRENT
                            | (Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0);
                    PendingIntent pi = PendingIntent.getBroadcast(act, sessionId, cb, flags);
                    session.commit(pi.getIntentSender());
                }
                main.post(() -> {
                    downloading = false;
                    event("done", null);
                    act.reportUpdateStatus("下載完成，請在系統視窗中按「更新」完成安裝");
                });
            } catch (Exception e) {
                if (sessionId != -1) {
                    try { installer.abandonSession(sessionId); } catch (Exception ignored) { }
                }
                final boolean wasCancelled = cancelled;
                final String msg = wasCancelled ? "已取消更新" : "下載失敗：" + e.getMessage();
                main.post(() -> {
                    downloading = false;
                    try {
                        event(wasCancelled ? "cancelled" : "error", new JSONObject().put("msg", msg));
                    } catch (Exception ignored) { }
                    act.reportUpdateStatus(msg);
                });
            }
        }, "update-download").start();
    }

    // ------------------------------------------------------------------ 工具

    private static HttpURLConnection open(String url) throws IOException {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setInstanceFollowRedirects(true);
        c.setConnectTimeout(15000);
        c.setReadTimeout(30000);
        c.setRequestProperty("User-Agent", "AsiaTripOmniHub-Android");
        return c;
    }

    private static String readAll(InputStream in) throws IOException {
        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        byte[] buf = new byte[16 * 1024];
        int n;
        while ((n = in.read(buf)) != -1) bos.write(buf, 0, n);
        return bos.toString(StandardCharsets.UTF_8.name());
    }
}
