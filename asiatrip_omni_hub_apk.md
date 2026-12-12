# AsiaTrip Omni Hub 亞洲機酒比價中心 — 功能規格與 APK 開發說明書

> **文件用途**：本文件完整記錄現有單頁式網頁應用程式（`asiatrip_omni_hub.html`）的介面架構、核心功能、互動邏輯與資料結構，供後續 AI 進行 **Android APK 封裝（WebView / Capacitor）** 或 **跨平台／原生 App 重構（Flutter / React Native / Kotlin）** 作為開發規格書（PRD）使用。

---

## 1. 專案概述 (Project Overview)

* **專案名稱**：AsiaTrip Omni Hub 亞洲機酒比價中心
* **產品定位**：類似原生 App 體驗的亞洲旅遊機票與飯店比價工具，主打台灣出發至日本、韓國、台灣離島及東南亞熱門航點，提供「快速比價 → 自由混搭 → 預算試算 → 一鍵直達官網」的一站式流程。
* **現有網頁技術棧**：
  * 單一 HTML 檔案（Single-File App）
  * Tailwind CSS（CDN）+ 自訂 CSS Variables 主題系統
  * Vanilla JavaScript（無外部框架依賴）
  * 瀏覽器 `localStorage` 進行偏好設定持久化

---

## 2. 全域介面與 App Shell 設計 (Global UI/UX)

### 2.1 響應式版面配置
* **桌面版（Desktop）**：左側固定導覽欄（寬度 `268px`）+ 右側主工作區。
* **行動版（Mobile，APK 主要參考版型）**：
  * **頂部標題列（Sticky Header）**：品牌 Logo、字體快捷縮放控制（`A-` / `0pt` / `A+`）、深淺主題一鍵切換鈕、收藏清單快捷徽章。
  * **底部導覽列（Bottom Navigation Bar）**：4 大核心分頁切換（✈️ 機票比價、🏨 飯店比價、⭐ 收藏試算、🚀 傳送門），附帶收藏數量紅點徽章。

### 2.2 全域深淺主題切換 (Dark / Light Mode)
* 支援 **☀️ 淺色模式** 與 **🌙 深色模式** 即時切換。
* 透過 `data-theme="light" | "dark"` 與 CSS 變數控制全站背景、卡片、輸入框、邊框、長條圖與文字對比度。
* 使用 `localStorage`（key: `asiatrip-theme`）自動記憶使用者偏好。

### 2.3 全域字體大小縮放 (Global Font Scaling)
* 提供 **-6pt 至 +6pt（刻度 1pt）** 的全域字體縮放控制（含滑桿、`A-` / `A+` 按鈕、即時數值顯示與一鍵重設）。
* 透過動態調整根元素 `html { font-size: (12 + offset)pt }` 搭配全站 `rem` 相對單位，使左右所有介面同步等比縮放且不破版。
* 使用 `localStorage`（key: `asiatrip-font-offset`）自動記憶設定。

### 2.4 即時回饋機制
* **Toast 通知**：切換主題、調整日期、加入／移除收藏、更新比價時於畫面右下角顯示浮動提示。
* **日期脈衝動畫（`date-pulse`）**：當系統自動校正回程或退房日期時，目標輸入框會顯示紫色脈衝邊框提示使用者。

---

## 3. 核心功能模組規格 (Core Modules)

### 模組一：✈️ 亞洲機票即時比價 (`#tab-flights`)

1. **行程模式切換（Trip Mode）**：
   * **⇄ 來回（同航空）**：同一家航空公司來回組合比價，顯示單人含稅來回預估價。
   * **➔ 單程（去／回分開查）**：依去程與回程日期各自列出單程航班，支援自由混搭不同航空公司；提供「🔀 同時檢視去程＋回程」、「🛫 僅看去程」、「🛬 僅看回程」三種檢視切換。
2. **航點支援（4 出發地 × 38 目的地）**：
   * **出發地（台灣 4 機場）**：台北桃園 (TPE)、台北松山 (TSA)、高雄小港 (KHH)、台中清泉崗 (RMQ)。
   * **目的地（38 機場）**：
     * 🇯🇵 日本（22 機場）：成田、羽田、關西、神戶、名古屋、札幌、函館、旭川、仙台、花卷、新潟、小松／金澤、岡山、廣島、高松、松山／愛媛、福岡、熊本、鹿兒島、佐賀、沖繩那霸、石垣島。
     * 🇰🇷 韓國（5 機場）：首爾仁川、首爾金浦、釜山、濟州、大邱。
     * 🇹🇼 台灣國內線（4 機場）：金門、澎湖馬公、花蓮、台東。
     * 🌏 其他亞洲（7 機場）：曼谷、清邁、新加坡、香港、河內、胡志明市、峴港。
3. **航空公司資料庫（台、日、韓共 17 家）**：
   * 🇹🇼 台灣籍（6 家）：長榮 (BR)、華航 (CI)、星宇 (JX)、台灣虎航 (IT)、立榮 (B7)、華信 (AE)。
   * 🇯🇵 日本籍（4 家）：日本航空 (JL)、全日空 (NH)、樂桃 (MM)、捷星日本 (GK)。
   * 🇰🇷 韓國籍（7 家）：大韓 (KE)、韓亞 (OZ)、濟州 (7C)、德威 (TW)、真航空 (LJ)、釜山 (BX)、易斯達 (ZE)。
4. **航空公司級日期智慧連動**：
   * 去程日期限制 `min = 今天`；回程日期動態限制 `min = 去程日期`。
   * 變更去程日期時，若原回程日期早於或等於去程日期，系統自動往後帶入「去程日期 + 原行程天數（預設 5 天 4 夜）」，並即時更新行程天數徽章（如 `📅 5 天 4 夜` 或 `📅 當日來回`）。
5. **交叉篩選與排序**：
   * **艙等**：經濟艙、豪華經濟艙、商務艙（非經濟艙會自動隱藏廉價航空 LCC）。
   * **國籍篩選**：全部 / 台灣籍 / 日本籍 / 韓國籍。
   * **類型篩選**：全部類型 / 傳統航空 (FSC) / 廉價航空 (LCC)。
   * **排序**：最低價優先、飛行時間最短、起飛時間最早、航空公司名稱。
   * **獨家直飛提示**：若該航線僅單一航空執飛（如松山／愛媛 MYJ、佐賀 HSG），自動顯示 `ℹ️ 此航線目前為單一航空獨家直飛` 徽章。
6. **互動式未來 7 日最低票價趨勢圖**：
   * 依據目前篩選條件即時計算未來 7 日最低票價（與下方列表 100% 同步），自動標示 7 日最低價長條。
   * 單程模式支援切換「🛫 去程 7 日趨勢」與「🛬 回程 7 日趨勢」。
   * 點擊任一長條可直接切換日期並重新比價。
7. **航班卡片資訊**：
   * 顯示航空代碼、名稱、班號、國籍徽章、FSC/LCC 標籤、最低價標籤、起降時間、直飛時長、行李與餐飲規則、預估票價、「加入收藏／預算」按鈕，以及「前往官網查價 ↗」直連按鈕。

---

### 模組二：🏨 亞洲飯店跨平台比價 (`#tab-hotels`)

1. **飯店資料庫（54 間精選飯店）**：
   * 涵蓋 15 個城市／區域分組：東京(5)、大阪(5)、京都(3)、名古屋(4)、札幌／函館(4)、福岡(4)、沖繩(4)、仙台／東北(3)、四國／中國(3)、熊本／鹿兒島(3)、金澤／小松(2)、首爾(4)、釜山／濟州(3)、台灣(4)、曼谷／新加坡／香港(3)，並支援「🌏 全部城市」檢視。
2. **6 大訂房通路同卡片比價**：
   * 並列比較：**🏨 飯店官網**、**🔵 Agoda**、**🔷 Booking.com**、**✈️ Trip.com**、**🟠 易遊網**、**🔴 雄獅旅遊**。
   * 自動標示最低價通路（`🏆 最低價`）、計算其他通路價差（`+XXX`）與最高可省金額，並顯示官網專屬禮遇說明。
3. **直連外部連結**：
   * **飯店名稱**：點擊標題直接開啟該飯店**官方網站**。
   * **Google Maps 膠囊按鈕**：每張卡片第一個特色標籤前固定配置 `📍 Google Maps ↗` 按鈕，點擊直接開啟 Google Maps 查詢該飯店地點與評價。
   * **各通路按鈕**：一鍵帶入飯店名稱或城市跳轉至對應訂房網搜尋頁。
4. **篩選與日期連動**：
   * 支援城市選單、關鍵字即時搜尋（飯店名、車站、溫泉、雙床等）、住宿類型篩選（全部 / 精品商旅 / 五星奢華 / 溫泉泡湯 / 親子推薦）、排序（最低價 / Google 評分）。
   * **入住／退房智慧連動**：退房日自動限制 `min = 入住日 + 1 天`，變更入住日時自動往後帶入退房日，更新 `🌙 X 晚` 徽章並同步連動至「總預算試算」的住宿晚數。

---

### 模組三：⭐ 收藏清單與行程總預算 (`#tab-budget`)

1. **收藏清單管理**：
   * 分區顯示已收藏機票（區分「來回機票」、「單程去程」、「單程回程」徽章，方便混搭管理）與已收藏飯店（顯示最低價通路與每晚房價），支援單筆移除或一鍵清空。
2. **行程總預算試算器**：
   * 可自由調整「旅客人數」、「住宿晚數」、「訂房間數」，即時計算：
     * 機票小計 = `Σ(已收藏機票單價) × 旅客人數`
     * 住宿小計 = `Σ(已收藏飯店最低每晚價) × 住宿晚數 × 訂房間數`
     * 預估總預算 & 平均每人分攤費用
3. **亞洲 6 國旅遊匯率速算器**：
   * 輸入新台幣 (TWD) 即時換算日圓 (JPY)、韓元 (KRW)、泰銖 (THB)、新幣 (SGD)、港幣 (HKD)、越南盾 (VND)。

---

### 模組四：🚀 官網快速傳送門 (`#tab-launcher`)

* 依 **🇹🇼 台灣籍航空 (6 家)**、**🇯🇵 日本籍航空 (4 家)**、**🇰🇷 韓國籍航空 (7 家)** 與 **🏨 訂房平台與旅行社 (6 大通路)** 四大區塊分類整理，提供卡片式簡介與一鍵直達官網連結。

---

## 4. 核心資料結構摘要 (Data Schema)

若後續需轉換為原生 App（如 Flutter / Kotlin），可參考以下資料模型：

* `AIRLINES`: Key 為 IATA 二碼代碼（如 `BR`, `JL`, `KE`），包含 `code`, `name`, `enName`, `nat` (`TW`|`JP`|`KR`), `type` (`FSC`|`LCC`), `color`, `baggage`, `url`, `desc`。
* `DEST_INFO`: Key 為機場三碼代碼（如 `KIX`, `NRT`, `ICN`），包含 `name`, `country`, `domestic`, `basePrice`, `durationMin`, `carriers[]`。
* `HOTELS_DATA`: 陣列物件，包含 `id`, `city`, `category`, `name`, `district`, `stars`, `rating`, `highlights[]`, `officialPerk`, `officialUrl`, `prices: { official, agoda, booking, trip, eztravel, lion }`。
* `state`: 管理 `theme`, `fontSizeOffset`, `activeTab`, `tripMode`, `onewayView`, `trendDirection`, `natFilter`, `typeFilter`, `hotelCatFilter`, `flightTripDays`, `hotelNights`, `watchlist: { flights[], hotels[] }`。

---

## 5. 後續轉製 Android APK 建議方案 (APK Conversion Guide)

當您將本文件與 `asiatrip_omni_hub.html` 交給 AI 製作 APK 時，可依需求選擇以下兩種路線：

### 方案 A：快速封裝（推薦 — Capacitor / Android WebView）
直接將現有 `asiatrip_omni_hub.html` 封裝為 Android APK，開發速度最快且 100% 保留現有 UI 與邏輯。
* **建議工具**：Ionic Capacitor 或 Android Studio（Kotlin + `WebView`）。
* **關鍵實作注意事項**：
  1. **離線資源處理**：目前網頁使用 Tailwind CDN 與 Google Fonts，打包 APK 時建議改為本機打包 CSS（避免無網路時跑版），並於 `AndroidManifest.xml` 加入 `<uses-permission android:name="android.permission.INTERNET" />`。
  2. **外部連結與 Google Maps 處理**：網頁中所有 `target="_blank"` 連結（航空公司官網、訂房網、Google Maps）應透過 `WebViewClient.shouldOverrideUrlLoading` 攔截，改以 **Chrome Custom Tabs** 或 **Android 系統 Intent** 開啟（特別是 Google Maps 連結可直接喚起手機內的 Google Maps App）。
  3. **狀態持久化**：務必啟用 `webView.settings.domStorageEnabled = true`，確保深淺主題與字體大小設定可透過 `localStorage` 正常儲存。
  4. **返回鍵（Back Button）處理**：攔截 Android 實體／手勢返回鍵，避免誤按直接退出 App。
  5. **狀態列與安全區（Safe Area）**：配合深淺主題動態調整 Android Status Bar 與 Navigation Bar 顏色，並避開螢幕瀏海／底部手勢條。

### 方案 B：原生／跨平台重構（Flutter / React Native / Kotlin Compose）
若未來計畫串接真實即時票價 API（如 Amadeus、Skyscanner、Agoda Partner API）並上架 Google Play，建議以本規格書為藍本進行重構：
* **導覽架構**：直接使用原生 `BottomNavigationBar` / `NavigationBar` 對應四大分頁。
* **日期選擇器**：改用原生 `DateRangePicker`（支援起訖日區間選取）。
* **本機儲存**：使用 `SharedPreferences` / `DataStore` 取代 `localStorage` 儲存主題、字體縮放與收藏清單。