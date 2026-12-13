# 規劃：集體萃取（伺服器背景、不限句數、最快速度）

- **級別**：大（新增 Firestore 集合與欄位、新增背景函式與多路平行 AI 呼叫、會產生付費 AI 呼叫；擁有者 2026-12-13 選擇「伺服器背景」）
- **PR**：#67
- **狀態**：完成，待擁有者設定環境變數並在預覽網站試用

## 目標
教材詳情的「已完成」分頁新增「萃取全部未萃取（N 句）」：
1. 按下後交給**伺服器背景**執行；可以離開頁面、鎖螢幕、關 App，都不影響
2. **句數沒有上限**（擁有者驗證方式 1：很多句一起進行，沒有上限）
3. **用最快的速度**得出結果（擁有者驗證方式 2）
4. 完成後回到 App 看「集體萃取結果」，逐句勾選後存入句型庫；每句一樣經過萃取＋審核、依英文程度

## 背景與使用情境
- 擁有者 2026-12-13：「已完成頁面有集體萃取功能嗎？」→ 目前只能逐句按「萃取」
- 擁有者選做法 A（逐句萃取＋審核，結果合在一起勾選），不選「整段合成一次萃取」（沒有審核、最多 12 個、無法對應句子）
- 擁有者要求：伺服器背景、句數不設上限、最快速度；「先開委員會尋找並規劃解決辦法」

## 相關檔案
- `src/components/MaterialDetailView.tsx`（已完成分頁、單句萃取 `handleExtract`／預覽／`markExtracted`）
- `src/services/gemini.ts`（`extractPatternsFromSentence`：萃取→審核→合併）
- `src/services/patternSave.ts`（`savePatternsWithDedup`、`listPatternsFromSentence`）
- `netlify/functions/ai-text.ts`（`extractFromSentence`、`reviewExtraction`、`classifyPatterns` 分支）
- `netlify/shared/aiKeys.ts`（`callQualityTextMeta`、`callGeminiFreeThenPaid`）
- `netlify/shared/prompts.ts`（萃取、審核提示詞與程度）
- `netlify/functions/save-material.ts`、`netlify/shared/saveMaterial.ts`（既有背景函式：ID Token、租約、樂觀寫入、派工、origin 檢查）
- `netlify/shared/firestoreRest.ts`（後端以使用者 ID Token 讀寫 Firestore）
- `src/components/SaveStatusBanner.tsx`、`src/services/backgroundSave.ts`（既有全域背景進度、交易開工）
- `docs/plans/background-material-save.md`（上次背景存檔的委員會結論）

## 目前的程式（2026-12-13 讀碼）
- 單句萃取（前端）：`extractFromSentence`（Groq gpt-oss-120b medium，10 秒逾時 → Gemini 免費 3.6 Flash → Gemma 4 31B → 付費 3.6／3.5 Flash）→ 有結果才 `reviewExtraction`（同一條鏈）→ 前端合併 keep/fix/drop（審核失敗沿用萃取結果）→ 預覽勾選 → `savePatternsWithDedup`（每次讀整個句型庫＋呼叫一次 `classifyPatterns`；後端限制候選 ≤ 50、既有 ≤ 2000）→ `markExtracted`
- `markExtracted(index)` 用畫面上的句子陣列整個寫回（PR #66 學到：會蓋掉同時間的其他修改）
- 背景函式慣例：`config = { background: true }`（每次最多 15 分鐘、平台回 202；**函式失敗時平台會在 1、2 分鐘後重試**）；後端用**使用者 ID Token＋REST**（不用服務帳號）；以租約與 `updateTime` 前置條件防舊執行覆蓋；可呼叫自己網站的其他函式派工

## 速度的限制（2026-12-13 查證）
- Groq 免費 gpt-oss-120b：每分鐘 30 次、8,000 tokens、每天 1,000 次。萃取＋審核一句約 5～7 千 tokens → **Groq 每分鐘只撐得住約 1 句**
- Gemini 免費各模型每分鐘只給少量請求；付費金鑰上限高得多（費用每句很少，句數多會累積）
- 背景函式每次最多 15 分鐘；ID Token 一小時到期，使用者關 App 後前端無法換新

## 設計（定案版：已併入問題盤點、委員會兩輪 O-1～O-12、退回判斷 O-13～O-15；與下方各輪紀錄不一致時以本節為準）

### 1. 工作文件與四種操作
`artifacts/{appId}/users/{uid}/extractJobs/{materialId}`，子集合 `results/{sentenceId}`

| 操作 | 允許的狀態 | `jobId` | `attempt` | `results` |
|---|---|---|---|---|
| 開新一批 | 沒有工作文件 | **新產生的隨機值**（只含英數、`-`、`_`；不用 materialId） | 1 | 無 |
| 續接 | `paused`；或 `running` 但心跳超過 3 分鐘**且租約已過期** | 不變 | +1 | 保留 |
| 重試失敗句（使用者按） | `done`、`error` | 不變 | +1 | 保留；`runMode: 'retryFailed'`：只認領 `failed` 與沒有結果的句子（O-18） |
| 放棄／存檔完成後清理 | 任何 | — | — | 先改 `abandoning`（開工一律拒絕）→ **先**每批最多 100 筆刪完 `results` → **最後**刪工作文件；中斷就下次打開繼續刪 |

- 都用**前端交易**（比照 `backgroundSave` 的交易開工），兩台裝置同時按只有一台成功
- 續接、重試只用 `update` 改 `attempt`、`status`、`runMode`、`requestedAt` 並清租約，**不可整份覆寫**（會清掉 `jobId`）
- `runMode`：開新一批＝`'resume'`（跳過 `ok` 與 `failed`）；重試失敗句＝`'retryFailed'`（跳過 `ok` 與「這次 `attempt` 才失敗的 `failed`」，重做較早失敗與沒有結果的句子）；**續接保留原本的 `runMode`**；body 也帶同一個值，後端以工作文件為準（O-21）
- `cancelled`：使用者在執行中按「停止」產生；之後可「重試失敗的句子」（沒結果的句子會做）或「放棄」
- **兩個階段共用同一套狀態**（O-A）：萃取階段 `phase: 'extract'`；存檔後進入 `phase: 'seeds'`，狀態一樣用 `running`／`paused`／`error`。續接、暫停、心跳逾時、租約全部沿用，**續接保留 `phase`**；後端依 `phase` 分流。「整棒沒進度」在例句階段改看 `seedDone` 有沒有增加。例句階段期間同一份教材不能開新一批（畫面說明「示範例句產生中，完成後才能再集體萃取」）
- `abandoning` 的清理由 `ExtractStatusBanner`（App 打開時）接手繼續刪，刪完才允許開新一批（O-20）
- 工作文件欄位：`jobId`、`runMode`、`status`（`running`／`paused`／`done`／`error`／`cancelled`／`abandoning`）、`phase`（`'extract'`｜`'seeds'`）、`pauseReason`、`resumeAfter`、`seedQueue`、`seedDone`、`attempt`、`level`（開頭讀一次）、`materialTitle`、`createdAt`、`requestedAt`、`leaseId`、`leaseUntil`、`leg`、`heartbeatAt`、`done`、`failed`、各模型呼叫數、統計（見第 4 節）、`errorMessage`
- **不放句子快照**：後端自己讀教材挑句子

### 2. 開始（前端）
- 「已完成」分頁的按鈕「萃取全部未萃取（N 句）」；N＝未刪除、`isSentenceCompleted`、`extracted` 不是 true；N = 0 不顯示
- 測試模式（D9）：環境變數 `VITE_EXTRACT_BATCH_TEST_ANY_SENTENCE=1`（只設在預覽網站；前端建置時讀得到、背景函式也讀同一個）→ 前端的 N 與按鈕、後端挑句子都包含練習中的句子（O-16）
- 先確認：「約 N 句；只用免費模型，句子多時可能分幾天完成」（D8）
- 交易開新一批 → `getIdToken(true)` → 呼叫 `extract-batch`，body `{ idToken, materialId, attempt }`；等最多 10 秒的 202，失敗 → `status: 'error'`
- 工作進行中：那幾句的單句「萃取」按鈕停用

### 3. 後端 `extract-batch`（Background，每棒最多 15 分鐘）
- 外殼：接住所有錯誤、一律回 200；平台失敗重試（1、2 分鐘後）靠租約擋住
- **白名單** `EXTRACT_BATCH_UIDS`（D3）；不符、金鑰錯誤 → 寫 `status: 'error'` 與原因
- `verifyRealUserToken` → 讀工作文件：`status == 'running'` 且 `attempt` 相符 → **搶租約**（`leaseId`、`leaseUntil` = 現在 + 3 分鐘、`leg`；`updateTime` 前置條件）；租約由別人持有且未過期 → 結束
- **讀教材本身**挑句子：未刪除、`isSentenceCompleted`（D9 測試模式例外）、未萃取；再依 `runMode` 排除：`resume` 排除「`jobId` 相同且 `state` 為 `ok` 或 `failed`」的句子（O-14）；`retryFailed` 排除 `ok` 與「`state == 'failed'` 且 `attempt` 等於本次 `attempt`」（O-18、O-21：同一次重試跨棒不會重複付費）；教材不存在 → `error`
  - 句子或翻譯超過 1000 字 → 直接記 `failed`（原因：太長）；程度只用工作文件的 `level`，經 `normalizeLearnerLevel`
- **AI 處理池**：
  - **只用免費模型**（擁有者 2026-12-13 決定 D1）：Groq gpt-oss-120b、Gemini 3.6 Flash（免費金鑰）、Gemma 4 31B（免費金鑰）——與單句萃取同一組品質模型，不用 Flash Lite；**不呼叫付費金鑰**
  - **新增只用免費金鑰的呼叫函式**（O-B）：現有 `callQualityTextMeta`／`callGeminiFreeThenPaid` 遇 429 會改用付費金鑰、`callGroq` 不回傳標頭，**集體萃取不可使用**。在 `aiKeys.ts` 新增 `callFreeModel(model, prompt, opts)`：只用 `GEMINI_API_KEY`／`GROQ_API_KEY`，回傳 `{ text } | { error: 'rateMinute' | 'rateDay' | 'timeout' | 'other', retryAfterMs? }`
    - 分辨每分鐘與每日：Gemini 錯誤內容的 `quotaId`（含 `PerDay` 或 `PerMinute`）與 `retryDelay`；Groq 的 `retry-after` 標頭與錯誤內容裡的 `TPD`/`RPD`（每日）或 `TPM`/`RPM`（每分鐘）
    - 測試用假的 Groq 回應與假的 Gemini SDK 錯誤物件；原始碼檢查：集體萃取的檔案不 import 付費相關函式、不讀 `GEMINI_PAID_API_KEY`
  - **多模型平行排程（免費下的最快）**：每個模型各自一條佇列與「每分鐘額度」計數（請求數＋token 數；初始值取自 AI Studio／Groq 主控台的額度，用環境變數 `EXTRACT_BATCH_FREE_LIMITS` 設定，可隨時調整），句子派給「現在還有額度」的模型；三個模型同時跑，總速度＝三個額度相加
    - 遇 429：讀回應的 Retry-After（沒有就等到下一分鐘），那個模型暫停，句子交給其他模型；**429 不算次數**
    - **每日額度用完**（三個模型都回每日上限）：把已完成的寫入，`status: 'paused'`、`pauseReason: 'freeQuota'`、`resumeAfter`（Gemini 每日額度在太平洋時間午夜重設，用時區計算：雪梨夏令時間約 19:00、冬令約 17:00；Groq 依回應的 retry-after）；App 在那之後打開時自動續接（第 5 節）
    - 萃取與審核分開排隊：同一句的審核可以交給另一個模型
  - 每次 AI 呼叫 60 秒逾時；**逾時同一句累計 3 次 → `failed`**（O-14；計數在記憶體，交棒時歸零最多多付一兩次，可接受）
  - 只有**萃取**步驟的解析失敗、內容錯誤算次數，最多 2 次（第 2 次換模型）→ `failed`
  - **審核步驟失敗（呼叫失敗、空內容、JSON 壞掉）不重試、不計次**：寫 `state: 'ok'`、`reviewed: false`、沿用萃取句型（與單句萃取的 `catch` 相同，O-17）
  - **集體萃取的提示詞不要求示範例句**（擁有者 2026-12-13 同意「大幅減少 token」）：`buildExtractFromSentencePrompt` 加選填參數 `withSeeds`（預設 true＝與現在完全相同，舊測試與 B2 快照不變）；集體萃取傳 false：拿掉「■ 示範例句 seedExamples」整段與輸出格式中的 `seedExamples`。其餘規則一字不改
  - 萃取與審核使用 `netlify/shared` 的同一套提示詞函式與整理函式（`buildExtractFromSentencePrompt`、`buildReviewExtractionPrompt`、`normalizeExtractedPatterns`、`cleanAndParseJSON`）；**審核結果的檢查**（修正後寫法要通過 `isAcceptablePatternText` 否則當刪除、寫法沒變當保留、字數截斷）與 keep/fix/drop 合併，抽成 `netlify/shared` 的純函式，**測試證明輸出一致**（O-13、O-17）：測試直接呼叫真正的 `ai-text` handler（mock 驗證與 `callQualityTextMeta`），把同一份審核 JSON 的 handler 輸出送進前端相同的合併，與純函式比；`isAcceptablePatternText` 直接 import `extractNormalize.ts`，不複製
  - `ai-text` 一行都不改（舊測試用正規表示式釘住寫法）
- **單一寫入者**：結果先放記憶體佇列，約每 2 秒一次 `runOptimistic`：重讀工作文件確認 `status`、`attempt`、`leaseId`、`leg` 都是自己的 → 一次 commit（每次最多 100 筆）：
  - `results/{sentenceId}`：`jobId`、`attempt`、`state: 'ok' | 'failed'`、`patterns`、`review`（含 `reviewed: false` 時）、`model`、`ms`、`reason?`
    - **整份取代，不合併**（O-15、O-19）：同一筆 commit 先用新增的 `batchGet`（一次讀回多份文件的 `updateTime` 並填進前置條件）讀結果文件——不存在 → `create`；存在（不論是誰的）→ 以讀到的 `updateTime` 為前置條件**整份取代**（`firestoreRest` 新增 `replace`：不帶 `updateMask` 的寫入；`runOptimistic` 與 `runTransaction` 都要支援），舊的 `plan`、`saved`、`reason`、`patterns` 都不留。舊一棒仍因同一筆 commit 的工作文件前置條件失敗而整筆丟掉。結果文件用 REST 分頁列出，不逐筆 GET
  - 工作文件：`done`、`failed`、各模型呼叫數、統計、`heartbeatAt`，並**延長 `leaseUntil`**
  - 確認失敗（取消、被接管、attempt 變了）→ 丟掉佇列、停止送新句子、結束
- **接力（沒有上限）**：剩約 2 分鐘到 15 分鐘 → 停止送新句 → 等進行中的呼叫（最多 60 秒）→ 寫完最後一批 → 同一次 commit 釋放租約、`leg + 1` → 派工給下一棒（只派到請求本身且在允許清單的 origin；不符或失敗 → `paused`）
  - ID Token 到期：解析到期時間，下一棒來不及跑完 → 不派工、寫 `paused`（之後依 D2）
  - 防失控：**以進度判斷**——一整棒沒有任何一句變成 `ok` 或 `failed` → `error`；不設棒數上限（O-2）
- 全部完成 → `status: 'done'`、`finishedAt`、`elapsedMs`
- 日誌只記：棒次、句數、模型、毫秒、狀態碼；不記句子內容、Token、AI 回應原文

### 4. 速度統計（工作文件，供驗證方式 2 實測）
總時間、實際同時數變化、每句時間中位數／最慢 5%、429 次數、逾時、重送、最終失敗、各模型呼叫數與 429 次數、每日額度暫停次數、每句產出數、drop／fix、空結果、各模型比例、句子長度分布

### 5. 前端：全域進度、續接與結果
- 新元件 `ExtractStatusBanner`（不沿用 `SaveStatusBanner` 的按鈕），監聽 `extractJobs`：
  - 執行中：「集體萃取中：〈教材〉12/40」
  - 完成：「〈教材〉集體萃取完成（1 分 12 秒），查看結果」，一直顯示到處理完
  - 可續接的狀態（第 1 節）：App 打開時自動續接；`pauseReason: 'freeQuota'` 要等到 `resumeAfter` 之後，之前顯示「免費額度用完，〈依 `resumeAfter` 算出的雪梨時間〉後打開 App 會自動繼續」（不寫死時間）；失敗才顯示「繼續」
  - `abandoning`：App 打開時自動繼續清理（O-20）
  - `error`：原因＋「重試失敗的句子」「放棄」
- 「集體萃取結果」畫面：**依 `jobId` 讀** `results`（一次讀取）；依句子分組、可折疊、預設全勾、「全選／全不選」；失敗句列在最下面可「重試失敗的句子」；`done` 時就有「放棄」；顯示總時間與各模型呼叫數
  - 存檔前重讀教材：已單句萃取或已刪除的句子預設不勾並標示
- **存檔（可恢復）**：
  1. 去重（`classifyPatterns` 沿用現有 `ai-text` 的模型順序：免費優先、必要時付費；篩選後每批很小）：純函式 `selectExistingForClassify` 篩選既有句型（第 6 節），**每批約 10 句的候選**呼叫 `classifyPatterns`；分類 API 失敗 → 停止這次存檔並提示，不可悄悄全部當新句型
  2. 把每句「已解析好的寫入計畫」寫進 `results/{sentenceId}.plan`（候選原始 index、relation、目標 id；同批候選互相指涉時解析成固定 id）；續存不再呼叫 AI
  3. **一句接一句**，每句一筆前端交易：先讀 `results/{sentenceId}`（已 `saved` 就跳過）、教材、目標句型 → 寫入：
     - 新句型 id ＝ `bx_{jobId}_{sentenceId}_{候選原始 index}`，**不存在才建立**；已存在且 `sourceSentenceId`、`text` 相同 → 視為已寫入；內容不同 → 這句失敗並提示
     - 同一份文件只寫一次：新句型的相關連結、例句在建立時一起寫；同一既有句型的多個更新合併成一次 `arrayUnion(a, b)`；目標既有句型已被刪 → 這句失敗並提示
     - `results/{sentenceId}.saved = true`；教材該句（以 `sentenceId` 對應）`extracted = true`
  4. 沒勾任何句型的 `ok` 句子也標記已萃取（D7）；**`failed` 的句子不標記**，下次可再萃取
  5. 全部存完 → **先**用一筆前端交易把工作文件改成 `phase: 'seeds'`、`status: 'running'`、`attempt + 1`、`seedQueue`（從各句 `results/*.plan` 算出這次新建立的句型 id）、清租約（O-D）→ 呼叫背景函式 → **再**分批刪 `results`（每批最多 100 筆；中斷由 `ExtractStatusBanner` 下次打開接著刪）；`seedQueue` 為空 → 走第 1 節清理流程
- `markExtracted`（單句萃取也一起改）：交易內讀最新句子陣列、以 `sentenceId` 只改這一句
- 刪除教材時：一併走放棄流程

### 6. 去重篩選 `selectExistingForClassify`（純函式，不新增套件）
1. 正規化：小寫、去掉 `[...]` 與標點；停用詞只限 a、an、the、be、is、are、was、were、to、of、in、on、for、and、or、that、this、it
2. **必收**（不受名額限制）：正規化後相同；或較短一方的內容字是較長一方的子集；沒有內容字的結構句型改比「功能字序列」
3. 其餘依共享內容字的稀有程度加分，再加中文意思的長詞重疊，同大類補足
4. 必收的裝不下就拆成第二次呼叫，不可丟出清單當成新句型
5. 上限同時看筆數（300）與字數（既有清單 ≤ 12,000 字）
- 只可能漏掉「同義」，不可漏掉「重複」或「變體」

### 7. 示範例句：存入後在背景用免費模型產生（擁有者 2026-12-13 決定）
- 存檔完成後進入例句階段（第 5 節第 5 步）：同一個背景函式依 `phase: 'seeds'` 處理 `seedQueue`
- 後端逐一讀句型：**例句少於 5 句才產生**（O-C：同批重複句可能已經把來源句加進去，只看「空的」會漏掉）；原有例句保留，新的接在後面，原有例句也放進不可重複清單；提示詞用現有的 `buildRegenerateSeedsPrompt`（依工作文件的 `level`）；例句的後續過濾（`ai-text` `regenerateSeeds` 分支裡的檢查）抽成 shared 純函式並測試輸出一致；同樣只用免費模型、多模型排程與每日額度暫停
- 寫回句型時以讀到的 `updateTime` 為前置條件、只寫 `seedExamples`；句型被刪 → 略過；使用者同時手動「重新產生」：使用者先寫 → 背景那筆前置條件失敗、重讀後已 ≥ 5 句就略過；背景先寫 → 使用者的結果蓋掉（留下使用者的版本）
- 每寫完一個句型，工作文件 `seedDone + 1`；同一句型例句產生失敗 2 次（不含 429）→ 略過並 `seedDone + 1`，記在 `seedSkipped`；全部完成 → 刪工作文件（仍有殘留 `results` 時先刪完）
- 例句階段 `error` 時的按鈕：「重試」＝續接例句階段（`attempt + 1`）；「放棄」＝不再產生例句、刪工作文件（已存入的句型不受影響，可之後在句型詳情按「重新產生」）
- 畫面顯示「示範例句產生中 12/30」；句型詳情與練習畫面讀 `extractJobs` 的 `seedQueue`，句型在佇列裡且例句少於 5 句時顯示「示範例句產生中」
- 單句萃取不變（仍在萃取時就寫例句）

### 8. 速度估計（未實測；以第 4 節實測為準）
- 不寫例句後，每句萃取＋審核約 3～4 千 token（原本 5～7 千）
- 只用免費時，速度由三個模型的每分鐘額度決定：例如三個模型合計每分鐘可處理約 N 句，100 句約 100／N 分鐘；**實際額度要看 AI Studio 與 Groq 主控台**，實測後寫進報告
- 一次送多句的提示詞：審核無法逐句對應、截斷會一次壞一組（不採用）

## 委員會第一輪（2026-12-13）的修正（紀錄；已併入上方設計）
參與：Codex、Gemini 3.8 Flash、Nemotron、DeepSeek、Grok（laguna 下架未回應）：

- **O-1 🔴（Codex、Grok）續接會讓結果消失**：續接時 `attempt + 1`，但先前的結果帶舊 attempt → 結果畫面讀不到。
  → 分開兩個識別：`jobId`（開工時產生，同一批結果從頭到尾不變）＋ `attempt`（每次執行／續接 +1，只用來擋舊執行）。結果文件帶 `jobId`，結果畫面依 `jobId` 讀取。測試：「第一輪完成部分 → 換 Token 續接 → 全部結果都在」
- **O-2 🔴（Codex）沒有上限的承諾要講清楚**：B 在關 App 超過 Token 效期時一定會暫停；「最多 20 棒」也是硬上限。
  → 取消「最多 20 棒」，改成**以進度判斷**：一整棒沒有任何一句完成或失敗 → `error`（擋失控，但不限句數）。D2 改寫成兩種承諾讓擁有者選（見 D2）
- **O-3 🔴（Codex）存檔中斷仍可能重複**：句型用隨機 id、逐筆寫入，標記交易之前關 App 就會重存。
  → **可恢復的存檔協定**：
  1. 先把這句的分類結果（`classifyPatterns` 的 relation）寫進 `results/{sentenceId}.plan`（之後續存不再呼叫 AI、結果不變）
  2. 每句用**一筆前端交易**一次寫完：新句型用**固定 id**（`bx_{jobId}_{sentenceId}_{序號}`，重跑會覆寫同一份、不會多一份）、對既有句型的 `seedExamples`／`related` 用 `arrayUnion`（重跑不會重複）、`results/{sentenceId}.saved = true`、教材該句 `extracted = true`
  3. 分類 API 失敗 → **停止這次存檔並提示**，不可悄悄全部當新句型（Grok）
- **O-4 🟠（Codex、Grok）失敗的句子無法重試／429 被算成失敗**：
  → 結果分 `state: 'ok' | 'failed'`；後端只跳過 `ok`。「重試失敗的句子」會認領 `failed`，以 `updateTime` 前置條件覆寫。**429 與逾時只放回佇列、不算次數**（交給斷路器與退讓）；只有解析失敗、內容錯誤算次數（最多 2 次）。超過 1000 字的句子直接記 `failed`（原因：太長），不自動重試，避免每一棒空轉
- **O-5 🟠（Codex）「最快」要用實測證明**：
  → 同時數改成環境變數 `EXTRACT_BATCH_CONCURRENCY`（預設起始 20、自動退讓、上限 40；委員會多數認為 30～50 容易撞到付費每分鐘上限）。工作文件記錄：總時間、每句時間的中位數與最慢 5%、429 次數、審核失敗數、實際同時數。驗收時在預覽網站用**同一份 40 句教材**實測 10／20／40 三種同時數，選最快且審核失敗不增加的設定
- **O-6 🟠（Gemini 3.8 Flash、DeepSeek）存檔時的去重提示詞太大**：句型庫有上千筆時，每次 `classifyPatterns` 都帶上千筆，可能超過同步函式 26 秒逾時。
  → 每批候選只帶**有共同英文單字的既有句型**（純函式預先篩選，最多 300 筆）；這樣句型庫超過 2000 筆也能去重（D4 改寫）。代價：完全沒有共同單字的同義句型可能比對不到
- **O-7 🟠（Grok）App 打開就續接，可能與還在跑的那一棒重疊**：
  → 只在 `paused`，或 `running` 但心跳超過 3 分鐘**且租約已過期**時才自動續接
- **O-8 🟠（Grok、DeepSeek）其他**：
  - 白名單不符、金鑰錯誤 → 寫 `status: 'error'` 與原因，不安靜結束
  - 每次 `commit` 最多 100 筆寫入（Firestore 單次上限 500）
  - 刪除工作時一併刪除 `results`（父文件刪除不會連帶刪子集合）
  - 結果畫面在 `done` 時就有「放棄」
  - 部分失敗：工作仍算 `done`，失敗句列在最下面可單獨重試
  - 費用可見：開始前顯示「約 N 句，預估付費呼叫約 2N 次」並確認（不設上限）
  - 預覽網站與正式站都要設環境變數
- 不採用：一次送多句的提示詞（審核無法逐句對應、截斷一次壞一組）；refresh token 給伺服器保管（安全風險，交擁有者決定 D2）

## 第 2 輪質詢（2026-12-13）的修正（紀錄；已併入上方設計）
Codex：「沒有重大問題」。Gemini 3.8 Flash、Grok 提出以下 🟠，全部採納：

- **O-9 工作的四種操作要分開寫**（Grok）：
  | 操作 | 允許的狀態 | jobId | attempt | results |
  |---|---|---|---|---|
  | 開新一批 | 沒有工作文件 | **新產生的隨機值**（不用 materialId） | 1 | 無 |
  | 續接 | `paused`、心跳逾時且租約過期的 `running` | 不變 | +1 | 保留 |
  | 重試失敗句 | `done`、`error` | 不變 | +1 | 保留；只認領 `failed` 與沒有結果的句子，以 `updateTime` 前置條件覆寫 |
  | 放棄 | 任何 | — | — | 先改 `abandoning`（開工一律拒絕）→ 每批最多 100 筆刪完 `results` → 刪工作文件；中斷就下次打開繼續刪 |
  - 續接、重試只用 `update` 改 `attempt`、`status`、`requestedAt` 並清租約，**不可整份覆寫**（會清掉 `jobId`）
  - 後端跳過條件一律是「`jobId` 相同且 `state == 'ok'`」；前端結果畫面依 `jobId` 讀取（第 3 節「`attempt` 相符」那句作廢）
- **O-10 存檔交易的細節**（Grok、Gemini）：
  - `.plan` 存「已解析好的寫入計畫」：每個候選的原始 index、relation、目標 id（同批候選互相指涉時，解析成固定 id）
  - 新句型 id ＝ `bx_{jobId}_{sentenceId}_{候選原始 index}`；**用「不存在才建立」**，不覆寫：已存在且 `sourceSentenceId`、`text` 相同 → 視為上次已寫入，跳過；內容不同 → 停止這句並提示
  - 一筆交易內**同一份文件只寫一次**：新句型的相關連結與例句放在建立時一起寫；同一個既有句型的多個更新合併成一次 `arrayUnion(a, b)`
  - 交易先讀 `results/{sentenceId}`：已 `saved` 就不再寫（兩台裝置同時按也安全）；目標既有句型已被刪 → 這句存檔失敗並提示
  - 句子**一句接一句**存（不平行），避免多筆交易同時搶同一份教材文件
- **O-11 「最快」的實測方法**（Grok、Gemini）：
  - 「最快」的定義：整批完成時間最短，且空結果、drop 比例沒有變差、付費呼叫不明顯超過 2N
  - 同一份教材、同一時段、同一預覽網站；每種同時數（10／20／40）至少跑 3 次取中位數，冷啟動另外記
  - 選定後再用 100～200 句的教材跑一次（測每分鐘上限，不只瞬間爆發）
  - 工作文件記錄：總時間、實際同時數變化、每句時間中位數／最慢 5%、429 次數、逾時、重送、最終失敗、各模型呼叫數與 429 次數、每日額度暫停次數、每句產出數、drop／fix、空結果、各模型比例、句子長度分布
  - 若 40 最快且 429 接近 0，報告寫明「40 只是安全上限，不是最佳點」
- **O-12 去重篩選**（Grok、Gemini）：純函式 `selectExistingForClassify`（不新增套件）：
  1. 正規化：小寫、去掉 `[...]` 與標點；停用詞只限 a、an、the、be、is、are、was、were、to、of、in、on、for、and、or、that、this、it
  2. **必收**（不受名額限制）：正規化後相同；或較短一方的內容字是較長一方的子集；沒有內容字的結構句型改比「功能字序列」
  3. 其餘依共享內容字的稀有程度加分，再加中文意思的長詞重疊；同大類補足
  4. 必收的裝不下就拆成第二次呼叫，不可丟出清單當成新句型
  5. 上限同時看字數（既有清單 ≤ 12,000 字）
  6. 分類每批約 10 句的候選（不是 50 個），避免常見字擠掉個別句子的真匹配
  - 篩選只可能漏掉「同義」，不可漏掉「重複」或「變體」（測試涵蓋）

## 退回判斷（全新子代理，2026-12-13）的修正（紀錄；已併入上方設計）
- 結論「需退回」，沒有新的 🔴；指出前文與修正節矛盾的句子（同時數、20 棒、跳過條件、50 個一批、2000 筆、attempt）→ 設計整節改寫成定案版
- **O-13 🟠** 審核結果的檢查（`isAcceptablePatternText`、沒變當保留、截斷）寫在 `ai-text` 分支內，背景函式沒共用 → 抽成 shared 純函式並測試輸出一致
- **O-14 🟠** 失敗句在每一棒自動重送、逾時不算次數 → 重複付費 → 接力時跳過 `failed`；同一句逾時 3 次記失敗
- **O-15 🟠** 刪除順序沒定、殘留結果用「不存在才建立」會卡住寫入 → 一律先刪 results 再刪工作文件；結果寫入讀出 `updateTime` 後覆寫
- 🟡 租約長度與延長 → 每次 commit 延長 3 分鐘；🟡 D7 不標記失敗句 → 已寫明；🟡 結果文件用 REST 分頁列出

## 第 3 輪質詢（2026-12-13，規劃最後一輪）的修正（已併入上方設計）
Codex 1 條 🟠、Grok 4 條 🟠，沒有新的 🔴；全部採納。**已達規劃 3 輪上限，以下修正沒有再送委員會確認，實作後的程式審查會再檢查**：
- **O-16 🟠（Codex）** 前端的 N 與按鈕沒套用測試模式 → 用同一個 `VITE_EXTRACT_BATCH_TEST_ANY_SENTENCE`，前後端一致
- **O-17 🟠（Grok）** 審核失敗被算成解析失敗 → 多萃取一次、甚至把已萃出的句子記成失敗 → 只有萃取步驟計次；審核失敗沿用萃取結果、`reviewed: false`；一致性測試打真正的 `ai-text` handler
- **O-18 🟠（Grok）** 「重試失敗句」與續接沒有區分，按了會空轉 → `runMode: 'resume' | 'retryFailed'`
- **O-19 🟠（Grok）** `firestoreRest` 的 `set`／`update` 只改給的欄位，「覆寫」會留下舊的 `plan`／`saved`，新一批會用到上一批的寫入計畫；沒有舊文件時讀不到 `updateTime` → 不存在用 `create`、存在用新增的 `replace` 整份取代
- **O-20 🟠（Grok）** `abandoning` 沒有人接手，清理中斷後永遠不能開工 → `ExtractStatusBanner` 在 App 打開時繼續清理
- 不同意（DeepSeek）：「純函式應只有一份、`ai-text` 也改用」——舊測試用正規表示式釘住 `ai-text` 寫法，改 `ai-text` 要改舊測試；維持「`ai-text` 不改＋一致性測試」

## 最終一致性檢查（全新子代理，2026-12-13）
- 結論：**可交擁有者核准**（沒有 🔴）；補 1 條 🟠 與幾條 🟡，已寫進設計：
- **O-21 🟠** `retryFailed` 跨棒會把這次重試又失敗的句子再撿回來重做 → 同時排除「這次 `attempt` 才失敗的」；續接保留原 `runMode`
- 🟡 結果文件改用 `batchGet` 讀 `updateTime`；`replace` 兩個寫入助手都支援；環境變數名稱統一為 `VITE_EXTRACT_BATCH_TEST_ANY_SENTENCE`；`cancelled` 的來源與後續操作寫明

## 免費模型變更後的退回判斷（全新子代理，2026-12-13）
- 結論：需修正 3 條 🟠（不涉及擁有者決定），已寫進設計：
- **O-A** 例句階段沒接上狀態流程（`seeding` 不在狀態表、存檔後刪工作文件與寫 `seedQueue` 矛盾、續接分不出階段、沒進度判斷誤判）→ 用 `phase` 區分、狀態沿用、存檔後只刪 results
- **O-B** 現有呼叫函式遇 429 會改用付費、Groq 不回傳標頭 → 新增只用免費金鑰、能分辨每分鐘／每日上限的 `callFreeModel`
- **O-C** 「例句是空的才產生」會漏掉已有 1 句來源例句的新句型 → 少於 5 句就補、保留原有
- 🟡 `resumeAfter` 用時區計算；D8 補「額度用完後其他功能改用付費」；例句過濾抽共用；畫面讀 `seedQueue` 顯示「產生中」；驗收 2 改成各模型額度排程

- 複查：O-A～O-C 已解決；新 🟠 **O-D** 存檔後先刪 results 再寫 `seedQueue` 會在中斷時遺失新句型 id → 改成先寫 `seedQueue` 切換階段、再刪 results；🟡 例句失敗 2 次略過、例句階段 error 的按鈕定義 → 已寫入

## 需要擁有者決定
- **D1 模型**：✅ 擁有者決定**只用免費**（委員會原本建議付費以求最快；擁有者以費用優先）。「最快」改為「免費模型下最快」：三個免費模型平行排程；每日額度用完就暫停，額度重設後打開 App 繼續
- **D2 「沒有上限」的承諾**（O-2）：
  - B（建議，委員會一致）：**句數不設上限**；App 關著時伺服器可連續跑約 1 小時（推估足夠處理數千句，遠超過一份教材），超過才需要打開 App 讓它自動繼續
  - A：前端把 refresh token 交給伺服器，關著 App 也能無限接力。**安全風險**：refresh token 是長期憑證，登出也不會失效；委員會全數不建議
- **D3 白名單**：建議只允許你的帳號與 Email 測試帳號；環境變數沒設定時誰都不能用；正式站與預覽站都要設（會給逐步說明）
- **D4 去重範圍**（O-6）：建議存檔時只比對「有共同英文單字的既有句型」（最多 300 筆），句型庫再大也能去重；完全沒有共同單字的同義句型可能比對不到
- **D5 結果保留**：建議保留到你存檔或放棄；放棄不標記已萃取、刪除結果
- **D6 範圍**：只做「已完成」分頁（熟練度 ≥ 300，與分頁同一個判斷）
- **D7 沒勾選的句子**：建議按「存入」時，這次結果裡的句子全部標記已萃取（與單句萃取按「取消」相同），只把有勾的句型存進句型庫；否則沒勾的句子下次又會付費萃取
- **D8 費用提示**：只用免費，不需要；改成開始前提示「只用免費模型，句子多時可能要分幾天完成；免費額度與其他功能共用，**當天額度用完後，單句萃取、造句檢查等會改用付費**」
- **D11 保留免費額度給其他功能**：✅ 擁有者決定**保留 30%**：集體萃取每天最多用到各免費模型每日額度的 70%（依 `EXTRACT_BATCH_FREE_LIMITS` 的每日上限計算集體萃取自己的用量，記在 `extractUsage/{太平洋日期}`；其他功能先用掉的額度算不到，遇到每日上限 429 時一樣暫停）
- **D10 示範例句**：✅ 擁有者決定集體萃取先不寫例句、存入後背景用免費模型產生（第 7 節）
- **D9 測速用的測試模式**：預覽網站只能用 Email 測試帳號，測試帳號沒有熟練度 ≥ 300 的句子可以測。建議在**預覽網站**加一個環境變數 `VITE_EXTRACT_BATCH_TEST_ANY_SENTENCE=1`：只在預覽網站，集體萃取也包含練習中的句子（正式站不設定，行為不變）

## 驗收條件
1. 很多句一起進行、沒有上限：600 句的假教材（假 AI＋假時鐘）跨多棒全部完成、每句一份結果、沒有重複處理（✅）
2. 處理池：各模型依自己的每分鐘額度派工、三個模型同時跑；某模型每分鐘 429 → 暫停到 retry-after、句子改派其他模型；429 不算次數；同一句逾時 3 次記失敗（✅）
3. 接近 15 分鐘時：停止送新句、等進行中的呼叫、交棒；`resume` 的下一棒跳過「`jobId` 相同且 `ok` 或 `failed`」；`retryFailed` 跨棒時不重做這次 `attempt` 才失敗的句子；暫停後續接保留 `runMode`（✅）
4. 續接：第一輪完成部分 → 換 Token 續接（attempt + 1）→ 全部結果都在；重試失敗句只重做 `failed`、成功句不重做；放棄後開新一批不受殘留結果影響（✅）
5. Token 剩餘時間不足 → 不派工、寫 `paused`；App 打開自動續接（✅ 純函式＋👀）
6. 租約／attempt／leg 不符的舊一棒寫入被拒；殘留的舊結果文件可被新一批覆寫（✅）
7. 白名單外的帳號、教材不存在、句子太長 → 不呼叫 AI 並寫明原因（✅）
8. `ai-text` 不變（✅ 舊測試全部通過）；背景函式的審核檢查與合併輸出與 `ai-text`＋前端一致（✅ 同一組輸入比對）
9. 存檔：中斷在任一步重跑都不重複（固定 id 不存在才建立、`saved` 檢查）；同一份文件一筆交易只寫一次；分類失敗停止存檔；`failed` 句不標已萃取（✅）
10. 去重篩選：重複與變體一定在名單內（必收）；超過名額時拆呼叫；字數上限（✅）
11. `markExtracted` 以 `sentenceId` 在交易內只改指定句子（✅）
12. 日誌與 Firestore 不含 Token、句子內容（✅ 原始碼檢查）
13. 👀 **最快（驗證方式 2，免費模型下）**：預覽網站用 Email 測試帳號＋測試模式（D9），同一份 40 句教材在同一時段跑 3 次取中位數；比較「三模型平行排程」與「只用單一模型」；再用 100～200 句跑一次（會碰到每分鐘額度）；報告附第 4 節統計與各模型實際額度
13a. ✅ 多模型排程：某模型 429 時句子改派其他模型；三個都到每日上限 → `paused`＋`resumeAfter`；之後 App 打開自動續接；**全程沒有呼叫付費金鑰**（原始碼與假 fetch 檢查）
13b. ✅ `withSeeds: false` 的提示詞沒有示範例句段落與欄位，其餘與預設相同；預設（true）與修改前完全相同
13c. ✅ 示範例句背景產生：只處理新建立且例句少於 5 句的句型（含「已有 1 句來源例句」的情境）、保留原有例句；寫回有前置條件；句型被刪略過；例句階段每日額度暫停後續接仍回到例句階段；函式中途掛掉後由續接接手、不被誤判成沒進度
14. 👀 預覽網站：40 句以上按「萃取全部未萃取」→ 鎖螢幕 → 回來看到完成與總時間 → 勾選存入；句型出現在句型庫、句子標成已萃取；稍後句型詳情出現示範例句
15. 👀 Firestore 規則允許 `extractJobs` 與 `results`（實際跑一次；失敗時工作文件會顯示原因）

## 手動試用步驟
（核准後補上）

## 不要做的事
- 不改單句萃取的提示詞與模型順序
- 不改句型庫的資料格式
- 不用服務帳號

## 資料相容與備份
- 新增集合 `extractJobs/{materialId}` 與子集合 `results`；不改寫既有教材與句型（只把存入的句子標記 `extracted: true`，與單句萃取相同）
- Merge 前的備份方式：不改寫既有資料，不需要

## 新增套件
- 無

## 問題盤點（5 個子代理，2026-12-13；共 41 條，逐條對照程式碼，全部成立或部分成立，已寫進設計）
編號：D＝資料與 Firestore、A＝AI 呼叫與速度、F＝前端流程、P＝背景平台與接力、S＝費用安全與回歸
- 🔴 D-1／P-4：多個工作同時用前置條件寫同一份工作文件 → 互相 412 → 單一寫入者
- 🔴 D-2：舊一棒把結果寫回已刪除／已取消的工作 → 結果只能經「確認仍擁有工作」的批次寫入
- 🔴 P-1：平台會在函式失敗後 1、2 分鐘重試（初稿寫錯）→ 租約＋棒次
- 🔴 P-2：交棒時上一棒還有呼叫沒回來 → 重複計數、重複付費 → 先停送、等完再交棒；結果文件 exists=false
- 🔴 P-3：Token 過期連 paused 都寫不進去 → 事先算 Token 到期，來不及就本棒寫 paused
- 🔴 A-1：免費額度撞 429 時每句各自換模型，浪費時間又吃光其他功能額度 → 直接付費＋斷路器
- 🔴 A-2：Gemini 呼叫沒有逾時、付費 429 直接失敗 → 60 秒逾時＋處理池退讓
- 🔴 S-1：任何正式登入帳號都能觸發大量付費呼叫 → 白名單（D3）；句子由後端讀教材，句數受教材本身限制
- 🔴 S-2：接力可能停不下來（重複派工、永遠失敗的句子）→ 租約、每句最多 2 次、整棒沒進度就停（「最多 20 棒」已由 O-2 取消）
- 🔴 F-1／S-4：存檔時每句讀整個句型庫＋呼叫一次 classifyPatterns；句型庫 > 2000 時去重失效且沒有提示 → 讀一次、篩選既有句型、每批約 10 句（見 O-6、O-12）
- 🔴 F-2／D-4：存到一半關 App 會重複存 → 每句同一筆交易標 saved＋extracted
- 🟠 A-3：Groq 預算分流效益幾乎是零 → 跳過 Groq
- 🟠 A-4：模型組合與單句萃取不同 → 同一套提示詞與檢查，結果記錄實際模型；不採用一次送多句
- 🟠 A-5／S-5：抽共用函式會讓 learnerLevel、extractTiming、proverbCategory 舊測試失敗；合併邏輯在前端 → ai-text 不動，合併抽純函式共用
- 🟠 A-6：解析失敗沒有重送 → 換模型重送一次
- 🟠 D-3：接力時下一棒被自己的租約擋住 → 同一次 commit 釋放租約再派工
- 🟠 D-5／F-3：markExtracted 用索引＋整個陣列寫回 → 交易＋sentenceId
- 🟠 D-6／F-6：刪教材留下工作並繼續付費 → 刪教材一併取消；後端每棒確認教材存在
- 🟠 D-7／S-7：Firestore 規則不在 repo，無法確認新集合可寫 → 預覽網站實測（👀），失敗寫回工作文件
- 🟠 F-4：兩台裝置同時按 → 交易開工
- 🟠 F-5：與單句萃取同時進行 → 工作中停用單句按鈕、存檔前重讀
- 🟠 F-7：SaveStatusBanner 的按鈕只適用匯入 → 新元件；App 打開自動續接
- 🟠 P-5：預覽網站接力會派到正式站 → 只派給允許清單內的請求 origin
- 🟠 P-6：202 不代表真的開跑 → 心跳＋3 分鐘卡住判斷＋自動續接
- 🟠 S-3：前端寫入的工作內容沒有驗證 → 後端讀教材、字數上限、程度正規化
- 🟠 S-6：Token 外洩 → 只派允許的 origin、不寫 Firestore、日誌不記
- 🟡 A-7：程度在接續時可能改變 → 只用工作文件的 level
- 🟡 D-8：重複開工蓋掉舊結果 → 有未處理結果時拒絕
- 🟡 D-9：patchFields 不檢查所有權 → 只用於診斷欄位
- 🟡 F-8：數百句結果畫面卡頓 → 分組折疊、全選、一次讀取
- 🟡 F-9：完成提示 6 秒就消失 → 保留到處理完
- 🟡 P-7：日誌可能帶出內容 → 只記流程
- 🟡 S-8：初稿寫錯模型清單（萃取用 Gemini 3.6 Flash → Gemma 4 31B → 付費）→ 已更正

## 決策紀錄
- 2026-12-13 擁有者改口（D3）：目前只有擁有者在用，先不設任何環境變數 → 白名單沒設定時所有正式登入的帳號都能用（設定後才限制）；同意修改驗收測試的白名單斷言；不設測試模式，Merge 後在正式站用自己的帳號試
- 2026-12-13 擁有者核准規劃；D11 保留 30% 免費額度給其他功能（集體萃取最多 70%）；其餘照建議
- 2026-12-13 擁有者：集體萃取只用免費模型；同意「大幅減少 token」——集體萃取不寫示範例句，存入後背景用免費模型產生
- 2026-12-13 擁有者：做法 A（逐句萃取＋審核，合在一起勾選）；伺服器背景（大級）；驗證方式：1. 很多句一起進行，沒有上限 2. 最高速度得出結果

## 進度紀錄
- 2026-12-13 建立規劃草案；問題盤點完成（41 條）並修正設計；PR #67；委員會第一輪完成，修正 O-1～O-8；第 2 輪質詢完成，修正 O-9～O-12；退回判斷：需退回（O-13～O-15）→ 設計改寫成定案版；第 3 輪（最後一輪）修正 O-16～O-20；最終一致性檢查：可交核准（補 O-21）；規劃報告後擁有者改為只用免費、例句延後背景產生 → 規劃更新；變更的退回判斷補 O-A～O-D，複查可交核准；擁有者核准（D11 保留 30%）；下一步：驗收測試 commit → 分階段實作
- 2026-12-13 驗收測試 commit `9cb74ad`（`tests/batchExtractPieces.test.ts`、`tests/batchExtractCore.test.ts`、`tests/batchExtractFront.test.ts`）；`8c88a2a` 只補一個回傳型別標註（tsc 需要，未改斷言）
- 2026-12-13 實作完成：後端 `netlify/shared/{freeModels,freeScheduler,extractReview,extractBatch}.ts`、`netlify/functions/extract-batch.ts`、`firestoreRest` 新增 `replace`（`TxApiFull`，舊 `TxApi` 不變）與 `listDocuments`；前端 `src/utils/{selectExistingForClassify,batchSavePlan,extractJobState}.ts`、`src/services/{extractBatch,batchSave}.ts`、`ExtractStatusBanner`、`BatchExtractResultView`；check.sh 通過（1513 測試）
- 與規劃的小差異：只用免費金鑰的呼叫放在新檔 `freeModels.ts`（不是 `aiKeys.ts`）；結果文件的「整份取代」不先讀（同一筆 commit 已有工作文件前置條件擋舊一棒，效果相同、少讀一次）；萃取回應若被包成 `{ patterns: [...] }` 也接受；免費模式預設同時數 12（`EXTRACT_BATCH_CONCURRENCY` 可調）
- 下一步：審查第 1 輪（Codex、Gemini、3 個程式審查子代理）

- 2026-12-13 審查第 1 輪（`194b2da`）：Codex 4 條、Gemini 3 條、程式審查子代理 3 個共 20 條。修正：用量欄位名稱含連字號無法放進 updateMask、多份工作同時跑會互相覆蓋每日用量（改成整份取代＋重讀最新總量加增量＋同步回排程、跨日處理、規則擋住用量文件時改為不記錄而不是整筆失敗）；續存時已排好計畫但未寫入的新句型沒納入去重；例句完成在寫入前就算完成、並行寫同一份工作文件衝突（改成一次一筆、成功才算）；自動續接會自己觸發自己（requestedAt 也算最後動靜；每份教材每次打開最多自動續接 3 次）；寫入一次失敗毀掉整棒（連續 3 次才停）；retryFailed 續接後重做這一輪已失敗的句子（retryBase）；閒置工作者提早結束；沒有「停止」；錯誤／停止且沒有失敗句時沒有「重試」；單句萃取整份教材都被停用；結果頁頂部被瀏海遮住；存入中可關閉；沒勾任何句型直接全部標已萃取（加確認）；每筆寫入預留空間。新增 `tests/batchExtractReviewRound1.test.ts`
- 不修：Gemini 🔴「replace 不帶 updateMask 無法建立新文件」——Firestore 官方文件：不帶 mask 的 update 會整份覆寫、文件不存在時建立（既有 `create` 也是同樣寫法）；照它改成帶全欄位 mask 反而會留下舊欄位（O-19 要避免的）。屬 🔴 駁回，交擁有者確認。Gemini 🟡 日光節約轉換日誤差——新增測試證明 3 月、11 月轉換日都正確。Groq retry-after 用於續接時間——一律等太平洋午夜，影響只是晚一點續接
- 2026-12-13 審查第 2 輪（`194ea0f`）：Gemini 沒有問題；Codex 2 條、子代理 4 條。修正：最後一批寫入失敗一次會被標成完成而遺失結果（Codex P1、子代理）→ 再試兩次仍失敗就 `error`；續存去重把已刪除句子的計畫當成既有句型（Codex P2）；自動續接上限會卡住正常的 Token／額度暫停（子代理）→ 只對沒動靜的 running 計次、有心跳歸零；認領時讀用量文件被規則擋住 → 不記錄用量照常進行。不修：commit 成功但回應斷線時用量多算（偏保守，只會提早暫停）。新增 `tests/batchExtractReviewRound2.test.ts`
- 2026-12-13 審查第 3 輪（`dbc8101`）：Codex P1「第 2 輪的測試只比對原始碼字串」→ 新增故障注入的行為測試 `tests/batchExtractFaults.test.ts`（最後一批寫入失敗一次／連續 3 次、中途偶發失敗、用量文件被規則擋住、兩份工作同時寫用量、retryBase 跨續接、12 個例句並行寫入），並以暫時拿掉修正的方式確認測試會失敗。Gemini 🔴「認領時用量讀取 403 被吞掉、同一筆 commit 仍送出」→ 誤判：讀取失敗不會加入任何寫入，commit 只有工作文件的認領（新測試涵蓋）；Gemini 🟠「初次載入的舊心跳把計次歸零」→ 誤判：初次載入時計次本來就是 0；Gemini 🟡 writeFailed 與 lost 的判斷順序 → 已先判斷 writeFailed
- 2026-12-13 審查第 4 輪（`07f04b1`）：Codex 沒有問題；Gemini 🔴「句型詳情一開始 pattern 是 null，讀 pattern.id 會讓畫面當掉」→ **成立**（測試沒有渲染這個畫面所以沒抓到），已修並加原始碼檢查；Gemini 🟠 日光節約計算 → 誤判（第 1 輪已加 3 月、11 月轉換日的測試）
- 2026-12-13 審查第 5 輪（`4edbac5`）：Codex、Gemini 都沒有問題；verify／guard 通過。狀態：可以試用（需先設定環境變數）
- 2026-12-13 擁有者改口 D3：白名單沒設定時所有正式登入帳號都能用（修改 `isBatchAllowed` 與驗收測試一條，擁有者同意）

