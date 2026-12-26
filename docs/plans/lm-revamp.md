# 規劃：語言模型改版（活用度＋句型間隔複習＋情境接話）

- **級別**：大（取代語言模型分頁核心機制、新增 Firestore 資料、重要 AI 提示詞；擁有者 2026-12-26 核准需求並同意開規劃）
- **PR**：#（本 PR 只放規劃；實作分 4 個 PR，見「分批」）
- **狀態**：規劃中
- **需求來源**：專案 Knowledge《Huanux-接話遊戲-需求草稿》（2026-12-26 定案版）；以下「已確認」皆為擁有者 2026-12-26 決定，不可違反

## 目標
把語言模型分頁從「每句練到 1000 分、10 組逐組解鎖、背出原句」改成「每個句型一個句庫，在情境裡自己把句型用出來」：
- 句型層級的**活用度**取代每句熟練度
- 句型層級的**間隔複習**取代每句排程與維持複習
- 新增**情境接話**：情境圖片＋對方說，自由用任何正在練習的句型回應，AI 判斷用到哪些句型、是否用對

## 背景與使用情境
- 依擁有者採用的複習四階段（理解 → 提取 → 自動化 → 遷移），現行機制以「想起造過的那一句」為主，流程長、離真實應用遠
- 擁有者在雪梨倉庫工作，要練的是被各種情境觸發時能把句型用出來
- 跟讀（啟蒙的開始）、萃取、教材複述、重逢標籤**不在改版範圍**，只調整它們與句型的連動

## 已確認的需求（擁有者 2026-12-26）
1. 取消句型句子的每句熟練度（0～1000）與分組（10 組 × 10 句）
   - ⚠️ 教材句子的 `MaterialSentence.mastery`（跟讀熟練度、滿分 300）同名但無關，**不動**
2. 造句沒有下限、不分組，一句一句算；每句經造句檢查（沿用 `checkSentence`、語組選填規則）；每造完一句活用度 +1
3. **活用度**（句型層級）：造句 +1；情境接話（或複述）中用對 +1；看提示後才用對也 +1；不設防刷分限制
4. **實戰句庫**：造的句子＋情境接話中新說出、經 AI 修正的句子；同一句用到兩個以上句型 → 使用者選存到哪一個
5. **正在練習的句型**＝至少造過一句（通過檢查）的句型
6. **情境接話**：一題＝情境圖片＋對方說；同一張圖來回 2～3 句；不指定任務句型，可用任何正在練習的句型，一句用兩個也可以
   - 圖片屬共用情境庫、依情境產生（不依使用者句子，避免洩漏答案）；寫實攝影；背景維持至少 30 張；Cloudflare 免費額度，用完隔天補
   - 情境來源：固定情境清單＋從最近跟讀的教材主題產生
   - 對方說類型混合（陳述、抱怨、請求、意見、消息、玩笑、糾正、道謝、問句；沿用 PR #69 已審查的類型表設計）
   - 一局 5 張圖（約 10 分鐘）；對方說完後 8 秒內開口；提供自動模式（對方說完自動錄音）
7. **判定三級**（只有「用錯」影響排程）：✅ 用對；🟡 用對但有更好的說法（算通過）；❌ 用錯＝結構錯或意思／時機錯（依句型已存的中文意思與使用時機）
   - 不算用錯：句型以外的錯、可能是語音辨識聽錯（a／the、can／can't）、語氣不符合場合（只提醒）、有用句型但沒接上對方的話（另計「接不上」）
8. **句型間隔複習**：間隔表 2 → 4 → 8 → 30 → 90 → 180 天（之後維持 180）
   - 句型造完第一句，**隔天**第一次到期
   - 到期後用對 → 拉到下一個間隔；用錯 → 往回退兩格（不歸零）；看提示後才用對 → 間隔不拉長；到期但沒用到 → 維持到期、不扣分
   - 不從句庫抽題，到期時一樣丟情境讓使用者當場用
   - 防止到期句型一直沒被用到：「今天到期」清單（提示、不強制）；AI 寫對方說時優先替到期句型製造時機；過期 > 7 天特別標示、機會更多；一局結束列出「到期但沒用到」
9. **階段與勳章**改看活用度：10＝可用、40＝熟練、100＝精通；已取得的勳章保留
10. **舊功能併入**：複述用對＝情境接話用對（活用度 +1、算一次複習）；重逢標籤與「在教材中出現」照舊，「親口念過」只記錄（不加活用度、不延後複習）；維持複習併入新間隔複習
11. **舊資料**：以前造的句子放進句庫；起始活用度＝已通過檢查的句數；現有句型第一次到期日分散在改版後 7 天內
12. PR #69（對方說類型多樣化）暫停，其設計併入本改版

## 相關檔案（委員會只看得到這些）
- `src/types.ts`
- `src/utils/patternStage.ts`
- `src/utils/maintenanceLogic.ts`
- `src/services/retell.ts`
- `src/services/sightings.ts`
- `netlify/functions/ai-text.ts`
- `netlify/functions/generate-practice-image.ts`
- `netlify/shared/prompts.ts`
- `docs/plans/partner-line-variety.md`
- `docs/plans/auto-shadow-mic-stop.md`

## 做法（草案）

### A. 資料模型（只新增、不改寫既有資料）
- `LanguagePattern` 新增選填欄位（舊句型沒有時以預設值讀取）：
  - `appliedCount?: number` — 情境接話／複述用對的累計次數
  - `review?: { level: number; dueAt: number; lastReviewedAt?: number; lastResult?: 'correct' | 'hint' | 'wrong' }` — `level` 是間隔表索引（0＝2 天…5＝180 天），`dueAt` 是雪梨日
- **活用度＝已通過檢查的句數（`exampleSentences` 中 `checked`）＋ `appliedCount`**：讀取時計算，不另存總數 → 舊資料不需改寫，起始活用度自動等於已通過檢查句數
- **實戰句庫**：
  - 造句仍寫入 `exampleSentences`（沿用檢查與存檔流程）；新造的句子**不再有 `groupIndex`**（型別改選填），id 改 `s_{時間}_{亂數}`，舊 `p_{g}_{i}` 句子照舊可讀
  - 情境接話存下的句子另存子集合 `languagePatterns/{id}/usages/{autoId}`：`{ text, original, sceneId, sessionId, createdAt, verdict }` → 避免句型文件超過 1MB（比照重逢 `sightings` 子集合）
  - 句型詳情的句庫＝兩者合併顯示
- **情境庫**：新集合 `scenes/{sceneId}`（使用者底下）：`{ titleZh, category(13 大類), settingZh, settingEn（產圖用）, source: 'preset' | 'material', materialId?, imageUrl?, imagePath?, imageStatus, createdAt, lastUsedAt? }`
- **對方說快取**：`scenes/{sceneId}/openers/{hash(到期句型組合)}`：`{ partnerLineEn, partnerLineZh, partnerLineType, targetPatternIds, createdAt }`
- **接話紀錄**：`sceneSessions/{sessionId}`：每張圖的每一輪（對方說、使用者逐字稿、判定結果、修正、是否看提示）——供結算畫面、診斷與日後分析
- **第一次到期日**：`review` 不存在且句型有 ≥1 句已檢查 → 以 `hash(patternId) % 7 + 1` 天後為虛擬到期日顯示；第一次被判定（用對／用錯）時才寫入 `review`（不做批次初始化）；改版後新造第一句的句型 → 寫入 `review = { level: 0, dueAt: 隔天 }`

### B. 間隔複習邏輯（純函式 `src/utils/patternReview.ts`）
- `REVIEW_INTERVALS = [2, 4, 8, 30, 90, 180]`
- `applyReviewResult(review, result, today)`：
  - 到期（`dueAt <= today`）且用對 → `level = min(level+1, 5)`，`dueAt = today + INTERVALS[level]`
  - 看提示後用對 → `level` 不變，`dueAt = today + INTERVALS[level]`
  - 用錯（不論是否到期）→ `level = max(level-2, 0)`，`dueAt = today + INTERVALS[level]`
  - 未到期但用對 → `level` 不變，`dueAt = max(dueAt, today + INTERVALS[level])`（提早用對不升級，避免同一天連升）
- 例：第一次到期日用對 → 4 天後；再用對 → 8 天後 → 30 → 90 → 180；在 30 天那級用錯 → 4 天後（與擁有者核准的例子一致）
- `isOverdue(review, today) = today - dueAt > 7`

### C. 情境庫與情境圖
- 固定情境清單常數（約 30 個，涵蓋倉庫、超市、電話客服、看房、醫療掛號、交通、社交…，每個含 `settingEn` 與 13 大類）
- 教材情境：新教材存檔後（或第一次開情境接話時），以文字 AI 從最近 3 份跟讀教材產生 1～2 個情境描述（不重複既有）
- 產圖：新 Background Function `generate-scene-image`（沿用 `generateCloudflareImage`、寫實攝影、主體置中、提示詞只寫正面描述），依 `settingEn` 產圖，寫回 `scenes/{id}`；Cloudflare 失敗不使用付費，隔天補
- 維持至少 30 張有圖的情境；不足時背景補產（一次最多 N 張、6 小時內不重複請求，比照練習圖片）

### D. 情境接話（核心）
- 新元件 `SceneDialogueView`（一局 5 張圖）：每張圖 → 取得對方說（快取或產生）→ 播放 → 8 秒內開口錄音（沿用 `micSession`、靜音偵測、PR #70 的收音判斷）→ 轉文字（沿用錄音轉文字）→ AI 判斷 → 顯示結果 → 對方依你的回答再說一句（最多 3 輪）→ 下一張圖
- 新 `ai-text` task：
  - `sceneOpener`：輸入情境、到期與過期句型（文字＋中文意思＋使用時機，最多 N 個）、建議類型 → 回傳對方說（英文＋中文＋類型）
  - `sceneTurn`：輸入情境、到目前為止的對話、使用者逐字稿、**正在練習的句型清單**（文字＋中文意思＋使用時機）→ 回傳 `usedPatterns: [{ patternId, verdict: 'correct' | 'better' | 'wrong', note, correctedSentence }]`、`connected: boolean`、`toneNote?`、`nextPartnerLine?`（最後一輪不給）
  - 後端驗證：patternId 逐筆比對傳入清單、verdict 白名單、字數上限；對方說只放那句話本身（沿用 PR #69 的去前綴、去 emoji、字數上限、洩漏檢查思路）
- **看提示**：每一輪可按「看提示」顯示到期句型中你造過的一句；看過後該輪用對 → 判定為 `hint`
- **寫入**（交易）：每個用到的句型依判定更新 `appliedCount`（用對、🟡、看提示都 +1）與 `review`（`applyReviewResult`）
- **結算畫面**：每張圖的對話、用到的句型與判定、修正說法、語氣提醒、「到期但沒用到」清單；每句可「存進句庫」（用到多個句型時選一個）
- **自動模式**：對方說完自動錄音、靜音送出、自動下一輪（沿用自動練習的開始手勢、Wake Lock、停止條件）

### E. 今日複習與畫面改版
- `TodayReviewView` 改為：今天到期／過期句型清單（過期 > 7 天標示）＋「開始一局」「自動模式」；移除「句型＋組」待練卡、維持卡
- 句型庫卡片、句型詳情：以活用度、間隔等級與下次複習日取代 10 段長條與 10×10 地圖；句型詳情顯示實戰句庫
- 造句頁：取消「第 g 組第 i 句」，改成句庫清單＋造句輸入（檢查、語組、示範例句加入沿用）
- 移除 `GroupSelectionView`、`GroupDetailView`、`MasteryMap`、`PatternPracticeSessionView` 的念出來練習入口（程式碼在最後一個 PR 清除）
- 勳章、深度階段改用活用度（`getMasteredCount` → 新 `getUsageCount`）

### F. 舊功能連動
- 複述 `saveRetell`：`correct` → `appliedCount +1`＋`applyReviewResult(correct)`；`incorrect` → `applyReviewResult(wrong)`；不再呼叫 `postponeMaintenance`
- 重逢 `recordActiveSighting`：拿掉 `postponeMaintenance`，只記 `activeCount`
- 維持複習：`initMaintenance`／`applyMaintenanceResult`／`postponeMaintenance` 不再被呼叫；`maintenance` 欄位保留不刪

## 分批（每批一個 PR，各自走階段二）
| 批次 | 內容 | 上線後使用者看到 |
|---|---|---|
| ① 資料與規則 | A 的型別與讀取、B 純函式、活用度計算、勳章與階段改看活用度、複述與重逢連動（F） | 勳章與階段改看活用度；其他照舊 |
| ② 情境庫 | C：情境清單、`scenes` 集合、`generate-scene-image`、教材情境、背景補產 | 背景開始累積情境圖（畫面上可先在個人頁看數量） |
| ③ 情境接話 | D：`SceneDialogueView`、兩個新 task、寫入、結算、存進句庫、自動模式；從語言模型分頁進入 | 可以玩情境接話；舊今日複習仍在 |
| ④ 今日複習與畫面改版 | E：今日複習改版、造句頁去分組、句型庫與詳情改版、移除舊練習與 10×10；清除死碼與舊測試 | 完整新版 |
- ①～③ 期間舊今日複習照常運作；③ 存下的情境句子在子集合，不影響舊畫面；① 新造句子沒有 `groupIndex` 的影響要在 ① 處理（舊畫面略過或歸入顯示）

## 驗收條件（每批細節在該批 PR 定稿）
1. ① 活用度＝已檢查句數＋`appliedCount`；舊句型沒有新欄位時讀得到正確值（✅）
2. ① `applyReviewResult` 依「間隔複習」規則與例子（✅）
3. ① 勳章與階段門檻 10／40／100 改看活用度；已取得勳章不收回（✅）
4. ① 複述用對 → 活用度 +1 並套用間隔規則；重逢只記錄（✅）
5. ① 虛擬第一次到期日分散在 7 天內、同一句型結果固定（✅）
6. ② 固定情境清單 ≥ 30、每個有 13 大類與產圖描述；產圖失敗不使用付費（✅）；👀 圖片不含文字、主題相符
7. ③ `sceneTurn` 後端驗證：表外 patternId、表外 verdict 丟棄；不算用錯的類別不會判 wrong（✅ 提示詞測試＋後端整理測試）；👀 實際判定合理
8. ③ 寫入交易：同一輪多個句型各自更新；晚到的判定不寫到錯的局（✅）
9. ③ 同一張圖最多 3 輪、一局 5 張；8 秒內沒開口 → 該輪記「沒開口」不送評分（✅）
10. ④ 今日複習只依句型 `review` 排程；舊 `mastery`／`maintenance` 不再被讀（✅ 原始碼檢查＋行為測試）
11. 全部：既有資料不被改寫（✅ 測試確認寫入只碰新欄位與新集合）；`check.sh` 通過
12. 👀 iPhone 實機：一局 5 張圖完整玩完、自動模式、看提示、存進句庫

## 手動試用步驟
（各批 PR 定稿）

## 不要做的事
- 不改跟讀、萃取、複述、重逢的核心流程（只改連動）
- 不刪除、不改寫既有 `mastery`、`groupIndex`、`unlockedGroups`、`maintenance`、題目欄位
- 不使用付費圖片模型
- 不設防刷分限制（擁有者決定）

## 資料相容與備份
- 新程式必須能讀舊格式：舊句型沒有 `appliedCount`、`review` 時以預設值讀；舊句子有 `groupIndex` 照舊顯示在句庫
- 是否改寫既有資料：**否**。只新增欄位（`appliedCount`、`review`）、新集合（`scenes`、`sceneSessions`）、新子集合（`usages`）；造句仍以交易附加到 `exampleSentences`（與現行相同）
- Merge 前的備份方式：因不改寫既有資料，每批不另做備份；④ 移除舊畫面前再確認一次沒有任何寫入會清掉舊欄位

## 新增套件
無

## 決策紀錄
- 2026-12-26：擁有者核准需求（見上方「已確認的需求」）並同意開規劃；PR #69 暫停併入

## 進度紀錄
- 2026-12-26：建立規劃文件（架構盤點由 Explore 子代理完成）
