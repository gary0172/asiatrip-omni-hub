"""把原始網頁轉成 APK 內使用的 app/src/main/assets/index.html。

做的事（只影響 App 版，原始 .htm 不會被修改）：
  1. 移除左側欄（含字體大小、主題切換）與頂部右側按鈕（字體 A-/A+、主題、收藏捷徑）
  2. 所有選項集中在底部導覽列，並新增「⚙️ 設定」分頁（外觀主題、自動更新、關於）
  3. 手機 / 平板一律使用底部導覽版型，依螢幕寬度與高度調整字級與導覽列
  4. 固定預設字體大小（不再讀取 localStorage 的字體設定）
  5. 若 assets/tailwind.js 存在，改用本機 Tailwind（離線也不跑版）
  6. 注入 Android 橋接程式：主題同步系統列、返回鍵、設定頁與自動更新
  7. 注入 web/app-live.js：Google 機票即時航班、Google 飯店即時評分房價、篩選可再按取消

用法：python scripts/prepare_web.py  （之後更新網頁只要換掉 .htm 再 push 即可）
"""
import glob
import os
import re
import shutil
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ASSETS = os.path.join(ROOT, "app", "src", "main", "assets")
OUT = os.path.join(ASSETS, "index.html")
REPO_URL = "https://github.com/gary0172/asiatrip-omni-hub"


def find_source():
    files = sorted(glob.glob(os.path.join(ROOT, "*.htm")) + glob.glob(os.path.join(ROOT, "*.html")))
    if len(files) != 1:
        sys.exit(f"專案根目錄應剛好有一個 .htm/.html 網頁檔，目前找到：{files}")
    return files[0]


def cut(html, pattern, replacement, label, flags=re.S):
    new, n = re.subn(pattern, lambda m: replacement, html, count=1, flags=flags)
    if n != 1:
        sys.exit(f"找不到要處理的區塊：{label}（網頁結構可能改了，請更新 prepare_web.py）")
    return new


# ---------------------------------------------------------------------------
# App 專用樣式：手機 / 平板版型（以 CSS 寬度判斷，CSS px 即 Android dp）
#   Samsung S26 Ultra    直向約 412–480 寬 → 手機版
#   Galaxy Tab S9 FE     直向約 800 寬、橫向約 1280 寬 → 平板版
#   手機橫放時高度不足 600，仍維持手機版導覽列
# ---------------------------------------------------------------------------
APP_CSS = """
  <style>
    #tab-settings .t-card { min-width: 0; overflow-wrap: anywhere; }
    #tab-settings select { text-overflow: ellipsis; }
    html, body { overflow-x: hidden; }
  </style>
  <!-- Android App styles (injected by scripts/prepare_web.py) -->
  <style>
    html { -webkit-tap-highlight-color: transparent; }
    body { overscroll-behavior-y: none; }
    #app-bottom-nav { padding-left: .25rem; padding-right: .25rem; }
    #app-bottom-nav .mobile-nav-btn { flex: 1 1 0; min-width: 0; padding: .3rem .25rem !important; }
    #app-bottom-nav .mobile-nav-btn > span:nth-child(2) { white-space: nowrap; }
    #app-bottom-nav #mobile-nav-badge { right: 18% !important; }

    /* 設定頁開關 */
    .app-switch { appearance: none; -webkit-appearance: none; width: 3rem; height: 1.75rem; border-radius: 9999px;
      background: var(--bar-default); position: relative; cursor: pointer; transition: background .2s; flex-shrink: 0; }
    .app-switch::after { content: ""; position: absolute; top: .1875rem; left: .1875rem; width: 1.375rem; height: 1.375rem;
      border-radius: 9999px; background: #fff; box-shadow: 0 1px 3px rgba(0,0,0,.3); transition: transform .2s; }
    .app-switch:checked { background: #4f46e5; }
    .app-switch:checked::after { transform: translateX(1.25rem); }
    .app-switch:disabled { opacity: .45; cursor: not-allowed; }

    /* 平板（Galaxy Tab S9 FE 等）：字級略大、底部導覽改為置中橫排 */
    @media (min-width: 600px) and (min-height: 600px) {
      html { font-size: 13pt !important; }
      #app-bottom-nav { justify-content: center !important; gap: .75rem; padding: .5rem 1.5rem !important; }
      #app-bottom-nav .mobile-nav-btn { flex: 0 1 11rem; flex-direction: row !important; gap: .5rem;
        padding: .65rem 1rem !important; border-radius: 1rem; }
      #app-bottom-nav .mobile-nav-btn > span:nth-child(2) { margin-top: 0 !important; font-size: .9375rem !important; }
      #app-bottom-nav #mobile-nav-badge { top: .25rem !important; right: .5rem !important; }
      #toast-container { right: 50% !important; transform: translateX(50%); }
    }
  </style>
"""

SETTINGS_NAV_BTN = """
      <button data-tab="settings" class="mobile-nav-btn flex flex-col items-center justify-center py-1 px-3 rounded-xl t-text-muted font-medium">
        <span class="text-xl leading-none">⚙️</span>
        <span class="text-[0.6875rem] mt-1">設定</span>
      </button>"""

SETTINGS_SECTION = f"""
        <!-- ========================================================= -->
        <!-- TAB 5: SETTINGS (App only, injected by prepare_web.py)     -->
        <!-- ========================================================= -->
        <section id="tab-settings" class="tab-panel hidden space-y-6">
          <div>
            <h2 class="text-2xl sm:text-3xl font-extrabold t-text-primary tracking-tight">⚙️ 設定</h2>
            <p class="text-sm t-text-muted mt-1">外觀主題、App 更新與版本資訊</p>
          </div>

          <div class="grid gap-4 md:grid-cols-2">
            <div class="t-card border rounded-2xl p-5 space-y-3">
              <h3 class="font-extrabold t-text-primary">🎨 外觀主題</h3>
              <div class="grid grid-cols-2 gap-1.5 p-1 rounded-2xl t-subtle border" role="group" aria-label="深淺主題切換">
                <button id="theme-btn-light" onclick="setTheme('light')"
                  class="theme-seg-btn flex items-center justify-center gap-1.5 py-3 px-3 rounded-xl text-sm font-bold transition-all cursor-pointer">
                  <span>☀️</span><span>淺色</span>
                </button>
                <button id="theme-btn-dark" onclick="setTheme('dark')"
                  class="theme-seg-btn flex items-center justify-center gap-1.5 py-3 px-3 rounded-xl text-sm font-bold transition-all cursor-pointer">
                  <span>🌙</span><span>深色</span>
                </button>
              </div>
              <p class="text-xs t-text-muted">目前：<span id="sidebar-theme-status" class="font-semibold text-indigo-500">淺色模式</span></p>
            </div>

            <div class="t-card border rounded-2xl p-5 space-y-4">
              <h3 class="font-extrabold t-text-primary">🔄 App 更新</h3>
              <div class="flex items-center justify-between text-sm">
                <span class="t-text-secondary">目前版本</span>
                <span id="app-version" class="font-bold t-text-primary">—</span>
              </div>
              <label class="flex items-center justify-between gap-3 cursor-pointer">
                <span>
                  <span class="block text-sm font-semibold t-text-primary">自動檢查更新</span>
                  <span class="block text-xs t-text-muted mt-0.5">開啟 App 時從 GitHub 檢查是否有新版本</span>
                </span>
                <input type="checkbox" id="auto-update-toggle" class="app-switch" />
              </label>
              <button id="check-update-btn" type="button"
                class="w-full py-3 rounded-xl bg-indigo-600 text-white text-sm font-extrabold shadow-sm transition active:scale-[0.98]">
                立即檢查更新
              </button>
              <p id="update-status" class="text-xs t-text-muted min-h-[1rem]"></p>
            </div>

            <div class="t-card border rounded-2xl p-5 space-y-3 md:col-span-2">
              <h3 class="font-extrabold t-text-primary">✈️ 即時機票與飯店資料（Google 機票 / Google 飯店）</h3>
              <p class="text-xs t-text-secondary leading-relaxed">
                填入 SerpApi 的 API Key 後，機票頁會顯示真實航班時刻、班號與票價，並可比較各訂票網站價格；飯店可查詢 Google 即時評分與各訂房網站房價。
                免費方案每月約 250 次查詢，只有按下查詢按鈕才會使用額度，相同條件 3 小時內不重複計算。
              </p>
              <div class="flex items-center justify-between gap-2 text-sm">
                <span class="t-text-secondary">目前狀態</span>
                <span id="flight-key-status" class="font-bold t-text-primary text-right">—</span>
              </div>
              <div class="flex flex-col sm:flex-row gap-2">
                <input type="password" id="flight-key-input" autocomplete="off" placeholder="貼上 SerpApi API Key"
                  class="t-input flex-1 rounded-xl border px-3.5 py-2.5 text-sm font-semibold outline-none" />
                <div class="flex gap-2">
                  <button id="flight-key-save" type="button" class="flex-1 sm:flex-none px-4 py-2.5 rounded-xl bg-indigo-600 text-white text-sm font-extrabold">儲存</button>
                  <button id="flight-key-clear" type="button" class="hidden flex-1 sm:flex-none px-4 py-2.5 rounded-xl t-subtle border t-text-secondary text-sm font-bold">清除</button>
                </div>
              </div>
              <p id="flight-quota" class="text-xs font-semibold text-indigo-500 min-h-[1rem]"></p>
              <a href="https://serpapi.com/users/sign_up" target="_blank" rel="noopener noreferrer"
                class="inline-flex items-center gap-1 text-xs font-bold text-indigo-500">還沒有金鑰？免費註冊 SerpApi ↗</a>
            </div>

            <div class="t-card border rounded-2xl p-5 space-y-3 md:col-span-2">
              <h3 class="font-extrabold t-text-primary">🗺️ Google 地點 API（飯店清單、評分、評論數）</h3>
              <p class="text-xs t-text-secondary leading-relaxed">
                設定後，飯店「Google 全區搜尋」優先改用 Google 地點 API（每月約 1,000 次免費），SerpApi 只用在查房價、星級篩選與最低價排序。
                資料順序：本地 AI（解讀需求、挑選）→ Google 地點 API（清單與評分）→ SerpApi（價格）。
              </p>
              <div class="flex items-center justify-between gap-2 text-sm">
                <span class="t-text-secondary">目前狀態</span>
                <span id="places-key-status" class="font-bold t-text-primary text-right">—</span>
              </div>
              <div class="flex flex-col sm:flex-row gap-2">
                <input type="password" id="places-key-input" autocomplete="off" placeholder="貼上 Google API 金鑰"
                  class="t-input flex-1 rounded-xl border px-3.5 py-2.5 text-sm font-semibold outline-none" />
                <div class="flex gap-2">
                  <button id="places-key-save" type="button" class="flex-1 sm:flex-none px-4 py-2.5 rounded-xl bg-indigo-600 text-white text-sm font-extrabold">測試並儲存</button>
                  <button id="places-key-clear" type="button" class="hidden flex-1 sm:flex-none px-4 py-2.5 rounded-xl t-subtle border t-text-secondary text-sm font-bold">清除</button>
                </div>
              </div>
              <p id="places-key-msg" class="text-xs font-semibold text-indigo-500 min-h-[1rem]"></p>
              <details class="text-xs t-text-secondary">
                <summary class="font-bold cursor-pointer text-indigo-500">如何申請並限制金鑰（建議）</summary>
                <ol class="list-decimal pl-5 mt-2 space-y-1 leading-relaxed">
                  <li>到 Google Cloud 建立專案並綁定帳單（免費額度內不收費）。</li>
                  <li>啟用「Places API (New)」。</li>
                  <li>建立 API 金鑰，「應用程式限制」選 Android 應用程式：套件名稱 <b>com.gary0172.asiatrip</b>，SHA-1 <b class="break-all">62:B3:A5:AC:6B:3D:05:AE:60:D0:DA:71:72:7D:B2:65:3A:1D:AF:AF</b>。</li>
                  <li>「API 限制」只勾 Places API (New)。</li>
                  <li>到「配額」把每日請求上限設低（例如 30 次），就不會超出免費額度。</li>
                </ol>
                <a href="https://console.cloud.google.com/google/maps-apis/credentials" target="_blank" rel="noopener noreferrer"
                  class="inline-flex items-center gap-1 mt-2 font-bold text-indigo-500">開啟 Google Cloud 金鑰頁 ↗</a>
              </details>
            </div>

            <div class="t-card border rounded-2xl p-5 space-y-3 md:col-span-2">
              <h3 class="font-extrabold t-text-primary">🤖 本地 AI（OpenAI 相容，例如 llama.cpp）</h3>
              <p class="text-xs t-text-secondary leading-relaxed">
                用來解讀你描述的住宿需求、從搜尋結果挑選推薦飯店，不消耗 Google 與 SerpApi 額度。AI 不提供價格與評分，這些仍來自 Google。只接受 https 網址；自簽憑證需比對指紋後信任。
              </p>
              <div id="ai-status" class="rounded-xl t-subtle border px-3 py-2 text-xs font-bold t-text-primary break-all">—</div>
              <div>
                <label for="ai-url" class="block text-xs font-bold t-text-muted mb-1.5">API 網址</label>
                <div class="flex gap-2">
                  <input type="url" id="ai-url" autocomplete="off" inputmode="url" placeholder="https://192.168.1.10:8080"
                    class="t-input flex-1 min-w-0 rounded-xl border px-3.5 py-2.5 text-sm font-semibold outline-none" />
                  <button id="ai-hist-btn" type="button" aria-label="已儲存的網址與模型"
                    class="shrink-0 w-12 rounded-xl t-subtle border t-text-secondary text-base font-extrabold">▾</button>
                </div>
                <ul id="ai-hist" class="hidden mt-1.5 rounded-xl t-card border p-1 space-y-0.5"></ul>
              </div>
              <div>
                <label for="ai-key" class="block text-xs font-bold t-text-muted mb-1.5">API Key（沒有設定可留空；留空會沿用已儲存的）</label>
                <input type="password" id="ai-key" autocomplete="off" placeholder="sk-..." class="t-input w-full min-w-0 rounded-xl border px-3.5 py-2.5 text-sm font-semibold outline-none" />
              </div>
              <div>
                <label for="ai-model" class="block text-xs font-bold t-text-muted mb-1.5">模型</label>
                <select id="ai-model" class="t-input w-full min-w-0 rounded-xl border px-3.5 py-2.5 text-sm font-semibold outline-none">
                  <option value="">輸入網址後自動讀取</option>
                </select>
              </div>
              <div class="grid grid-cols-2 gap-2">
                <button id="ai-load-models" type="button" class="px-4 py-2.5 rounded-xl t-subtle border t-text-secondary text-sm font-bold">讀取模型</button>
                <button id="ai-test-save" type="button" class="px-4 py-2.5 rounded-xl bg-indigo-600 text-white text-sm font-extrabold">測試並套用</button>
              </div>
              <button id="ai-clear" type="button" class="hidden w-full px-4 py-2.5 rounded-xl border border-rose-500/40 text-rose-500 text-sm font-bold">清除 AI 設定</button>
              <p id="ai-msg" class="text-xs font-semibold text-indigo-500 min-h-[1rem] break-all"></p>
              <div id="ai-cert-box" class="hidden rounded-2xl border border-amber-500/50 bg-amber-500/10 p-4 space-y-2 text-xs"></div>
            </div>

            <div class="t-card border rounded-2xl p-5 space-y-2 md:col-span-2">
              <h3 class="font-extrabold t-text-primary">ℹ️ 關於</h3>
              <p class="text-sm t-text-secondary">AsiaTrip Omni Hub 亞洲機酒比價中心</p>
              <a href="{REPO_URL}/releases" target="_blank" rel="noopener noreferrer"
                class="inline-flex items-center gap-1 text-sm font-bold text-indigo-500">GitHub 版本紀錄 ↗</a>
            </div>
          </div>
        </section>
"""

BRIDGE = """
  <!-- Android App bridge (injected by scripts/prepare_web.py) -->
  <script>
    (function () {
      var hasBridge = !!window.AndroidBridge;
      function notify(t) {
        try { if (hasBridge) AndroidBridge.onTheme(t); } catch (e) {}
      }
      if (typeof applyTheme === 'function') {
        var original = applyTheme;
        applyTheme = function (theme) { original(theme); notify(state.theme); };
      }

      // 返回鍵：不在首頁分頁時先切回「機票比價」，回傳 true 表示已處理
      window.__androidBack = function () {
        if (state.activeTab && state.activeTab !== 'flights') { switchTab('flights'); return true; }
        return false;
      };

      // 原生端回報更新狀態
      window.__onUpdateStatus = function (msg) {
        var el = document.getElementById('update-status');
        if (el) el.textContent = msg;
      };

      function initSettings() {
        var ver = document.getElementById('app-version');
        var toggle = document.getElementById('auto-update-toggle');
        var btn = document.getElementById('check-update-btn');
        if (!ver || !toggle || !btn) return;
        if (!hasBridge) {
          ver.textContent = '網頁版';
          toggle.disabled = true;
          window.__onUpdateStatus('自動更新僅在 Android App 中提供');
          btn.onclick = function () { window.__onUpdateStatus('自動更新僅在 Android App 中提供'); };
          return;
        }
        ver.textContent = 'v' + AndroidBridge.getVersionName();
        toggle.checked = AndroidBridge.isAutoUpdate();
        toggle.addEventListener('change', function () {
          AndroidBridge.setAutoUpdate(toggle.checked);
          if (typeof showToast === 'function') showToast(toggle.checked ? '已開啟自動檢查更新' : '已關閉自動檢查更新');
        });
        btn.onclick = function () {
          window.__onUpdateStatus('正在檢查更新…');
          AndroidBridge.checkForUpdate();
        };
      }

      window.addEventListener('DOMContentLoaded', function () {
        notify(state.theme);
        initSettings();
      });
    })();
  </script>
"""


def main():
    src = find_source()
    with open(src, encoding="utf-8") as f:
        html = f.read().replace("\r\n", "\n")

    # 1. 移除左側欄（字體大小、主題切換、桌面導覽）
    html = cut(html, r"[ \t]*<aside\b.*?</aside>\n", "", "左側欄 <aside>")
    # 1b. 移除頂部右側按鈕群組（字體 A-/A+、主題、收藏捷徑）→ 選項集中到底部
    html = cut(html,
               r"\s*<div class=\"flex items-center gap-1\.5 shrink-0\">\s*(?:<!-- Mobile Font Size Controls -->.*?)?"
               r"<!-- Mobile Theme Toggle -->.*?(?=\s*</header>)",
               "", "頂部右側按鈕")

    # 2. 版型：手機 / 平板一律使用頂部標題 + 底部導覽
    html = cut(html, r'class="min-h-screen flex flex-col md:flex-row"', 'class="min-h-screen flex flex-col"', "App Shell")
    html = cut(html, r'<header class="md:hidden sticky', '<header class="sticky', "頂部標題列")
    html = cut(html, r'md:ml-\[268px\] pb-24 md:pb-12', 'pb-28', "主內容區")
    html = cut(html, r'<nav class="md:hidden fixed bottom-0', '<nav id="app-bottom-nav" class="fixed bottom-0', "底部導覽列")
    html = cut(html, r'bottom-20 md:bottom-6 right-4 md:right-6', 'bottom-24 right-4', "Toast 位置")

    # 3. 底部導覽新增「設定」與設定分頁
    html, n = re.subn(r'(<span class="text-\[0\.6875rem\] mt-1">傳送門</span>\s*</button>)',
                      lambda m: m.group(1) + SETTINGS_NAV_BTN, html, count=1)
    if n != 1:
        sys.exit("找不到底部導覽的「傳送門」按鈕")
    html = cut(html, r"(?=\n[ \t]*</div>\s*</main>)", SETTINGS_SECTION, "主內容結尾")

    # 4. 啟動時固定預設字體（由 CSS 依螢幕大小決定）
    html = cut(html,
               r"// 2\. Restore saved global font size.*?(?=// 4\. Default upcoming)",
               "// 2-3. Font scaling removed in the Android app (size follows screen width via CSS)\n"
               "      try { localStorage.removeItem('asiatrip-font-offset'); } catch (e) {}\n"
               "      state.fontSizeOffset = 0;\n\n      ",
               "啟動時讀取字體設定")

    # 4b. 飯店卡片：標示參考資料，並預留 Google 即時資料位置
    html = cut(html, r'<span class="text-xs font-bold bg-amber-400 text-slate-900 px-2 py-0.5 rounded-md">評分 \$\{h\.rating\} ★</span>',
               '<span data-hotel-rating="${h.id}" class="text-xs font-bold bg-amber-400 text-slate-900 px-2 py-0.5 rounded-md">參考評分 ${h.rating}</span>',
               "飯店評分標籤")
    html = cut(html, r'6 大通路最低價 / 晚', '參考最低價 / 晚（示意）', "飯店最低價標題")
    html, n = re.subn(r'<div class="p-4 sm:p-5">(\s*<div class="flex flex-wrap items-center justify-between gap-2 mb-3">\s*'
                      r'<span class="text-xs font-extrabold t-text-muted uppercase tracking-wider">)6 大通路即時比價',
                      lambda m: '<div class="p-4 sm:p-5">\n              <div data-live-hotel="${h.id}"></div>' + m.group(1) + '6 大通路參考價格（示意）',
                      html, count=1)
    if n != 1:
        sys.exit("找不到要處理的區塊：飯店比價區塊")

    # 5. 本機 Tailwind
    if os.path.exists(os.path.join(ASSETS, "tailwind.js")):
        html = cut(html, r'<script src="https://cdn\.tailwindcss\.com[^"]*"></script>',
                   '<script src="tailwind.js"></script>', "Tailwind CDN")
        print("使用本機 tailwind.js")
    else:
        print("警告：找不到 assets/tailwind.js，將使用線上 Tailwind CDN（需網路）")

    # 6. App 樣式與 Android 橋接
    html = cut(html, r"</head>", APP_CSS + "</head>", "</head>")
    html = cut(html, r"</body>", BRIDGE + '  <script src="app-live.js"></script>\n</body>', "</body>")
    shutil.copyfile(os.path.join(ROOT, "web", "app-live.js"), os.path.join(ASSETS, "app-live.js"))

    for leftover in ('aria-label="縮小字體"', 'aria-label="放大字體"', 'id="font-size-slider"',
                     'id="mobile-font-badge"', "<aside", 'id="mobile-theme-btn"'):
        if leftover in html:
            sys.exit(f"仍殘留應移除的元素：{leftover}")
    for required in ('data-tab="settings"', 'id="tab-settings"', 'id="app-bottom-nav"'):
        if html.count(required) != 1:
            sys.exit(f"注入失敗：{required}")

    os.makedirs(ASSETS, exist_ok=True)
    with open(OUT, "w", encoding="utf-8", newline="\n") as f:
        f.write(html)
    print(f"已產生 {os.path.relpath(OUT, ROOT)}（來源：{os.path.basename(src)}）")


if __name__ == "__main__":
    main()
