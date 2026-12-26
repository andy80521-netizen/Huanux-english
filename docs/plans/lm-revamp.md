# 規劃：語言模型改版（活用度＋句型間隔複習＋情境接話）

- **級別**：大（取代語言模型分頁核心機制、新增 Firestore 資料、重要 AI 提示詞；擁有者 2026-12-26 核准需求並同意開規劃）
- **PR**：#71（本 PR 只放規劃；實作分 4 個 PR，見「分批」）
- **狀態**：規劃已核准（2026-12-26）；實作第 ① 批（本 PR）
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
- `src/utils/micSession.ts`
- `src/utils/badges.ts`

## 做法（草案；已整合問題盤點）

### A. 資料模型（只新增、不改寫既有資料）
- 情境庫、對方說快取、接話紀錄**都在各使用者底下**（`artifacts/{appId}/users/{uid}/…`），不跨帳號共用（盤點 S-9）
- `LanguagePattern` 新增選填欄位（舊句型沒有時以預設值讀取）：
  - `appliedCount?: number` — 情境接話／複述用對的累計次數
  - `review?: { level: number; dueAt: number; lastReviewedAt?: number; lastResult?: 'correct' | 'hint' | 'wrong'; appliedTurnIds?: string[] }`
    - `level` 是間隔表索引（0＝2 天…5＝180 天）
    - `dueAt` 是**時間戳**，一律以 `addSydneyCalendarDays` 產生、以 `isSydneyDateReached` 判斷到期（沿用 `maintenance.dueAt` 的慣例；盤點 D-2、F-2）
    - `appliedTurnIds`：最近套用過的輪次 id（最多 30 筆），交易內同一個 turnId 不重複套用（防重試重複 +1、重複退兩格；盤點 F-1）
- **活用度＝已通過檢查的句數＋`appliedCount`**，讀取時計算（新函式 `getUsageCount`）；`usages` 子集合**不計入**（避免與 `appliedCount` 重複；盤點 D-9）
  - 示範例句通過檢查後加入也算 +1（需擁有者確認，見「需要擁有者決定」）
  - `getMasteredCount` **保留到 ④**（維持複習初始化、複述排序還在用；盤點 D-3、S-5）
- **實戰句庫**：
  - 造句仍寫入 `exampleSentences`；**①～③ 期間舊造句頁照舊寫 `p_{g}_{i}` 與 `groupIndex`**，新 id `s_{時間}_{亂數}`、`groupIndex` 選填要等 ④ 新造句頁一起上線（盤點 D-4）
  - ④ 的新句子仍寫 `mastery: 0` 與很遠的 `nextAvailableAt`，萬一在 Netlify 退回上一版，舊今日複習不會把它們全列為待練（盤點 D-10）
  - ④ 起新句子不再背景產生舊題目（降低 1MB 風險）；句型文件接近上限時顯示警示（盤點 D-8）
  - 情境接話存下的句子：子集合 `languagePatterns/{id}/usages/{turnId}_{patternId}`，用 `setDoc`（重複按不會多存；盤點 F-7）
  - 刪除句型時一併刪 `usages` 子集合（`patternDelete.ts`；盤點 D-6）
- **情境庫**：`scenes/{sceneId}`：`{ titleZh, category, settingZh, settingEn, source, materialId?, imageUrl?, imagePath?, imageStatus: 'none' | 'generating' | 'done' | 'failed', imageAttempts, imageRequestedAt?, createdAt, lastUsedAt? }`
- **對方說快取**：`scenes/{sceneId}/openers/{hash}`
- **接話紀錄**：`sceneSessions/{sessionId}`（sessionId＝`Date.now()`＋亂數，不用模組計數器；盤點 F-4）：每輪的對方說、逐字稿、判定、修正、看提示的句型、存到哪個句型（`savedTo`）
  - 逐字稿永久保存、目前沒有刪除方式（🟡，見「需要擁有者決定」）
- **`review` 何時建立**（DeepSeek 釐清）：①造完第一句（交易內已檢查句數 0→1 且沒有 `review`）→ 寫入 `{ level: 0, dueAt: 隔天 }`，**在 ① 就掛到 `updatePatternSentences`**（舊造句頁共用，`LanguageModelPracticeView` 兩處呼叫）：mutate 回傳新句子陣列時，同一筆交易判斷並寫入 `review`（退回判斷 N5）；②舊句型（改版前已有句子、沒有 `review`）→ 讀取時用虛擬到期日，第一次被判定時才寫入
- **第一次到期日**：
  - 常數 `REVAMP_START`（改版 ③ 上線的雪梨日，**在 ③ 的 PR 定值**；① 只提供以參數傳入錨點的純函式）為錨點：舊句型虛擬到期日＝`REVAMP_START + hash(patternId) % 7 + 1` 天，讀取時計算、結果固定（盤點 D-1、F-2）
  - 第一次被判定時才在交易內寫入 `review`
  - 「造完第一句隔天到期」的定義：交易內已檢查句數由 0 變 1 **且** `review` 不存在；已有句子的舊句型新造一句不會蓋掉虛擬日（盤點 D-5）
- **Firestore 規則不在 repo**：新路徑（`scenes`、`openers`、`sceneSessions`、`usages`）要在預覽網站實際寫入驗證（盤點 D-7、S-9）

### B. 間隔複習邏輯（純函式 `src/utils/patternReview.ts`）
- `REVIEW_INTERVALS = [2, 4, 8, 30, 90, 180]`
- `applyReviewResult(review, result, now)`（`now` 在**寫入當下**取得並傳進交易，不用畫面記住的日期；盤點 F-3）：
  - 到期且用對 → `level = min(level+1, 5)`，`dueAt = now + INTERVALS[level]` 天
  - 到期後看提示才用對 → `level` 不變，`dueAt = now + INTERVALS[level]` 天（未到期看提示 → 跟未到期用對一樣，review 不變；第 ① 批審查釐清）
  - 用錯（不論是否到期）→ `level = max(level-2, 0)`，`dueAt = now + INTERVALS[level]` 天（擁有者確認：未到期也退）
  - 說明：第一次到期是「造完第一句的隔天」，用對直接到 4 天；2 天（level 0）只會出現在用錯退回之後
  - 未到期但用對 → **`review` 不變**（只加活用度；DeepSeek：推延 dueAt 會變成「提早練反而延後複習」）
- 例：第一次到期日用對 → 4 天後 → 8 → 30 → 90 → 180；在 30 天那級用錯 → 4 天後（與擁有者核准的例子一致）
- `isOverdue`：以雪梨日差計算（> 7 天）
- **一律在交易內讀最新 `review` 再算**（同一局第 1、3 張圖都用對同一句型不會連升兩級；盤點 F-1）

### C. 情境庫與情境圖
- 固定情境清單常數（約 30 個，涵蓋倉庫、超市、電話客服、看房、醫療掛號、交通、社交…，含 13 大類與 `settingEn`）
- `settingEn` 撰寫規則沿用 `buildSentenceScene`：不提文字、招牌、螢幕、logo、真人姓名；人物中景、淺景深；教材產生的情境後端再過濾 sign／label／screen／menu／poster 等字，有就重產（盤點 P-9）
- 教材情境：從最近 3 份跟讀教材產生 1～2 個情境描述（不重複既有）
- 新 Background Function `generate-scene-image`：驗證 ID Token、寫入路徑限定該使用者（比照 `extract-batch`）；沿用 `generateCloudflareImage`；不使用付費
- 補產：一次最多 5 張、`imageStatus: 'generating'`＋開始時間防兩台裝置重複產；**練習看圖題優先**，情境補產每次數量小（盤點 S-3）
- **失敗分類**（Codex 🟠）：額度用完／限流（429、額度錯誤）→ 記 `retryAfter` 為隔天，不計入失敗次數；網路與服務錯誤（5xx、逾時）→ 退避重試，不計入；只有內容被擋等不可恢復錯誤才計入 `imageAttempts`，滿 3 次標 `failed`。`cloudflareImage.ts` 要能回報錯誤類別
- Cloudflare 每天約可產 170 張（依公開計價估算，需實測），30 張情境庫足夠

### D. 情境接話（核心）
**錄音與播放（共用 hook，從 `PatternPracticeSessionView` 抽出）**
- 抽出 `playSpeech／playSequence`、開始手勢解鎖（SILENT_AUDIO＋`mic.acquire`）、`startRecording` 的三道麥克風保護、`monitorVolume` 成共用 hook；不整個沿用與熟練度綁死的 `PatternPracticeSessionView`（盤點 I-9）
- **收音判斷改用 PR #70 的方案 B**（`onDetail`＋已確認／點擊開始），不沿用 PR #60 的再取樣 500ms（否則安靜房間每輪都停；盤點 I-1 🔴）
- **開口時限 8 秒改成參數**：起點是對方語音的 `onended`（或改顯示文字時）；`silenceDetection` 的開口前等待改為可設定；「沒開口」只記為這一輪的結果，**不算進連續沒聲音停止**（盤點 I-2 🔴）
- 「開始一局」按鈕不分手動、自動都做開始手勢解鎖；第一句等解鎖完成才播（盤點 I-4）
- **情境接話不能使用 `KEEP_MIC_OPEN=false` 的備案**（自動模式每輪會在沒有手勢下重開麥克風）；手動試用專門測聽筒出聲與音量（盤點 I-5）
- 整局申請 Wake Lock、回前景重新申請、結算時釋放（盤點 I-8）；開局預載 5 張圖，圖片載入完成或等 3 秒才開始那一輪（盤點 I-9）
- 結算畫面播修正句語音時用 `onended` 串接，不與錄音並行（盤點 I-7）

**對方說**
- `sceneOpener`：**播目前這張圖時才產生下一張的開場句**（不在開局一次產 5 句，避免撞 Groq 每分鐘上限；盤點 P-8），並預先產生語音
- 中間輪的 `nextPartnerLine`：先顯示文字與「對方在想…」；語音超過約 6 秒沒好 → 直接顯示文字，1 秒後開始錄音（盤點 I-3）
- 防洩漏（盤點 P-6）：對方說依序用到某個到期句型的固定字 → 重產；重產後仍用到 → 把該句型從這次目標拿掉
- 對方說只放那句話本身：沿用 PR #69 的去前綴、去 emoji、字數上限（英文 ≤ 20 字）

**判定 `sceneTurn`**
- **固定字比對**（DeepSeek：三個機制共同依賴，需先定義；純函式 `patternTokens`／`matchPattern`，放 `netlify/shared/`，前後端共用並測試）
  - 句型文字轉小寫、去標點、展開縮寫；**佔位詞清單**整段視為可替換：方括號 `[...]`、`sb`、`sth`、`someone`、`something`、`sb's`、`one's`、`V`、`V-ing`、`+ V`、`…`／`...`，以及**動詞位置**的 `do`／`doing`：緊接在 `to`、`sb`／`sth`／`someone`／`something` 之後，或後面接 `sth`／句尾（涵蓋 make sb do sth、look forward to doing sth；句首的 do you mind 不受影響；例外：固定片語 have to do with、do with 的 do 是固定字）（沿用萃取提示詞的佔位慣例 `prompts.ts`；退回判斷 N1 🔴、第 2 輪 🟠）；其餘字為「固定字」
  - 縮寫 `'s` 同時試 is 與 has（it's been 對得到 it has been）
  - be／have／do 的各種形式（am／is／are／was／were／'m／'s／'re／has／had／did…）視為同一個字；其他動詞允許 -s／-ed／-ing 變化，並內建**不規則動詞表**（break／broke／broken、run／ran、catch／caught…）
  - 「實詞」＝固定字中排除功能字（to、that、the、a、of、in、on、at、for、be／have／do 各形式…）
  - 結果分三種：`full`（固定字依序全部出現）、`partial`（實詞出現一半以上，含缺字或順序調換）、`none`；**實詞少於 3 個的句型沒有 `partial`**（so … that、used to 這類短句型只認 `full`，避免句子裡有 that／to 就被當候選；退回判斷 N2）
    - 已知取捨：短句型漏掉功能字（例 be used to 說成 I used to driving）會判不出結構錯，只是漏判、不會誤判；I use to 這類仍是 `full`、可判 wrong
  - **諺語另一條通過路**（Codex 第 2 輪、退回判斷 N1）：諺語實詞出現 ≥ 60%（涵蓋常見變體如 gets 代 catches、只說前半句）→ 記為 `proverb`，可走 `correct`／`better` 路徑
- **判定候選與出題目標分開**（Codex 🟠）：
  - **出題目標**（給 `sceneOpener` 製造時機）：到期句型依「過期天數多 → 到期日早」排序取前 3 個
  - **判定候選**（給 `sceneTurn`，最多 15 個，以短編號 P1、P2… 送出、後端對回 id）：①逐字稿 `full` 或 `proverb` 比對到的句型 ②逐字稿 `partial` 比對到的句型 ③這張圖的出題目標 ④其他到期句型依同一排序補滿；超過 15 個時依此順序截斷（DeepSeek：優先序寫死）
- 沒有任何正在練習的句型 → 不能開局，顯示「先到句型庫造一句」；有圖的情境不到 5 張 → 不足的用「只有文字的情境卡」（Gemini：冷啟動）
- 改用 `callQualityTextTimed`（截止約 15 秒）＋`validate` 跑完整整理函式（盤點 P-2）
- **只判最後一句**，前面的對話只當上下文；前端送來的歷史限制輪數與字數，對方說只接受後端產生過的；逐字稿包在分隔標記、上限約 600 字（盤點 P-7）
- 回傳每筆 `usedPatterns` 都要附 `evidence`（逐字稿原文片段），後端驗證分兩條路（盤點 P-3 🔴、Codex 🟠）：
  - `correct`／`better`：片段在逐字稿裡，且 `matchPattern` 為 `full`（諺語可為 `proverb`）
  - `wrong`：片段在逐字稿裡，且 `matchPattern` 為 `full`、`proverb` 或 `partial`（允許經驗證的缺字、順序調換，才能判出結構錯；諺語變體用錯意思或時機也能判）
  - 不符合就丟掉這筆
- **每一輪各自送一次 `sceneTurn`、只判該輪使用者說的話**（DeepSeek 釐清：一張圖 2～3 輪就判 2～3 次）
- **接不上**：記進該輪紀錄、結算顯示提醒；不影響 `appliedCount`、`review`；句型判定獨立計算（DeepSeek）
- 判 `wrong` 一定要附 `wrongType`（structure／meaning／timing）（盤點 P-4 🔴）；提示詞逐項列出「不算用錯」的情況，並沿用 checkSentence「不要硬找問題、兩種說法同樣自然不算」
- **辨識誤差**：後端一份易混淆字組（a／the、can／can't、of／have；**不含 'm／'s**，否則 used to 與 be used to 的混淆永遠判不出；退回判斷 N3）；新增「疑似辨識錯誤／沒有內容」判定，不判 wrong（盤點 P-5、I-6）
- **後端整理順序**（退回判斷 N3）：①依 verdict 走對應驗證路，不符就丟掉 → ②`wrong` 缺 `wrongType`，或修正句與 evidence 只差易混淆字 → 降為 `better`，**降級後重新以 `correct` 路驗證（要 `full`／`proverb`），不符就丟掉**，不會變成通過
- **轉文字時不把句型或提示句交給 Whisper 的 prompt**（PR #31 補字地雷；盤點 P-5）
- 回傳記錄實際使用的模型（觀察是否落到付費；盤點 P-8）

**時序**
- 每輪 token＝`sessionId:圖:輪`；送出時就記下，晚到的判定只寫入與更新摘要，不改畫面、不推進（盤點 F-4）
- 所有計時與回呼先核對 token；停止時清掉計時，錄音器先 `onstop=null` 再 `stop()`（盤點 F-5）
- 看提示狀態以 turnId 為鍵、送出錄音時記下，並記錄看了哪個句型（`hintedPatternIds`），只有那個句型算 `hint`（盤點 F-6）
- 開局把到期清單存快照（結算的「到期但沒用到」用快照）；下一張圖的對方說等上一張圖結束時再取到期清單（盤點 F-8）

**寫入**
- 同一輪用到的多個句型用**一個交易**更新（`tx.update` 只碰 `appliedCount`、`review`，不用 props 組整份文件寫回）；交易內找不到的句型（已被刪除）略過（盤點 F-10、D-6、S-9）
- 用對、🟡、看提示都 `appliedCount +1`；`review` 依 `applyReviewResult`；同一 turnId 不重複套用
- 結算畫面：每張圖的對話、用到的句型與判定、修正說法、語氣提醒、到期但沒用到；每句可「存進句庫」（存的期間鎖住按鈕；多句型時選一個）
- **自動模式**：對方說完自動錄音、靜音送出、自動下一輪；停止條件比照自動練習，但「沒開口」不算連續沒聲音

### E. 今日複習與畫面改版（④）
- 今日複習改為：今天到期／過期句型清單（過期 > 7 天標示）＋「開始一局」「自動模式」；移除「句型＋組」待練卡、維持卡
- 句型庫卡片、句型詳情、句型重點卡：以活用度、間隔等級與下次複習日取代「已精熟 N/100」、10 段長條、10×10 地圖；句型詳情顯示實戰句庫（`exampleSentences`＋`usages`）
- 造句頁：取消「第 g 組第 i 句」，改成句庫清單＋造句輸入（檢查、語組、示範例句加入沿用）；新 id 上線
- 勳章、深度階段、今日複習結算的「新勳章」一起改用活用度（同一批切換，避免 ①～③ 畫面互相矛盾；盤點 S-6）
- 勳章「已取得保留」：每個句型新增 `badgeTierEarned?: 'usable' | 'proficient' | 'mastered'`（跨門檻時寫入、只升不降；DeepSeek：寫明位置）；畫面與勳章房以「活用度推算」與「已記錄」取高者 → 刪句子讓活用度下降也不收回勳章（DeepSeek：活用度不保證只增不減）；擁有者會在切換當下看到大量勳章一次出現（盤點 S-4）
- 移除 `GroupSelectionView`、`GroupDetailView`、`MasteryMap`、念出來練習入口與死碼；鎖住被移除行為的測試改寫或刪除（清單見「問題盤點結果」S-7）

### F. 舊功能連動（④，與畫面切換同一批）
- **複述判定契約先與情境接話一致**（Codex 🟠）：`buildReviewRetellPrompt` 與 `reviewRetell` 整理改為同一套 `evidence`、`wrongType`、易混淆字降級、`matchPattern` 驗證規則，之後才讓 `incorrect` 影響排程
- 複述 `saveRetell`：改為交易內讀最新值；`correct` → `appliedCount +1`＋`applyReviewResult(correct)`；驗證後的 `wrong` → `applyReviewResult(wrong)`；不再呼叫 `postponeMaintenance`
- 複述挑提示句型 `pickTargetPatterns` 的排序改看 `getUsageCount`（DeepSeek）
- 重逢 `recordActiveSighting`：拿掉 `postponeMaintenance`，只記 `activeCount`
- 維持複習：`initMaintenance`／`applyMaintenanceResult`／`postponeMaintenance` 不再被呼叫；`maintenance` 欄位保留不刪
- ③～④ 之間舊維持卡仍會到期，與新排程並存（短期、已知）；④ 一起移除

### G. AI 費用與呼叫鏈
- 一局估算：文字 AI 約 20 次（sceneOpener 5＋sceneTurn ≤ 15）、轉文字 ≤ 15、語音 ≤ 20（盤點 S-1）
- Groq 每日 token 扣掉集體萃取可用的 70% 後，約只夠 1～2 局；之後依序 Gemini 免費 → Gemma → 付費（是否允許落到付費，見「需要擁有者決定」）
- 集體萃取執行中：情境接話照常，但萃取的「70% 規則」只算萃取自己的用量（盤點 S-2，見「需要擁有者決定」）
- Cloud TTS（Chirp3-HD）免費額度用完直接計費、對方說每句不同快取用不上（盤點 S-3，見「需要擁有者決定」）

## 分批（每批一個 PR，各自走階段二；已依盤點調整）

> 第 ③ 批待辦（第 ① 批審查留下）：① 上線後、③ 上線前造第一句的句型，`review.dueAt` 早於 `REVAMP_START` → ③ 讀取時取 `max(dueAt, legacyVirtualDueAt)`，避免集中顯示成過期；③／④ 呼叫 `recordPatternResults` 前只送正在練習的句型
| 批次 | 內容 | 上線後使用者看到 |
|---|---|---|
| ① 資料與規則（畫面不變） | A 的新欄位型別與讀取、`getUsageCount`、`patternReview.ts` 純函式、`REVAMP_START` 虛擬到期日、交易寫入函式（`appliedCount`／`review`／turnId 去重）、刪除句型清 `usages` | 沒有變化 |
| ② 情境庫 | C：情境清單、`scenes`、`generate-scene-image`、教材情境、背景補產 | 背景開始累積情境圖 |
| ③ 情境接話 | D：共用錄音 hook、`SceneDialogueView`、`sceneOpener`／`sceneTurn`、寫入、結算、存進句庫、自動模式；從語言模型分頁進入 | 可以玩情境接話；舊今日複習、勳章仍照舊 |
| ④ 今日複習與畫面改版 | E＋F：今日複習改版、造句頁去分組與新 id、句型庫與詳情改版、勳章與階段改看活用度（`badgeTierEarned`）、複述與重逢連動、移除舊練習與 10×10、改寫或刪除舊測試；**`CLAUDE.md`、`AGENTS.md` 的設計決策更新（需擁有者授權）** | 完整新版 |

## 問題盤點結果（2026-12-26，5 個子代理）
共 47 條，去重後 38 條，對照程式碼後全部成立或部分成立，已寫進上方做法。代號：D＝資料相容、P＝提示詞與後端、F＝前端時序、I＝iPhone、S＝費用安全回歸
| 代號 | 嚴重度 | 問題 | 處理 |
|---|---|---|---|
| D-1／F-2 | 🔴 | 虛擬到期日沒有固定起算日，每天重算永遠不到期 | `REVAMP_START` 錨點（A） |
| P-1 | 🔴 | 句型全送進 sceneTurn，30 個以上超過 Groq 上限 | 後端篩選＋短編號（D） |
| P-3 | 🔴 | AI 回報用到句型但逐字稿沒有 → 偷偷拉長排程 | `evidence` 後端驗證（D） |
| P-4 | 🔴 | 「不算用錯」只靠提示詞 | `wrongType` 必填，否則降為 better（D） |
| F-1 | 🔴 | review 用舊值計算、重試重複套用 | 交易內讀最新＋turnId 去重（A、B） |
| I-1 | 🔴 | 沿用 PR #60 再取樣，安靜房間自動模式每輪停 | 改用 PR #70 方案 B（D） |
| I-2 | 🔴 | 8 秒時限被 5 秒開口等待截斷；沒開口兩輪整局停 | 參數化、起點 onended、不算連續停止（D） |
| S-4 | 🔴 | 勳章即時算、沒存，「已取得保留」無法做到；切換時大量出現 | `badgeTiersEarned`，交擁有者（E） |
| D-2 | 🟠 | `dueAt` 單位不清 | 時間戳＋雪梨日判斷（A） |
| D-3／S-5 | 🟠 | ① 改 `getMasteredCount` 會讓維持複習大量啟動 | 新增 `getUsageCount`，舊的保留到 ④（A） |
| D-4 | 🟠 | ① 改 id／groupIndex 會讓舊造句頁與解鎖壞掉 | 新 id 等 ④（A） |
| D-5 | 🟠 | 第一次寫 review 的競態、首句定義 | 交易內判斷（A） |
| D-6 | 🟠 | 刪句型留下 `usages` 孤兒；交易遇刪除整筆失敗 | 刪除時清、交易略過（A、D） |
| D-7 | 🟠 | Firestore 規則不在 repo | 預覽網站實際寫入驗證（A） |
| P-2 | 🟠 | 即時對話等待沒上限、JSON 截斷直接失敗 | `callQualityTextTimed`＋validate（D） |
| P-5／I-6 | 🟠 | 辨識聽錯被判錯、雜音被當回答、Whisper prompt 補字 | 易混淆字組降級、沒內容判定、不給 Whisper 句型（D） |
| P-6 | 🟠 | 對方說直接用了句型＝洩漏答案 | 固定字比對重產（D） |
| P-7 | 🟠 | 多輪重複判同一句型、注入 | 只判最後一句、限制歷史（D） |
| P-8／S-1 | 🟠 | Groq 每日額度約只夠 1～2 局，之後落到付費 | 逐張產生、篩選句型、記錄模型；付費與否交擁有者（D、G） |
| F-3 | 🟠 | 跨日 today 沒更新 | 寫入當下取 now（B） |
| F-4 | 🟠 | 晚到判定寫錯局／輪 | token＋sessionId 不用計數器（D） |
| F-5 | 🟠 | 停止後回呼還在跑 | 核對 token、先拿掉 onstop（D） |
| F-6 | 🟠 | 看提示狀態沒跟著輪次 | 以 turnId 為鍵、記句型（D） |
| F-7 | 🟠 | 存進句庫重複按多存 | doc id＝turnId＋patternId、setDoc（A） |
| I-3 | 🟠 | 下一句語音等待沒上限 | 先顯示文字、6 秒改文字（D） |
| I-4 | 🟠 | 第一句無法自動播放 | 開始一局一律解鎖（D） |
| I-5 | 🟠 | 聽筒出聲備案與自動模式不相容 | 寫明不可用、手動試用專測（D） |
| S-2 | 🟠 | 萃取 70% 規則不算前景用量 | 交擁有者（G） |
| S-6 | 🟠 | ① 改勳章會讓畫面互相矛盾 | 勳章與畫面同在 ④ 切換（E） |
| S-7 | 🟠 | 測試：④ 要改或刪 `badges`、`uiCopyBadgesProfile`、`sessionHighlights`、`uiCopyMotion`、`patternMastery`、`groupMastery`、`autoReview*`（5）、`scoringNormalize` 維持段、`patterns` 解鎖段、`uiCopyLanguageReview`、`uiCopyLanguageLibrary` 部分段落 | 改文案測試需擁有者同意（PR #62 先例），列入 ④ |
| S-8 | 🟠 | `CLAUDE.md`、`AGENTS.md` 寫著 10×10／1000，委員會會判違反設計 | 交擁有者授權更新（④ 前） |
| S-9 | 🟠 | 新路徑權限、情境庫須每人一份、背景函式驗證 | 寫明（A、C） |
| D-8 | 🟡 | 取消句數上限後接近 1MB | ④ 停止背景產生舊題目＋警示（A） |
| D-9 | 🟡 | 勳章定義與 usages 重複計算 | usages 不計入（A） |
| D-10 | 🟡 | ④ 後退回上一版的相容 | 新句子仍寫 mastery 0＋遠的 nextAvailableAt（A） |
| F-8 | 🟡 | 結算清單用即時快照 | 開局快照（D） |
| F-9 | 🟡 | ③ 期間新舊排程並存 | 只 update 新欄位；舊維持卡 ④ 移除（F） |
| I-7／I-8／I-9／P-9／S-3 | 🟡 | 回音、Wake Lock、圖片預載、產圖額度與文字、TTS 計費 | 寫進 C、D、G |

## 委員會第一輪（2026-12-26）
- 有回覆：Gemini 3.8 Flash、DeepSeek v4.1 Flash、Codex（4 條 🟠）
- 失敗：Nemotron（400）、Poolside（404，已下架）、Grok（402，OpenRouter 額度不足）
| 來源 | 意見 | 處理 |
|---|---|---|
| Codex 🟠 | 結構用錯（缺固定字、順序調換）被 evidence 驗證丟掉 | 兩條驗證路（correct 要 full；wrong 允許 partial） |
| Codex 🟠 | 到期句型 > 15 個時，自由使用的非到期句型判不到 | 判定候選與出題目標分開、優先序寫死 |
| Codex 🟠 | 複述沿用舊判定就影響排程 | ④ 先統一複述判定契約 |
| Codex 🟠 | 額度用完被算成永久失敗 | 失敗分類 |
| DeepSeek | review 建立時機矛盾、優先序未定、固定字演算法未定義、每輪是否都判、接不上去哪、未到期用對推延 dueAt、勳章記錄位置、活用度會下降、複述挑句型排序、PR #70 前置 | 全部寫進做法（PR #70 已 Merge） |
| Gemini | 冷啟動（沒有句型、情境庫空）、轉文字＋判定總等待、自動模式等待中 AudioContext 暫停 | 冷啟動寫進 D；等待已有截止時間與文字備案；AudioContext 暫停列 👀 實機測 |
- 駁回：Gemini 建議第一批就新增 Scene 等型別——併入 ② 即可，不影響

## 需要擁有者決定（擁有者 2026-12-26「全部照建議」）
1. **AI 費用**：Groq 免費額度一天約只夠 1～2 局，之後會依序用 Gemini 免費、Gemma，最後落到**付費**。要允許落到付費嗎？或免費用完就提示「今天的免費額度用完」？建議：**免費用完就提示、不用付費**
2. **語音費用**：對方說每句都不同，Cloud TTS 免費額度用完會直接計費。建議：**可以接受**（字數少），或先做每日上限
3. **集體萃取同時進行**：萃取的 70% 規則只算它自己的用量。建議：萃取執行中照常，但前景呼叫遇到 429 就提示稍後再試，不另外改萃取
4. **勳章**：改看活用度時，已檢查句數多的句型會一次冒出很多勳章；要記錄「已取得」才能保留。建議：新增記錄、接受切換當下一次出現
5. **示範例句加入**算不算活用度 +1？建議：算（它也經過檢查、成為你的句子）
6. **逐字稿保存**：接話紀錄永久保存你的逐字稿，目前沒有刪除方式。建議：先保存（日後做刪除功能）
7. **CLAUDE.md、AGENTS.md** 的設計決策（每組 10 句、10 組、1000 解鎖）要在 ④ 前更新，這兩個檔案受保護，需要你在對話中明確授權
8. 使用者用到「對方剛說過的句型」要不要照算？建議：照算（你聽懂並用對也是學到）
9. **未到期時用錯也要退兩格嗎？** 需求寫「到期後用對拉長、用錯退兩格」。建議：**不論是否到期，用錯都退兩格**（錯誤本身代表還不熟）
10. **④ 要改寫或刪除的文案與舊行為測試**（`badges`、`uiCopyBadgesProfile`、`uiCopyLanguageLibrary`、`uiCopyLanguageReview`、`uiCopyMotion`、`sessionHighlights`、`patternMastery`、`groupMastery`、`autoReview*` 等，清單見盤點 S-7）：專案規則是不可為了通過而弱化測試，這些測試鎖住的是要被移除的行為，需要你同意在 ④ 改寫或刪除（PR #62 有先例）
11. **Firestore 規則**：規則不在 repo，如果預覽網站寫入新路徑被拒絕，需要你到 Firebase 主控台加規則（會附上要加的規則內容）

## 驗收條件（✅ 自動測試／👀 手動試用；各批 PR 再細化）
**① 資料與規則**
1. `getUsageCount`＝已檢查句數＋`appliedCount`；舊句型沒有新欄位時值正確（✅）
2. `applyReviewResult`：到期用對升一級、看提示不升級、用錯退兩格、未到期用對 review 不變；擁有者核准的例子（隔天 → 4 → 8 → 30 → 90 → 180；30 用錯 → 4）（✅）
3. 虛擬到期日：以傳入錨點計算、分散在 7 天內、同一句型結果固定、隔天再讀不變（✅）
4. 交易寫入：同一 turnId 重複套用無效；只更新 `appliedCount`、`review`，其他句子與舊欄位內容完全不變；找不到的句型略過（✅）
5. `updatePatternSentences`：已檢查句數 0→1 且沒有 `review` → 同一交易寫入隔天到期；已有句子的舊句型不寫（✅）
6. 刪除句型一併刪 `usages`（✅）
**② 情境庫**
7. 固定情境清單 ≥ 30、各有 13 大類與 `settingEn`，`settingEn` 不含文字／招牌／螢幕類字（✅）
8. 產圖失敗分類：額度用完隔天恢復補產、不計入永久失敗；內容錯誤 3 次才標 failed；產生中不重複請求（✅）
9. 👀 圖片不含文字、主題相符；看圖題產圖不受影響
**③ 情境接話**
10. `matchPattern`：方括號與 sb／sth／V 佔位、動詞位置的 do／doing（make sb do sth、look forward to doing sth；do you mind 的 do 是固定字）、's 試 is 與 has、be／have／do 變化、不規則動詞（broke the ice）、-s／-ed／-ing、缺字與調換為 partial、實詞 < 3 只認 full、諺語變體與前半句為 proverb（✅）
11. 判定候選：full／proverb → partial → 出題目標 → 其他到期，最多 15 個；16 個以上到期句型時使用非到期句型（含非到期諺語用變體）仍判得到（✅）
12. `sceneTurn` 整理：表外 patternId、表外 verdict、evidence 不在逐字稿或比對不符 → 丟掉；漏固定字或調換的結構錯能判 wrong；諺語變體用錯意思或時機能判 wrong；wrong 缺 wrongType 或只差易混淆字 → 降為 better 後須 full／proverb 才保留；'m／'s 不降級（✅）
13. 對方說防洩漏：用到到期句型固定字 → 重產，仍用到 → 移出目標（✅）
14. 時序：晚到的判定不改畫面、不推進；停止後計時與回呼不再作用；看提示只算看過的那個句型；存進句庫重複按只存一筆（✅）
15. 錄音：收音逾時走 PR #70 方案 B；8 秒自對方語音結束起算；沒開口不算連續停止（✅）
16. 冷啟動：沒有正在練習的句型不能開局；情境圖不足時用文字情境卡（✅）
17. 👀 iPhone：一局 5 張圖完整玩完、自動模式、看提示、存進句庫；聽筒出聲與音量；等待 AI 時 AudioContext 不被暫停
18. 👀 預覽網站實際寫入 `scenes`、`openers`、`sceneSessions`、`usages`，以及 Storage 的 `sceneImages/`（第 ② 批審查補充）
**④ 畫面與連動**
19. 今日複習只依句型 `review` 排程，不再讀舊 `mastery`／`maintenance`（✅）
20. 勳章與階段看活用度、`badgeTierEarned` 只升不降、刪句子不收回（✅）
21. 複述改用與情境接話相同的判定契約後才影響排程；重逢只記錄（✅）
22. 新造句子用新 id、仍寫 `mastery: 0` 與遠的 `nextAvailableAt`（✅）
23. 👀 完整新版流程：造句 → 情境接話 → 今日到期 → 勳章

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
- 2026-12-26：擁有者核准規劃，「需要擁有者決定」11 項全部照建議：
  1. 免費額度用完就提示「今天額度用完」，**不使用付費**文字模型
  2. 語音（Cloud TTS）免費額度用完後計費可以接受
  3. 集體萃取執行中，情境接話遇到 429 提示稍後再試，不改萃取
  4. 勳章改看活用度、記錄 `badgeTierEarned`，接受切換當下大量出現
  5. 從示範例句加入（通過檢查）算活用度 +1
  6. 接話紀錄的逐字稿先保存，日後再做刪除功能
  7. 授權更新 `CLAUDE.md`、`AGENTS.md` 的設計決策（已於本 PR 更新）
  8. 用到對方剛說過的句型照算
  9. 未到期時用錯也退兩格
  10. 同意第 ④ 批改寫或刪除鎖住舊行為的測試（盤點 S-7 清單）
  11. Firestore 規則若擋下新路徑，擁有者到 Firebase 主控台加規則（Claude 附規則內容）
- 2026-12-26：擁有者核准需求（見上方「已確認的需求」）並同意開規劃；PR #69 暫停併入

## 進度紀錄
- 2026-12-26：第 ④b 批（PR #76）審查：第 1 輪 Codex 🟠 今日複習無法捲動、🟠 造句可重複送出；子代理 🔴 勳章房仍讀已改名的 `row.mastered`（缺 `@types/react`，型別檢查沒擋下）、🟠 誤刪跟讀／複述仍有效的準備文案斷言、🟡 句庫不顯示語組 → 全部修正（`d671be5`）；第 2 輪 Codex、Gemini 都沒有意見；「畫面與回歸」子代理被外部安全系統中斷未完成。已合入最新 main，等擁有者在預覽網站試用並 Merge
- 2026-12-26：第 ④a 批 PR #75 已由擁有者 Merge。④b 分支 `ai/lm-revamp-ui`：驗收測試 commit `d145ada`；實作：今日複習改為到期句型清單（`todayDue.ts`，過期 > 7 天標示）＋「開始情境接話」；勳章與階段改看活用度、`badgeTierEarned` 在判定交易與造句交易跨門檻時寫入（只升不降）；造句頁取消分組、新 id（`sentenceIds.ts`，`mastery: 0`＋遠的 `nextAvailableAt`）、句庫清單（造句＋`usages`）、不再背景產生舊題目、句子 ≥ 300 時警示；句型詳情、句型庫卡片、速覽卡改為活用度進度條（`UsageBar`）與下次複習日；情境接話結算列出這局新勳章；移除 `GroupSelectionView`、`GroupDetailView`、`PatternPracticeSessionView`、`autoReview`、`groupUnlock`、`groupMastery`、`MasterySegments`、`maintenance`（服務與邏輯）、`sessionHighlights`、`practicePrompts`、`autoReviewGuards`；依擁有者同意（決定 10）刪除或改寫鎖住舊行為的測試；`CLAUDE.md`、`AGENTS.md` 設計決策更新
- 2026-12-26：第 ④a 批審查第 2 輪：Codex、Gemini 都沒有意見；已合入最新 main，等擁有者 Merge PR #75；之後 ④b（畫面、勳章、階段切換，需擁有者在預覽網站試用）
- 2026-12-26：第 ④a 批（PR #75）審查第 1 輪：Codex 🟠 複述沒有「疑似辨識錯誤不判用錯」、🟠 排程寫入失敗沒提示 → 修正（提示詞要回 recognitionSuspect／noContent、複述畫面可用相同 turnId 重試）；子代理 🟠 evidence 指示與教材「原文」撞名、判定被改掉時說明矛盾 → 修正；🟡 複述用對但句型還沒造過句時不加活用度（符合需求 5「正在練習＝至少造過一句」）、④a～④b 之間舊維持卡不再被延後（短期、已知）；Gemini 無意見
- 2026-12-26：第 ③b 批 PR #74 已由擁有者 Merge（擁有者選擇先做 ④、iPhone 試用並行）。第 ④ 批拆成 ④a（F：舊功能連動，畫面幾乎不變）與 ④b（E：畫面、勳章、階段一起切換；依盤點 S-6 勳章不可早於畫面）。④a 分支 `ai/lm-revamp-switch`：驗收測試 commit `22fb0cf`；實作：複述判定契約改用 `normalizeSceneTurn`（evidence、wrongType、易混淆降級、`matchPattern`），回饋帶 `contract: 2`；`saveRetell` 用 `recordPatternResults`（turnId `retell:{紀錄 id}`，舊契約的用錯不影響排程），不再呼叫 `postponeMaintenance`；重逢只記錄；`pickTargetPatterns` 看 `getUsageCount`
- 2026-12-26：第 ③b 批審查第 3 輪：Codex、Gemini 都沒有意見；已合入最新 main。等擁有者在 iPhone 預覽網站試用（驗收 17、18）後 Merge PR #74；之後第 ④ 批
- 2026-12-26：第 ③b 批審查第 2 輪：Codex 🔴 回饋／判定中暫停後重答同一輪（turnId 重用）、🟠 上一局開場句晚到失敗改動新局、🟠 載入下一張時暫停後播上一張句子 → 修正：暫停依階段記住「繼續」要做什麼（重播這一輪／重新載入這張圖／走判定後的下一步），判定中暫停等判定完成；Gemini 無意見
- 2026-12-26：第 ③b 批（PR #74）審查第 1 輪：Codex 🔴 晚到判定寫到新的一局、🟠 6 秒計時切斷播放、再聽一次會錄到喇叭、判定寫入失敗沒提示；Gemini 🔴 手動模式開口時限沒從按下起算、🔴 6 秒計時；子代理（3 個）同樣抓到前兩條，另有：播放失敗清光計時而卡住、對方說失敗後繼續播舊句子、停止後仍送判定、進分頁就開麥克風、開始鈕沒鎖、背景改暫停＋pagehide、存句庫只能選一個、用錯沒修正句不存、到期沒用到不含用錯、下一張開場句改在這張最後一輪才產生、無障礙 → 全部修正並補 `tests/lmRevampDialogueReview1.test.ts`；未修：錄音收音確認期間的聲音不算進發聲（影響小）
- 2026-12-26：第 ③a 批 PR #73 已由擁有者 Merge。③b（情境接話畫面）分支 `ai/lm-revamp-dialogue-ui`：驗收測試 commit `4c184d9`；實作：`src/utils/sceneGame.ts`（一局的流程與時序，不碰 DOM，可測）、`src/utils/sceneRecorder.ts`（三道麥克風保護＋方案 B）、`src/services/sceneDialogue.ts`（呼叫、`sceneSessions`、`usages`、`lastUsedAt`）、`SceneDialogueView.tsx`、語言模型分頁新增「情境接話」；`REVAMP_START`＝2026-12-27；①～③ 之間造的句型排程早於上線時取虛擬到期日；`silenceDetection` 開口前等待可設定
- 2026-12-26：第 ③a 批審查第 3 輪：Codex、Gemini 都沒有意見；已合入最新 main，等擁有者 Merge PR #73；之後做 ③b（情境接話畫面，`REVAMP_START` 在 ③b 定值）
- 2026-12-26：第 ③a 批審查第 2 輪：Codex、Gemini 🟠 殘字過濾誤刪不規則原形（went→go）、句型端與副詞插入時 `'s` 沒有 has 解讀 → 修正（只過濾猜測詞幹、句型端保留兩義、逐字稿端跳過副詞看完成式）
- 2026-12-26：第 ③a 批（PR #73）審查第 1 輪：Codex 2 條 🟠（重產失敗回洩漏句、validate 沒驗完整契約）、Gemini 無；子代理 🔴 佔位詞多收了 time／place／person／number 等真字 → 只留規劃清單；🟠 詞形還原過寬（used→us、evening→even）、`'s` 一律當 has、易混淆字降級拿片段比整句、Groq 慢時 Gemini 沒機會 → 全部修正；🟡 相鄰固定字之間最多插入 2 個副詞、code 大小寫、空逐字稿不呼叫 AI、錯誤訊息區分額度與格式、歷史換行壓平、沒被指定問句不改類型 → 修正。給 ③b 的介面注意：逐字稿前端先截到 600 字、`removedTargets` 是 P 編號、`nextPartnerEn` 可能沒有（要備案）、寫入用前端自己的 id 對照、對方說簽章（`SCENE_LINE_SECRET`，未設定時用 `GEMINI_API_KEY`）只是門檻不是安全邊界
- 2026-12-26：第 ② 批 PR #72 已由擁有者 Merge。第 ③ 批拆成兩個 PR（③a 判定引擎、畫面不變；③b 情境接話畫面），分支 `ai/lm-revamp-dialogue`。③a 驗收測試 commit `268db77`；實作：`netlify/shared/patternMatch.ts`（前端由 `src/utils/patternMatch.ts` 轉出）、`sceneDialogue.ts`（類型表、去前綴、防洩漏、易混淆字、判定整理、提示詞、對方說簽章）、`src/utils/sceneCandidates.ts`、`aiKeys.callFreeQualityTextTimed`（只用免費，擁有者決定 1）、ai-text 新工作 `sceneOpener`、`sceneTurn`；諺語沒有 partial（寬鬆路是 proverb）
- 2026-12-26：第 ② 批審查第 4 輪：Codex、Gemini 都沒有意見；已合入最新 main。等擁有者在預覽網站試用後 Merge PR #72；之後第 ③ 批另開 PR
- 2026-12-26：第 ② 批審查第 3 輪：Codex 🟠 寫回結果不確定時會誤刪已引用的圖 → 刪檔前重新讀取確認，讀不到就保留；Gemini 無問題
- 2026-12-26：第 ② 批審查第 2 輪：Codex 🟠 上傳暫時失敗也計次會永久停產 → 依 HTTP 狀態區分（連線、429、5xx 不計次）；Gemini 🟡 首次補固定情境失敗後不再重試 → 成功才標記
- 2026-12-26：第 ② 批審查第 1 輪：Codex 🔴 `materialScenes` 沒加進 ai-text 白名單（Gemini、子代理也抓到）→ 已修正並補 handler 測試；Codex 🟠 背景只跑一次 → 改成每 15 分鐘補一小批、登出／換帳號停止；子代理 🟠 上傳／寫回失敗不記錄會無限重產 → 計入失敗次數；🟡 401／403／404 改為設定錯誤（6 小時後再試、不計次）、`exceeded` 收窄、settingEn 空白標 failed、教材情境改交易內只在不存在時建立、本機紀錄依帳號分開且寫入成功後才記
- 2026-12-26：第 ① 批 PR #71 已由擁有者 Merge。第 ② 批（情境庫）開新分支 `ai/lm-revamp-scenes`：驗收測試 commit `17a54c5`（修改前失敗）；實作：`sceneCatalog.ts`（34 個固定情境、13 大類）、`sceneLibrary.ts`（補固定情境、教材情境、背景補產，登入 90 秒後執行）、`generate-scene-image` 背景函式（租約 `imageLease` 防兩台裝置重複產、產圖描述由後端讀資料庫）、`cloudflareImage.ts` 錯誤分類、`ai-text` 新工作 `materialScenes`；check.sh 通過
- 2026-12-26：第 ① 批審查第 2 輪：Codex、Gemini 都沒有意見；已合入最新 main。等擁有者在預覽網站試用後 Merge；之後第 ② 批另開 PR
- 2026-12-26：第 ① 批審查第 1 輪：Codex 1 條（呼叫端原地修改陣列，首句 review 永遠寫不進去）→ 已修正並補實際執行交易的測試 `tests/lmRevampBatch1Tx.test.ts`；Gemini 無問題；子代理 3 個：🟠 2 條（Firestore 規則不在 repo：usages 讀取被拒會擋住刪除 → 改成失敗只警告；造第一句多寫 review 欄位若被規則擋 → 列入手動試用必測）、🟡 7 條（同輪重複句型合併、NaN、dueAt／level 異常、沒在練習的句型不建排程 → 已修正；看提示寫法 → 已釐清；①～③ 之間造的句型在 ③ 上線時集中過期、③ 呼叫端只送正在練習的句型 → 留給第 ③ 批處理）
- 2026-12-26：第 ① 批驗收測試 commit `d22e680`（修改前失敗：找不到 patternReview）；實作完成，check.sh 通過（84 個檔案、1598 個測試）。下一步：正式審查（已完成，見上方）
- 2026-12-26：建立規劃文件（架構盤點由 Explore 子代理完成）
- 2026-12-26：擁有者核准規劃（11 項全部照建議）；更新 CLAUDE.md、AGENTS.md 設計決策（擁有者授權）；本 PR 接著實作第 ① 批
- 2026-12-26：退回判斷第 3 輪（最後一輪）：沒有尚未處理的 🔴／🟠；2 條 🟡（驗收 12 與降級規則一致、have to do with 例外）已修正。規劃報告交擁有者
- 2026-12-26：Codex 第 3 輪 2 條 🟠（proverb 未納入候選與 wrong 驗證路）已修正
- 2026-12-26：退回判斷第 2 輪：N1～N6、S-7 已處理；新增 1 條 🟠（非句尾的 do／doing 佔位）＋2 條 🟡（短句型漏判取捨、's 兩義），已修正
- 2026-12-26：退回判斷第 1 輪：N1 🔴（佔位詞、不規則動詞、諺語）、N2～N6 🟠、S-7 決定清單 → 全部修正；補回驗收條件段落（前一次改寫時誤刪）；Codex 第 2 輪 1 條 🟠（諺語變體）併入 N1 處理
- 2026-12-26：開草稿 PR #71；委員會第一輪（Gemini、DeepSeek）＋Codex 4 條 🟠，全部整合
- 2026-12-26：問題盤點 5 個子代理（38 條），全部寫進做法；分批改為「① 畫面不變 → ② 情境庫 → ③ 情境接話 → ④ 畫面、勳章、連動一起切換」
