# 規劃：英文程度設定（萃取、示範例句、造句檢查依程度調整）

- **級別**：中（擁有者 2026-12-06 決定；改萃取提示詞，不改資料結構）
- **PR**：#（待開）
- **狀態**：規劃中

## 目標
在「個人」頁新增「我的英文程度」設定（不限／B1／B2／C1，預設 B1）。萃取（單句、整段）、萃取審核、重新產生示範例句、造句檢查都依照這個設定，不再固定為 B2。

## 背景與使用情境
- 目前提示詞把使用者固定為「中高級（約 CEFR B2）」，萃取與審核會排除「B2 學習者已經會的基礎用法」（`netlify/shared/prompts.ts` 的 `LEARNER_PROFILE`、`EXTRACTION_RULES`、審核第 0 項）
- 擁有者 2026-12-06：「B1 也要萃取出來，總之不要有任何限制」→ 澄清後只拿掉程度限制（其他規則保留），並改成可以自己選程度

## 擁有者決定（2026-12-06）
1. 選項：**不限／B1／B2／C1**；「不限」＝萃取不排除基礎用法，其餘代表使用者目前程度
2. 預設 **B1**
3. 設定**存在這台裝置**（localStorage，跟語音、主題設定一樣）；不改 Firestore
4. 造句檢查也依程度：只影響 AI 建議的改法用字，**不影響通過與否**
5. 保留的規則：不萃取一看就懂的普通組合、單字／專有名詞／數字；單句最多 3 個、整段最多 12 個；要寫得出學習重點；四種分類與寫法規則
6. 已存在的句型、例句不重算

## 相關檔案
- `netlify/shared/prompts.ts`（`LEARNER_PROFILE`、`EXTRACTION_RULES`、萃取／審核／示範例句／造句檢查提示詞）
- `netlify/functions/ai-text.ts`（各任務接收程度並傳給提示詞）
- `src/services/gemini.ts`（`callAiText`：統一帶上程度）
- `src/components/PersonalMode.tsx`（設定畫面；自己管理狀態，**不改 App.tsx**）
- `src/components/MaterialDetailView.tsx`、`src/components/MaterialImportMode.tsx`（萃取訊息顯示這次用的程度）
- `src/utils/theme.ts`（`getBrowserStorage()`：localStorage 存取的安全寫法）
- `tests/proverbCategory.test.ts`（第 102～130 行：`buildCheckSentencePrompt(payload.patternText, payload.userSentence, category)` 寫法固定、collocation 與不帶類別提示詞相同）、`tests/collocationPick.test.ts`、`tests/extractDedupCategory.test.ts`（審核「第 3 項」題號）、`tests/syncStatus.test.ts`（`<PersonalMode[^>]*syncStatus=`）、`tests/transcribeOrder.test.ts`（node 環境走 callAiText）、`tests/extractTiming.test.ts`（`formatExtractTiming` 精確輸出、`meta: { model: ` 寫法）

## 做法
1. **程度值**：固定為 `'any' | 'B1' | 'B2' | 'C1'`（「不限」＝`any`），前後端各一份清單、測試確認一致
   - 前端 `src/utils/learnerLevel.ts`：預設 B1；`getLearnerLevel()`／`setLearnerLevel()`；localStorage 鍵 `huanux_learner_level`，一律經 `getBrowserStorage()`＋try/catch；**模組內保存目前值**：寫入失敗時這次執行期間仍用使用者選的值（畫面與送出一致）；讀不到、不認得 → B1。node 測試環境沒有 localStorage 也不會出錯
   - 後端 `netlify/shared/learnerLevel.ts`：`normalizeLearnerLevel` 只做精確比對，非字串、大小寫不同、不在清單 → B1（不回 400，舊前端照常）；提示詞只放對照表裡的說明文字，**不放使用者送來的原始值**（防注入）
2. **傳遞方式**：`callAiText(task, payload, opts?)` 在請求本體（與 `task`、`payload` 同層）帶 `learnerLevel`（`opts.learnerLevel` 優先，否則讀設定）；所有任務都帶，後端只在相關任務使用；不改各呼叫處的 `payload` 寫法（舊測試固定）。`extractPatternsFromSentence` 開頭讀一次程度，萃取與審核帶同一個值。後端在 `ai-text` 開頭解析一次（新程式不要插在 analyzeSentence 分支開頭 1500 字內）
3. **提示詞**（對照表見下）：
   - `LEARNER_PROFILE` 改成依程度產生的 `learnerProfile(level)`
   - 萃取（單句、整段）、審核：「已經會的基礎用法不要萃取」與審核第 0 項的說明和例子**依程度**；「不限」第 0 項改寫成「（不限程度）不要因為用法基礎就刪除」，**題號固定不重排**（諺語段落指向第 1、2、5、6、3 項）
   - 「■ 什麼值得萃取」整段（含 make a mistake、run out of、on the verge of 等例子）**四個程度都不改**：這些例子是說明「類型」；程度只影響「已經會、不要萃取」那一行與審核第 0 項（O-3：對照表 C1 的「已經會」例子改成不與這段重疊的用法）。另加排序規則一行「學習價值相近時，較進階的排前面」（避免基礎用法在數量上限內排擠進階用法）
   - 審核第 5 項（字面相加）例子維持「字面相加」，與「基礎」分清楚
   - 示範例句：「句型本身照用；句子其他部分的用字以 X 程度為主」
   - 造句檢查：**附加段** `buildLevelCheckAddon(level)` 接在提示詞後面（比照語組），`buildCheckSentencePrompt` 與 ai-text 那一行呼叫都不改。附加段只說「已經需要修改時，替換用字以 X 程度為主；不可因程度提出修改；目標句型、語組、諺語一律保留；不影響 natural／grammar／spelling」
   - **逐函式允許的差異**（B2 呼叫時）：`buildExtractFromSentencePrompt`、`buildExtractFromTextPrompt`＝舊字串＋排序規則一行；`buildReviewExtractionPrompt`、`buildRegenerateSeedsPrompt`、`buildCheckSentencePrompt`＝**逐字相同、零差異**；快照比對整份字串
   - 提示詞函式的程度參數一律**選填，沒帶＝B2**（舊測試與舊呼叫輸出不變）；實際送出時一律由 ai-text 傳入正規化後的值（缺值＝B1）
   - 示範例句用字行（`buildRegenerateSeedsPrompt` 第 112 行附近）四個分支：B2 維持現行；B1「用字以 B1 程度為主，避免艱深或正式的詞」；C1「用字以 C1 程度為主，可用較正式、細膩的說法」；不限「自然道地、母語者真的會這樣說；日常常用，不刻意艱深」。「不限」時 `使用者程度：…` 那一行整行省略（不留空標題）
   - C1 的「已經會、不要萃取」那一行加一句：「上方『值得萃取』的例子只說明類型；日常常見的片語動詞與搭配（例如 run out of）對 C1 已熟，不要萃取」（O-3 補充，DeepSeek）
   - **B2 快照的範圍**（O-1）：各「基礎提示詞函式」以 B2 呼叫時（`buildExtractFromSentencePrompt`、整段萃取、`buildReviewExtractionPrompt`、`buildRegenerateSeedsPrompt`、`buildCheckSentencePrompt`）輸出與修改前相同，只允許一處差異：排序規則一行（加在「■ 什麼值得萃取」段落最後）。**另外**，B2 實際送出的造句檢查＝基礎提示詞＋`buildLevelCheckAddon('B2')`（附加段非空，說「替換用字以 B2 為主」）；快照測試分兩段斷言：基礎部分等於修改前、附加段等於規劃文字。示範例句 B2 那一行維持現行「用字符合 B2 以上但不要刻意艱深」，不算差異
4. **設定畫面**：個人頁「外觀」與「語音設定」之間新增一區（`<section aria-labelledby="level-h">` 比照現有樣式），標題「英文程度」，SegmentedControl：不限／B1／B2／C1（不改共用元件），下方一行說明目前選項效果；另一行「只存在這台裝置的這個 App；只影響之後的萃取與建議，已存的句型不會重算」。PersonalMode 自己用 `useState(() => getLearnerLevel())`，App.tsx 不改
5. **顯示這次用的程度**：萃取、審核回應的 `meta` 加上 `level`（寫在 `model` 後面，`tests/extractTiming.test.ts` 釘住 `meta: { model: ` 的寫法）；萃取訊息的花費後面加「程度：B1」，在 `formatExtractTiming` **外面**接上（該函式輸出有精確比對測試，不改）

### 對照表（各程度說明；「不限」用字欄為建議答案，待擁有者核准）
| 程度 | 使用者描述 | 萃取「已經會、不要萃取」例子 | 示範例句／造句建議用字 |
|---|---|---|---|
| 不限 | 不描述程度 | 不排除基礎用法；基礎用法只要寫得出中文母語者會用錯的地方就可以萃取 | 示範例句：「用字自然道地、日常常用，不刻意艱深」（約 B1～B2）；造句檢查：`buildLevelCheckAddon('any')` 回傳空字串＝與修改前相同（O-2） |
| B1 | 中級，已會最基本的日常用語 | listen to、take a photo、go shopping（要萃取：look forward to、make a decision、run out of） | B1 為主 |
| B2 | 現行文字 | 現行例子 | B2 以上但不刻意艱深（現行） |
| C1 | 高級，常見片語動詞、搭配已熟 | look forward to、make a decision、get rid of、take advantage of；只萃取較少見、語域正式或語氣細膩的用法 | C1 |

## 驗收條件
- ✅ 前端：預設 B1；選擇後存到 localStorage；不認得 → B1；`setItem` 拋錯時這次執行期間仍送使用者選的值；沒有 localStorage（node）時 `callAiText` 照常送出 B1；請求本體帶 `learnerLevel`、`payload` 裡沒有；萃取與審核用同一個值
- ✅ 後端：缺值／不認得／大小寫不同 → B1；四個程度的萃取、整段萃取、審核、示範例句、造句檢查提示詞不同；「不限」沒有「基礎用法就刪除／不要萃取」，但審核仍有「第 3 項」「第 1、2、5、6 項不適用」；普通組合、數量上限、學習重點、四分類在各程度都還在；提示詞不含使用者送來的原始字串
- ✅ **B2 提示詞快照**：與修改前相同（只允許規劃列出的差異）
- ✅ 造句檢查：`'collocation'` 與不帶類別的提示詞仍相同；附加段含「不可因程度提出修改」「保留目標句型」
- ✅ 舊驗收測試不修改仍通過
- 👀 見手動試用

## 手動試用步驟（在哪裡設定就在哪裡試；建議都在主畫面 App）
1. 預覽網站用 Email 測試帳號登入 → 個人 → 確認「英文程度」預設是 B1
2. 選 C1 → 完全關掉 App 再打開 → 確認仍是 C1
3. 用一份新教材裡**從沒萃取過**、含明顯基礎用法的句子按「萃取」兩次（看完按取消），訊息應顯示「程度：C1」
4. 改成「不限」→ 同一句萃取兩次 → 應出現較基礎的用法
5. 某個句型按「重新產生示範例句」：B1 與 C1 各一次，比較用字
6. C1 造一句正確但簡單的句子 → 不應該因為程度被要求修改

## 不要做的事
- 不改資料結構、不同步到帳號；不改 App.tsx、不改共用元件 SegmentedControl
- 不拿掉擁有者保留的規則（見決定 5）
- 不重算既有句型
- **句子全面解析、複述回饋、練習題目本次不依程度**（解析有快取版本號，之後要做另開規劃）
- 不改舊驗收測試

## 費用
- 提示詞只多幾十字
- 「不限」與 B1 讓「有萃取結果」的句子變多 → 審核呼叫跟著變多；整段萃取更容易填滿 12 個；輸出變長，Groq 超過 10 秒改走 Gemini 的機會變大。不另外增加呼叫；試用時注意花費顯示裡 Groq 失敗的比例

## 新增套件
無

## 資料相容與備份
不改資料；設定只存在裝置

## 決策紀錄
- 2026-12-06 擁有者核准規劃：「不限」例句用自然日常英文、造句檢查不加程度說明；舊畫面沒帶程度＝B1
- 2026-12-06 擁有者：見「擁有者決定」1～6；級別中

## 問題盤點（2026-12-06，子代理 2 個：提示詞與後端／前端與回歸；共 19 條，去重後 15 條，Claude 對照程式碼後全部成立，已寫進上面的做法）
- 🔴 造句檢查若改 `buildCheckSentencePrompt` 呼叫參數，舊測試（proverbCategory 第 130 行）失敗 → 改用附加段
- 🔴 `callAiText` 直接讀 localStorage：node 測試（transcribeOrder）與 iPhone 封鎖時會讓所有 AI 功能出錯 → `getBrowserStorage()`＋try/catch
- 🟠 萃取例子固定在 B2，與 B1／C1 說明矛盾 → 依程度例子表
- 🟠 「不限」會被其他規則抵銷、基礎用法排擠進階 → 「不限」說明、排序規則、profile 不寫「已經會」
- 🟠 審核拿掉第 0 項會讓題號錯開 → 題號固定
- 🟠 造句檢查依程度可能誘發不必要的修改、或改掉目標句型 → 附加段限制
- 🟠 設定存不進去時畫面與送出不一致 → 模組內保存目前值
- 🟠 「不限」在例句、造句檢查沒有定義 → 交擁有者決定
- 🟠 手動試用不足 → 補步驟、顯示這次的程度
- 🟡 後端值、預設、注入規格 → 固定清單、精確比對、不放原始值
- 🟡 萃取與審核可能用到不同程度 → 讀一次共用
- 🟡 費用 → 寫明預期
- 🟡 其他提示詞（句子解析等）沒說明 → 「不要做的事」
- 🟡 App.tsx 傳 props 會碰到 syncStatus 測試 → PersonalMode 自己管理
- 🟡 預設 B1 會讓所有人立刻改變、需要回歸保護 → B2 快照測試；報告告知擁有者
- 🟡 iPhone Safari 與主畫面 App 設定分開 → 說明文字與試用步驟
- 🟡 設定畫面位置與文案 → 見做法 4

## 委員會第一輪（2026-12-06）
- Codex 🟠 O-1：B2 快照「只允許兩處差異」與「B2 也要加造句附加段」互相矛盾 → **修正**：快照範圍改成「基礎提示詞函式」，附加段另外斷言（見做法 3）
- Codex 🟠 O-2：「不限」的例句與造句用字沒有規格 → **修正**：寫進對照表的建議答案，列為擁有者決定第 1 題
- Gemini、Nemotron、DeepSeek：與問題盤點重複（localStorage 例外、node 環境、注入、排擠、過度修改、萃取與審核同值、附加段不可放進 `buildCheckSentencePrompt`）→ 已在做法中
- DeepSeek：舊版前端沒帶程度時，後端建議用 B2 以免行為突然改變 → 列為擁有者決定第 2 題（建議維持 B1，與預設一致；網頁重新整理就是新版）
- DeepSeek：說明文字要講清楚「加到主畫面的 App 與 Safari 分開存」→ 已在做法 4
- 退回判斷（全新子代理）：🟠 O-3「值得萃取」例子在 C1 與「已經會」例子重疊（make a mistake、run out of、on the verge of 同時被叫萃取又不萃取），且 B2 快照的「make a mistake 修正」沒寫成什麼 → **修正**：「值得萃取」段落各程度都不改、C1「已經會」例子換成不重疊的用法、B2 只剩排序規則一處差異；🟡 extractTiming 測試的兩個限制 → 寫進做法 5
- 第 2 輪質詢（O-1～O-3）：Codex「沒有重大問題」；Gemini、Nemotron 三條都同意已解決；DeepSeek 認為 O-3 在 C1 仍有優先級張力（run out of 是常見片語動詞）並建議逐函式寫明 B2 差異、寫清 B1／C1 例句用字 → **全部採納**寫進做法 3；Gemini 建議「不限」時省略「使用者程度」整行 → 採納。laguna 模型已下架（404），本輪缺席
- 駁回：Nemotron「後端記錄 level 供分析」（`meta.level` 已在回應中，不另存紀錄，避免多存資料）；DeepSeek「沒設定過時多顯示一行預設提示」（說明行已顯示目前選項，不需要）

## 需要擁有者決定（2026-12-06 擁有者「核准」＝三題都照建議答案）
1. 「不限」時示範例句與造句建議的用字：建議「示範例句用自然道地的日常英文（約 B1～B2）；造句檢查不加程度說明（與現在一樣）」
2. 舊版畫面（沒重新整理）送來的請求沒有程度：建議當作 B1（與預設一致）
3. 知悉：上線後所有人預設 B1，萃取結果會比現在多一些（B2 → B1），想維持現狀可改選 B2

## 進度紀錄
- 2026-12-06 驗收測試 commit `23c515a`（`tests/learnerLevel.test.ts`、`tests/fixtures/learnerLevelB2.json`＝修改前的 B2 提示詞原文）
- 2026-12-06 實作完成，check.sh 通過（1426 測試）；下一步：審查第 1 輪（Codex、Gemini、3 個程式審查子代理）
- 2026-12-06 審查第 1 輪（`a079b87`）：Codex、Gemini 沒有問題；子代理 3 個共 6 條（🟠1、🟡5）。成立並修正：🟠 造句附加段「句子正確就不要給建議」會連帶取消原本的用字精準度／時態／語域建議 → 改成「提供建議時用字以 X 為主；不要只為了配合程度換字」；🟡 說明用詞統一「造句建議」；🟡 C1 例子補 make a mistake。不修：多分頁不同步（iPhone 不會發生，畫面與送出一致）、整段匯入加入成功訊息不顯示程度（修改前就沒顯示花費，預覽已顯示）、訊息稍長（只多幾個字）
- 2026-12-06 審查第 2 輪（`74566ab`）：Codex、Gemini 沒有問題；verify／guard 通過。狀態：可以試用，等擁有者手動試用與 Merge
