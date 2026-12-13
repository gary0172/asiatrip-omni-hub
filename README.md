# AsiaTrip Omni Hub 亞洲機酒比價中心 — Android App

把 `AsiaTrip Omni Hub 亞洲機酒比價中心.htm` 封裝成 Android APK（WebView），由 GitHub Actions 自動建置。
功能規格見 [asiatrip_omni_hub_apk.md](asiatrip_omni_hub_apk.md)。

## 與網頁版的差異
- 移除字體放大／縮小（A- / A+ / 滑桿）；字級依螢幕寬度自動調整（手機 16px、平板 17.3px）
- 所有選項集中在底部導覽列：機票、飯店、收藏、傳送門、⚙️ 設定
- 設定頁：深淺主題、自動檢查更新開關、立即檢查更新（從 GitHub Releases 下載並安裝）
- 版型以寬度判斷：寬與高都 ≥ 600dp 為平板（Galaxy Tab S9 FE），其餘為手機（S26 Ultra，含橫放）
- 即時機票（需在設定填入 SerpApi 金鑰）：Google 機票的真實航班時刻、班號、票價、價格分析，可選回程並比較各訂票網站價格排行；台灣旅行社（易遊網、雄獅等）提供快速連結
- 飯店可查 Google 即時評分與各訂房網站房價；原本內建的評分與 6 大通路價格標示為「參考示意」
- 飯店「🔍 Google 全區搜尋」模式：列出整個地區的飯店（每頁約 20 間，可載入更多），可依 Google 評分、飯店星級、排序與評論數篩選（評論數篩選不耗額度）
- 資料來源優先順序：本地 AI（解讀需求、挑選推薦，不提供價格）→ Google 地點 API（飯店清單、評分、評論數，每月約 1,000 次免費）→ SerpApi（機票、房價、星級篩選）
- 設定頁可填 Google 地點 API 金鑰（測試成功才儲存，可在 Google Cloud 限制為只有本 App 使用），以及 OpenAI 相容的本地 AI（例如 llama.cpp，只接受 https；輸入網址自動讀取模型，測試成功才套用；自簽憑證可比對 SHA-256 指紋後釘選信任）
- 篩選按鈕（國籍、航空類型、住宿類型）再按一次即取消篩選
- 航空官網、訂房網、Google Maps 連結改由手機瀏覽器或 Google Maps App 開啟
- 返回鍵：先回到「機票比價」分頁；在首頁時連按兩次才離開
- 深淺主題會同步狀態列與導覽列顏色
- Tailwind 打包進 APK，離線也不跑版（Google 字型需網路，離線時改用系統字型）

## 下載 APK
每次 push 到 `main`，Actions 會自動建置，APK 會出現在：
- 專案頁面右側 **Releases**（建議，直接下載 `.apk`）
- 或 **Actions** → 該次執行 → **Artifacts**

## 版本號
`VERSION` 檔就是版本號（目前 `1.1`），每次以 0.1 進版：1.1 → 1.2 → … → 1.9 → 2.0。
只有版本號改變時才會發布新的 Release（App 也才會收到更新通知）；版本號沒變時只建置、不發布。
發布一律使用正式簽章（GitHub Secrets），沒設定時建置會直接失敗，避免發出無法覆蓋更新的版本。

## 更新網頁
直接用新的 `.htm` 覆蓋專案根目錄那個檔案（根目錄只能有一個 `.htm`），commit 並 push 即可。
`scripts/prepare_web.py` 會在建置時自動移除字體控制並產生 `app/src/main/assets/index.html`。

## 專案結構
```
AsiaTrip Omni Hub 亞洲機酒比價中心.htm   原始網頁（唯一需要維護的網頁檔）
scripts/prepare_web.py                    轉換網頁 → APK 內頁面
web/app-live.js                           App 專用：即時機票／飯店資料、篩選切換
app/src/main/java/.../MainActivity.java   WebView 外殼
.github/workflows/build-apk.yml           自動建置 APK
```
