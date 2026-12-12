# AsiaTrip Omni Hub 亞洲機酒比價中心 — Android App

把 `AsiaTrip Omni Hub 亞洲機酒比價中心.htm` 封裝成 Android APK（WebView），由 GitHub Actions 自動建置。
功能規格見 [asiatrip_omni_hub_apk.md](asiatrip_omni_hub_apk.md)。

## 與網頁版的差異
- 移除字體放大／縮小（A- / A+ / 滑桿）；字級依螢幕寬度自動調整（手機 16px、平板 17.3px）
- 所有選項集中在底部導覽列：機票、飯店、收藏、傳送門、⚙️ 設定
- 設定頁：深淺主題、自動檢查更新開關、立即檢查更新（從 GitHub Releases 下載並安裝）
- 版型以寬度判斷：寬與高都 ≥ 600dp 為平板（Galaxy Tab S9 FE），其餘為手機（S26 Ultra，含橫放）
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
app/src/main/java/.../MainActivity.java   WebView 外殼
.github/workflows/build-apk.yml           自動建置 APK
```
