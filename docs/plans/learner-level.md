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
- `tests/proverbCategory.test.ts`（第 102～130 行：`buildCheckSentencePrompt(payload.patternText, payload.userSentence, category)` 寫法固定、collocation 與不帶類別提示詞相同）、`tests/collocationPick.test.ts`、`tests/extractDedupCategory.test.ts`（審核「第 3 項」題號）、`tests/syncStatus.test.ts`（`<PersonalMode[^>]*syncStatus=`）、`tests/transcribeOrder.test.ts`（node 環境走 callAiText）

## 做法
1. **程度值**：固定為 `'any' | 'B1' | 'B2' | 'C1'`（「不限」＝`any`），前後端各一份清單、測試確認一致
   - 前端 `src/utils/learnerLevel.ts`：預設 B1；`getLearnerLevel()`／`setLearnerLevel()`；localStorage 鍵 `huanux_learner_level`，一律經 `getBrowserStorage()`＋try/catch；**模組內保存目前值**：寫入失敗時這次執行期間仍用使用者選的值（畫面與送出一致）；讀不到、不認得 → B1。node 測試環境沒有 localStorage 也不會出錯
   - 後端 `netlify/shared/learnerLevel.ts`：`normalizeLearnerLevel` 只做精確比對，非字串、大小寫不同、不在清單 → B1（不回 400，舊前端照常）；提示詞只放對照表裡的說明文字，**不放使用者送來的原始值**（防注入）
2. **傳遞方式**：`callAiText(task, payload, opts?)` 在請求本體（與 `task`、`payload` 同層）帶 `learnerLevel`（`opts.learnerLevel` 優先，否則讀設定）；所有任務都帶，後端只在相關任務使用；不改各呼叫處的 `payload` 寫法（舊測試固定）。`extractPatternsFromSentence` 開頭讀一次程度，萃取與審核帶同一個值。後端在 `ai-text` 開頭解析一次（新程式不要插在 analyzeSentence 分支開頭 1500 字內）
3. **提示詞**（對照表見下）：
   - `LEARNER_PROFILE` 改成依程度產生的 `learnerProfile(level)`
   - 萃取（單句、整段）、審核：「已經會的基礎用法不要萃取」與審核第 0 項的說明和例子**依程度**；「不限」第 0 項改寫成「（不限程度）不要因為用法基礎就刪除」，**題號固定不重排**（諺語段落指向第 1、2、5、6、3 項）
   - 「值得萃取」的例子改成不受程度影響的類型說明（例子依程度表）；並加排序規則「學習價值相近時，較進階的排前面」（避免基礎用法在數量上限內排擠進階用法）
   - 審核第 5 項（字面相加）例子維持「字面相加」，與「基礎」分清楚
   - 示範例句：「句型本身照用；句子其他部分的用字以 X 程度為主」
   - 造句檢查：**附加段** `buildLevelCheckAddon(level)` 接在提示詞後面（比照語組），`buildCheckSentencePrompt` 與 ai-text 那一行呼叫都不改。附加段只說「已經需要修改時，替換用字以 X 程度為主；不可因程度提出修改；目標句型、語組、諺語一律保留；不影響 natural／grammar／spelling」
   - **B2 的提示詞與修改前相同**（只允許 make a mistake 例子的修正與排序規則）→ 快照測試保護回歸
4. **設定畫面**：個人頁「外觀」與「語音設定」之間新增一區（`<section aria-labelledby="level-h">` 比照現有樣式），標題「英文程度」，SegmentedControl：不限／B1／B2／C1（不改共用元件），下方一行說明目前選項效果；另一行「只存在這台裝置的這個 App；只影響之後的萃取與建議，已存的句型不會重算」。PersonalMode 自己用 `useState(() => getLearnerLevel())`，App.tsx 不改
5. **顯示這次用的程度**：萃取、審核回應的 `meta` 加上 `level`；萃取訊息的花費後面加「程度：B1」

### 對照表（各程度說明；用字程度欄待擁有者決定「不限」）
| 程度 | 使用者描述 | 萃取「已經會、不要萃取」例子 | 示範例句／造句建議用字 |
|---|---|---|---|
| 不限 | 不描述程度 | 不排除基礎用法；基礎用法只要寫得出中文母語者會用錯的地方就可以萃取 | 見「需要擁有者決定」 |
| B1 | 中級，已會最基本的日常用語 | listen to、take a photo、go shopping（要萃取：look forward to、make a decision、run out of） | B1 為主 |
| B2 | 現行文字 | 現行例子 | B2 以上但不刻意艱深（現行） |
| C1 | 高級，常見片語動詞、搭配已熟 | run out of、make a mistake、on the verge of；只萃取較少見、語域正式或語氣細膩的用法 | C1 |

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

## 進度紀錄
