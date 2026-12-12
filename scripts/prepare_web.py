"""把原始網頁轉成 APK 內使用的 app/src/main/assets/index.html。

做的事：
  1. 移除字體放大/縮小控制（側欄「字體大小」區塊、手機頂部 A- / 0pt / A+）
  2. 啟動時一律使用預設字體大小（不再讀取 localStorage 的字體設定）
  3. 若 assets/tailwind.js 存在，改用本機 Tailwind（離線也不跑版）
  4. 注入 Android 橋接程式：深淺主題同步系統列顏色、返回鍵回到首頁分頁

用法：python scripts/prepare_web.py  （之後更新網頁只要換掉 .htm 再 push 即可）
"""
import glob
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ASSETS = os.path.join(ROOT, "app", "src", "main", "assets")
OUT = os.path.join(ASSETS, "index.html")


def find_source():
    files = sorted(glob.glob(os.path.join(ROOT, "*.htm")) + glob.glob(os.path.join(ROOT, "*.html")))
    if len(files) != 1:
        sys.exit(f"專案根目錄應剛好有一個 .htm/.html 網頁檔，目前找到：{files}")
    return files[0]


def cut(html, pattern, replacement, label):
    new, n = re.subn(pattern, replacement, html, count=1, flags=re.S)
    if n != 1:
        sys.exit(f"找不到要處理的區塊：{label}（網頁結構可能改了，請更新 prepare_web.py）")
    return new


BRIDGE = """
  <!-- Android App bridge (injected by scripts/prepare_web.py) -->
  <script>
    (function () {
      function notify(t) {
        try { if (window.AndroidBridge) AndroidBridge.onTheme(t); } catch (e) {}
      }
      if (typeof applyTheme === 'function') {
        var original = applyTheme;
        applyTheme = function (theme) { original(theme); notify(state.theme); };
      }
      window.addEventListener('DOMContentLoaded', function () { notify(state.theme); });
      // 返回鍵：不在首頁分頁時先切回「機票比價」，回傳 true 表示已處理
      window.__androidBack = function () {
        if (state.activeTab && state.activeTab !== 'flights') { switchTab('flights'); return true; }
        return false;
      };
    })();
  </script>
"""


def main():
    src = find_source()
    with open(src, encoding="utf-8") as f:
        html = f.read()

    # 1a. 側欄字體大小控制（主題切換上方整塊）
    html = cut(html,
               r"[ \t]*<!-- Global Font Size Scaling Control.*?(?=[ \t]*<!-- Dark / Light Theme Switcher)",
               "", "側欄字體大小控制")
    # 1b. 手機頂部 A- / 0pt / A+
    html = cut(html,
               r"[ \t]*<!-- Mobile Font Size Controls -->.*?(?=[ \t]*<!-- Mobile Theme Toggle -->)",
               "", "手機頂部字體按鈕")
    # 2. 啟動時固定預設字體
    html = cut(html,
               r"// 2\. Restore saved global font size.*?(?=// 4\. Default upcoming)",
               "// 2-3. Font scaling removed in the Android app: always use default size\n"
               "      try { localStorage.removeItem('asiatrip-font-offset'); } catch (e) {}\n"
               "      applyFontSize(0);\n\n      ",
               "啟動時讀取字體設定")

    # 3. 本機 Tailwind
    if os.path.exists(os.path.join(ASSETS, "tailwind.js")):
        html = cut(html, r'<script src="https://cdn\.tailwindcss\.com[^"]*"></script>',
                   '<script src="tailwind.js"></script>', "Tailwind CDN")
        print("使用本機 tailwind.js")
    else:
        print("警告：找不到 assets/tailwind.js，將使用線上 Tailwind CDN（需網路）")

    # 4. Android 橋接
    html = cut(html, r"</body>", BRIDGE + "</body>", "</body>")

    for leftover in ('aria-label="縮小字體"', 'aria-label="放大字體"', 'id="font-size-slider"', 'id="mobile-font-badge"'):
        if leftover in html:
            sys.exit(f"仍殘留字體控制：{leftover}")

    os.makedirs(ASSETS, exist_ok=True)
    with open(OUT, "w", encoding="utf-8", newline="\n") as f:
        f.write(html)
    print(f"已產生 {os.path.relpath(OUT, ROOT)}（來源：{os.path.basename(src)}）")


if __name__ == "__main__":
    main()
