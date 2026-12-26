# 規劃：語言模型練習「對方說」類型多樣化（接話練習）

- **級別**：大（重要 AI 提示詞；可能新增句子選填欄位；擁有者 2026-12-21 確認）
- **PR**：#69
- **狀態**：⏸️ 暫停（擁有者 2026-12-26：語言模型改版取消每句熟練度，本規劃的類型表與提示詞設計併入新改版；見專案 Knowledge《語言模型改版（活用度＋句型間隔複習＋情境接話）需求草稿》）

## 目標
語言模型練習的「對方說」（`partnerLineZh`／`partnerLineEn`）不再幾乎都是問句。題目要輪流涵蓋真實對話裡的各種開場：陳述、抱怨、請求或指示、意見、消息、玩笑或反話、糾正或回饋、道謝或道歉，問句只是其中一種。使用者練的是「聽到對方各種話都能接上」，不只是「回答問題」。

## 背景與使用情境
- 擁有者 2026-12-21 討論 podcast 跟讀與接話練習後提出：真實對話大多不是問句；只練回答問題，等於只練了對話的一小部分
- 現況（Claude 對照程式碼）：`netlify/shared/prompts.ts` 的 `buildPracticeCuePrompt` 第 3 項寫「母語者對使用者說的一句自然英文（**例如問句**）」，示範例子也是問句 `Any news about her manuscripts?`，所以產出的「對方說」大多是問句
- 擁有者在雪梨倉庫工作，實際會遇到的接話情境：同事抱怨、主管指示、閒聊消息、玩笑、被糾正、道謝
- 定位不變（`docs/plans/practice-prompt-design.md`）：題目是「回想你自己造過的那一句」的提示，評分仍是錯 1 字以內通過；「對方說」只是讓這句話出現得自然的上一句，不可包含答案

## 相關檔案
- `netlify/shared/prompts.ts`
- `netlify/shared/practiceCue.ts`
- `netlify/functions/ai-text.ts`
- `src/utils/practiceCue.ts`
- `src/services/practicePrompts.ts`
- `src/components/PatternPracticeSessionView.tsx`
- `src/components/GroupDetailView.tsx`
- `src/types.ts`
- `src/services/gemini.ts`
- `src/utils/autoReview.ts`
- `src/components/TodayReviewView.tsx`
- `src/components/LanguageModelPracticeView.tsx`
- `tests/practiceCue.test.ts`
- `docs/plans/practice-prompt-design.md`

## 做法（草案，待委員會評估）

### A. 「對方說」的類型
| 代碼 | 類型 | 例（原句 → 對方說） |
|---|---|---|
| `statement` | 陳述一件事 | I've been here since 6, I'm wrecked. |
| `complaint` | 抱怨 | This scanner keeps freezing on me. |
| `request` | 請求或指示 | Can you jump on packing after lunch? |
| `opinion` | 意見 | I reckon we'll be done by 3. |
| `news` | 分享消息 | I'm finally going on holidays next week. |
| `joke` | 玩笑或反話 | Great, another Monday. |
| `correction` | 糾正或回饋 | That one's meant to go to bay 4. |
| `thanks` | 道謝或道歉 | Cheers for that. |
| `question` | 問句 | How long have you worked here? |

### B. 類型由誰決定（程式建議＋AI 可改選；問題盤點後修正）
- **類型清單**：前端 `src/utils/practiceCue.ts` 與後端 `netlify/shared/practiceCue.ts` 各一份 `PARTNER_LINE_TYPES`（本專案慣例，比照 `learnerLevel`），加測試確認兩份相同（委員會 C-8）
- **建議類型純函式** `suggestPartnerLineType(patternId, sentenceId, currentType?)`（`src/utils/practiceCue.ts`）：
  - **基準類型**：固定 10 格分配表（問句 2 格，例如 statement, request, question, complaint, news, opinion, correction, question, thanks, joke）；句子 id 是 `p_<組>_<i>`：取 `i` ＋ `hash(patternId::組)` 當偏移 → 同一組 10 句保證分散、不同句型的 `p_0_0` 不會都一樣（盤點 P-2）
  - **換題**：有 `currentType`（目前已存的類型）時，在**不重複的 9 種類型循環**上取它的下一個（不在分配表上找，避免兩個 question 格位讓循環縮短，Codex C-2）；連續換 8 次會走遍其他 8 種
  - **不存「換一組次數」**：結果只由 id 與目前類型決定，重複呼叫一致、背景產生與練習畫面算出來一樣（盤點 P-1）
  - `sentenceId` 格式不符 → 回傳 `undefined`（提示詞不帶建議，AI 自選）；`currentType` 不在清單 → 當成沒有（委員會 C-11）；舊題目第一次換題沒有類型 → 用基準類型（C-12）
- **呼叫點與 `currentType` 來源**（退回判斷第 1 輪 R-1 🟠）：`generateAndSavePracticeCue(patternId, sentenceId, sentenceText, patternText, currentType?)` 加第 5 個選填參數，在裡面呼叫 `suggestPartnerLineType`
  - 換題（`PatternPracticeSessionView.generatePrompts`）：`currentType` 讀**畫面正在顯示的 `cue`**（剛換出來的新題目），不讀 `sentenceObj`（Firestore 快照可能還沒回來，連按兩次會算出同一種）
  - 第一次產生（造句後背景產生 `LanguageModelPracticeView`、練到沒有題目、`TodayReviewView` 預先產生）：不傳 `currentType`，用基準類型
  - **自動模式**（退回判斷第 2 輪 N-1 🟠）：自動模式換題走 `TodayReviewView.requestCue` → `cueRequestsRef` → `generateAndSavePracticeCue`，不經過上一點。`requestCue(patternId, sentenceId, sentenceText, patternText, opts?: { force?: boolean; currentType?: PartnerLineType })`，`currentType` 一起存進 `cueJobsRef` 的工作內容，第 146 行呼叫時傳下去；`PatternPracticeSessionView` 的 `AutoReviewBridge.requestCue` 型別同步修改
  - `cue` 為 null、或上一份題目因洩漏被拿掉類型時，`currentType` 是 undefined → 回到基準類型；同一句每次都洩漏時換題會一直建議同一類型，影響小、接受（N-2 🟡）
  - `generatePrompts` 維持不收參數；所有 `onClick` 一律用箭頭函式呼叫（包括約第 1097 行「再試一次」），避免點擊事件被當成參數（N-3 🟡）
  - 補串接測試：手動與自動兩種模式，連續兩次換題，第二次的建議類型以第一次的結果為基準
- **傳送**：`generatePracticeCue(sentenceText, patternText, suggestedType?)` → `ai-text` payload `suggestedType`；`validCuePayload` **不改**（不可因表外值讓整筆失敗），在 `ai-text.ts` 另外用 `isPartnerLineType` 過濾，表外值當成沒帶；`buildPracticeCuePrompt` 加第 3 個**選填**參數，函式內也再過濾一次（盤點 P-5、委員會 C-5）
- 提示詞寫明建議類型；若讓原句接得不自然（例如原句本身是問句、道謝接不上），AI 可改成最自然的其他類型，但**沒有被建議問句時不可改成問句**
- AI 回傳 `partnerLineType`；後端只收表內代碼，未知值丟掉（題目其他部分照常）
- **後端正規化**（盤點 P-6，依委員會 C-1 收窄）：`partnerLineEn` 以 `?` 結尾、類型是 `statement`／`correction`／`thanks` → 改成 `question`；`complaint`／`news`／`joke`／`opinion`／`request` 常用反問或修辭問句（Can this scanner get any slower?），保留
- **防洩漏答案**（盤點 P-7、委員會 C-3、C-6）：
  - 判斷 `partnerLeaksAnswer(partnerLineEn, 原句, 句型)`：原句 ≥ 5 個字時，和原句相同的字數 ≥ 原句字數 60%，或「依序用到句型片段且相同字數 ≥ 40%」；原句 < 5 個字時，對方說包含整句原句才算。只用到句型（例如 Can you…）但內容不同不算
  - 洩漏視為**這一輪產生失敗**：`createVerifiedCue` 每輪產生後**先**做洩漏檢查，洩漏就不送品質檢查、直接重產（沿用最多 2 輪）；沒洩漏的一輪不會被之後洩漏的一輪蓋掉；第 2 輪產生拋錯時，第 1 輪若洩漏就照下一點處理（退回判斷 R-2）
  - 最後一份仍洩漏 → 在 `generateAndSavePracticeCue` 寫入前統一把中英文「對方說」與類型**一起移除**，退回只顯示情境（舊資料本來就有這個顯示分支），不會改成用中文念出答案
  - 已知限制：AI 只回中文、沒有英文對方說時無法自動檢查中文是否覆述，只靠提示詞（R-3 🟡）
  - 提示詞明確禁止對方說覆述原句內容（中英文都是）
- **對方說只放那句話本身**（盤點 P-10、P-12、P-13）：提示詞要求一句話、英文 ≤ 20 字、中文 ≤ 35 字、不加類型標籤、不加表情符號與外層引號、`partnerLineZh` 完整翻成中文（不夾英文俚語）、反話在中文也要保留反話語氣；`sanitizePracticeCue` 去掉開頭「（抱怨）」「【抱怨】」「抱怨：」「**Complaint:**」這類前綴與 emoji；字數上限**不在後端**處理：`createVerifiedCue` 先用完整的英文對方說做洩漏檢查，之後 `englishCueUsable` 才把超過 25 個字的英文對方說視為英文題目不可用（退回中文題目）；中文不硬截斷（委員會 C-10；Codex 第 2 輪：後端先丟英文會讓洩漏檢查看不到原文）
- **實際類型的配額**（Codex C-4）：AI 可依自然度改選，所以「實際至少 4 種、問句最多 3 句」**沒有程式保證**；配額要不要變成硬限制（產生後統計、超額重產）交擁有者決定，建議**軟性**（見「需要擁有者決定」）
- 不把類型傳給 `practiceCueCheck`（`meaningZh` 已完整）

### C. 存類型（選填欄位；問題盤點後修正）
- `PatternExampleSentence` 新增選填 `partnerLineType?: PartnerLineType`；`PracticeCue` 介面、`gemini.ts` 的回傳型別一起加
- **整條路徑都要帶上**（盤點 P-3）：`practicePrompts.ts` 的 `generate()` 回傳物件、`englishCueUsable` 不通過時的退回物件、`PatternPracticeSessionView` 從 `sentenceObj` 組 `cue`（約第 254 行）
- `applyCueToSentence` 解構時剔除舊的 `partnerLineType`；**只有新題目有類型且有 `partnerLineZh` 時才寫**，沒有就不放這個 key（不寫 undefined、不給預設值，既有 `toEqual` 測試不受影響）（盤點 P-4、P-14、P-16）
- 後端只在 `partnerLineZh` 有內容時輸出類型
- **練習畫面標籤**：「對方說」旁顯示中文小標籤（例如「抱怨」）；只從顯示文字的同一個 `cue` 物件讀，不可另讀 `sentenceObj`（盤點 P-8）；**只顯示、不朗讀**（題目語音仍只念對方的話）
- 英文題目文字隱藏時標籤要不要也隱藏：兩個子代理意見相反（隱藏＝不給語氣線索、符合「只聽」；顯示＝反話用 TTS 平板語氣念會聽不出來），交擁有者決定（見「需要擁有者決定」）
- 新增欄位、不改寫既有資料；舊句子沒有這個欄位時一切照舊

### C2. 「換一組題目」繞過快取（盤點 P-9，既有問題）
- 自動模式 idle 畫面按「換一組題目」時，`createCueRequests`（`src/utils/autoReview.ts`）會把 60 秒內成功的結果還回來，拿到同一份題目
- 做法：`requestCue` 加 `force?: boolean`；換題按鈕改呼叫獨立的 `regeneratePrompts()`（明確傳 force，不靠 `onClick={generatePrompts}` 的位置參數，R-4）並傳 `force: true`，跳過快取讀取、新結果照常寫入快取（不只把類型放進 key，因為類型可能相同；委員會 C-9）
- `force` 時若同一個 key 已有**產生中**的請求，直接沿用它，不另開一個（否則舊的晚完成會把舊題目寫回、蓋掉新題目；退回判斷第 3 輪 🟡）
- **題組內容頁**（`GroupDetailView.tsx`）：展開一句時「對方說」旁也顯示唯讀類型標籤（委員會 C-7，擁有者決定）

### D. 舊題目（不升版、不批次重刷）
- `CUE_VERSION` 維持 2：舊題目照常使用；只有新造句、從示範例句加入、按「換一組題目」才用新提示詞
- 不採替代方案「升到 3」（盤點 P-15）：每句第一次練要 2～4 次依序呼叫，自動練習 30 秒逾時（`AUTO_REVIEW_CUE_TIMEOUT_MS`）遇到 Groq 慢就略過該句；容易用滿免費額度轉付費；題組內容頁在 `needsNewCue` 為真時會藏起舊的對方說；等於自動改寫既有資料（CLAUDE.md：沒有備份工具前要先問擁有者）

### E. 品質檢查
- `practiceCueCheck` 流程不變（只給情境、對方說、中文意思、句型，反向作答比對原句）
- 風險：非問句的「對方說」可能讓反向作答比較難還原原句；`meaningZh` 仍完整提供，理論上影響小，請委員會評估是否要把類型也傳給檢查

### F. 程度（learnerLevel）
- `practiceCue` 目前不帶程度；「對方說」的用字是否要依程度調整，待委員會評估（建議本次不做，維持範圍）

## 擁有者練習方法（怎麼用 App 練接話；請委員會一起審）
依據 2026-12-19～21 的討論與子代理查證（主動回想、間隔複習有 A 級研究支持；跟讀對主動造句的直接證據較弱；自己造句要有糾錯）：
1. **教材跟讀**（啟蒙的開始）：只挑對話中來回接話的句子精熟到 300、萃取；podcast 先看節目說明、聽前後 30 秒抓說話脈絡
2. **造句**：每個句型用自己的倉庫／雪梨生活造句，一定要經過造句檢查（已有），檢查前不跟讀
3. **今日複習**：主要用「自動練習」，它就是接話練習：只播「對方說」、播完 5 秒內開口；熟練度 500 以上自動改成聽英文對方說（已有）
4. **份量**：累的時候只做一組也算完成；複習量多時優先維持複習
5. **真實使用**：每週至少 3 句在 48 小時內對同事、店員說出口或用在訊息裡（App 目前沒有記錄功能，本次範圍外）
6. **多輪對話、換角色追問**：屬於待辦的「應用」練習，本次範圍外

## 問題盤點結果（2026-12-21，5 個子代理）
共提出 25 條（去重後 17 條），對照程式碼後全部成立或部分成立，已寫進上方做法：
| 編號 | 嚴重度 | 問題 | 處理 |
|---|---|---|---|
| P-1 | 🔴 | 「換一組次數」沒有地方存；存元件 state 會歸零、存 Firestore 有競態 | 改用「目前已存類型的下一個」（B） |
| P-2 | 🟠 | hash mod 9 保證不了一組分散 | 固定輪替表＋組內序號偏移（B） |
| P-3 | 🟠 | `practicePrompts.ts` 兩處逐欄重建、`gemini.ts` 型別、畫面組 cue 都會丟掉類型 | 整條路徑帶上並測試（C） |
| P-4 | 🟠 | `applyCueToSentence` 會殘留舊類型 | 解構剔除（C） |
| P-5 | 🟠 | 建議類型沒有傳送管道，直接插入提示詞有注入風險 | 選填參數＋白名單（B） |
| P-6 | 🟠 | AI 回報的類型和寫出的句子對不上 | 後端以 `?` 正規化（B） |
| P-7 | 🟠 | 非問句（糾正、陳述）容易覆述原句＝念出答案 | `englishCueUsable` 檢查對方說（B） |
| P-8 | 🟠 | 標籤和文字可能來自不同版本 | 只從同一個 cue 讀（C） |
| P-9 | 🟠 | 自動模式換題 60 秒內拿到快取舊題目（既有） | 換題繞過快取（C2） |
| P-10 | 🟠 | 類型標籤被寫進對方說，TTS 念出「抱怨」 | 提示詞＋後端去前綴（B） |
| P-11 | 🟡 | 反話用 TTS 平板語氣念、中文直譯聽不出反話 | 中文保留語氣；標籤去留交擁有者（C） |
| P-12 | 🟡 | 表情符號、引號、中文夾英文俚語讓 TTS 念錯 | 提示詞禁止＋後端去 emoji（B） |
| P-13 | 🟡 | 消息類寫成好幾句，自動練習 15 秒保險計時會截斷 | 一句、字數上限（B） |
| P-14 | 🟡 | 只有類型沒有對方說會出現孤立標籤 | 後端與寫入都要求有 `partnerLineZh`（C） |
| P-15 | 🟠 | 升 `CUE_VERSION` 3 的費用、逾時與資料改寫 | 維持 v2（D） |
| P-16 | 🟠 | 沒有類型時補預設值會打破 4 個既有 `toEqual` 測試 | 沒有就不放 key（C） |
| P-17 | 🟡 | 類型要不要傳給品質檢查 | 不傳（B） |
- 已確認沒有問題：快取鍵只用文字、錄音在 `onended` 之後才開始、維持複習／熟練度／圖片寫入都以 `{...s}` 保留新欄位、`extract-batch` 不共用這段提示詞、提示詞長度約 1,900～2,500 字遠低於 Groq 上限 6,000 字、沒有既有測試鎖住「例如問句」

## 委員會第一輪（2026-12-21）
- 有回覆：Gemini 3.8 Flash、DeepSeek v4.1 Flash、Codex（3 條行內 🟠）
- 失敗：Nemotron（400）、Poolside（404，已下架）、Grok（402，OpenRouter 額度不足）
| 編號 | 來源 | 意見 | 處理 |
|---|---|---|---|
| C-1 | Gemini | `?` 正規化會把反問式抱怨、消息、玩笑洗回問句 | 採納，只改 statement／correction／thanks |
| C-2 | Codex 🟠 | 輪替表兩個 question 格位讓換題循環縮短 | 採納，換題改用不重複 9 種循環 |
| C-3 | Codex 🟠 | 英文對方說洩漏時，中文對方說照樣念出答案 | 採納，洩漏＝產生失敗，最後中英文一起移除 |
| C-4 | Codex 🟠 | 實際類型配額沒有程式保證 | 交擁有者決定（問題 3） |
| C-5 | DeepSeek | `validCuePayload` 不可因表外值整筆失敗 | 採納，在 `ai-text.ts` 另外過濾 |
| C-6 | DeepSeek、Gemini | 洩漏檢查用 `usesPattern` 太嚴、短句容易誤判 | 採納，改成重疊比例＋短句只看整句 |
| C-7 | Gemini、DeepSeek | 題組內容頁沒寫要不要顯示標籤 | 交擁有者決定（問題 2），建議顯示 |
| C-8 | DeepSeek | 類型清單前後端各一份會漂移 | 採納，兩份＋一致性測試 |
| C-9 | DeepSeek | 換題繞過快取的做法 | 採納 `force` |
| C-10 | DeepSeek | 字數只靠提示詞 | 部分採納：英文超過 25 字丟英文題目 |
| C-11、C-12 | DeepSeek | id 格式不符、舊題目沒有類型 | 採納 |
| C-13 | Gemini | 寫入 undefined 會讓 Firestore 拋錯 | 已處理（不放 key；且 `firebase.ts` 有 `ignoreUndefinedProperties`） |
| C-14 | Gemini | 非問句讓品質檢查失敗、第 2 輪拖到自動練習 30 秒逾時 | 部分成立：洩漏重產會多一輪；列 👀 觀察，自動練習已預先產生下一句 |
- Codex 第 2 輪（只看修改）：前 3 條沒有再提；新增 1 條 🟠「後端先因字數丟英文會繞過洩漏檢查」→ 採納，字數上限移到洩漏檢查之後的 `englishCueUsable`
- 退回判斷第 1 輪（全新子代理）：P、C 系列 🔴／🟠 全部判定已處理或已反駁；新增 R-1 🟠（`currentType` 來源與呼叫點）、R-2～R-4 🟡 → 全部採納寫進做法
- Codex 第 3 輪（只看修改）：沒有發現主要問題
- 退回判斷第 2 輪（全新子代理）：R-1 部分處理（自動模式沒傳 `currentType`，N-1 🟠）、其餘已處理；N-1～N-3 已寫進做法
- 退回判斷第 3 輪（全新子代理）：N-1 已處理；沒有尚未處理的 🔴／🟠；補 1 條 🟡（force 遇到產生中的請求）
- 駁回：DeepSeek 建議中文對方說不檢查洩漏（`meaningZh` 本來就顯示）——Codex C-3 指出中文模式會**朗讀**對方說，聽到的是英文原句的翻譯仍等於提示答案結構，維持中英文一起移除

## 需要擁有者決定
1. 熟練度 500 以上、英文「對方說」文字隱藏時，類型標籤要不要也隱藏？建議：**顯示**（標籤不洩漏答案用字，又能補 TTS 念不出的反話語氣；Gemini、DeepSeek 同意）
2. 題組內容頁要不要也顯示類型標籤？建議：**顯示**（唯讀，方便檢查類型分布）
3. AI 依自然度改選類型時，「一組至少 4 種、問句最多 3 句」是硬限制還是軟目標？建議：**軟目標**：程式建議＋「沒被建議不可改成問句」＋正規化已大幅壓低問句；硬限制要在產生後跨句統計、超額重產，會增加 AI 呼叫與等待，且同一組 10 句是不同時間各自產生，很難統計

## 驗收條件
1. 提示詞不再寫「例如問句」；列出全部類型與一行定義；含「不可包含原句內容或答案」、一句話與字數上限、不加標籤／emoji／外層引號；示範例子不是問句；擁有者案例（「一本書」反例）保留（✅ 提示詞測試）
2. `buildPracticeCuePrompt` 沒帶建議類型時仍可用；帶表外值時被忽略（✅）
3. `suggestPartnerLineType`：任一句型任一組 10 句至少 4 種類型、問句最多 3 句；有目前類型時回傳不同的類型；同樣輸入結果相同；不同句型的同一個 id 不全相同（✅ 純函式）
4. 後端：只收表內 `partnerLineType`，未知值丟掉不讓題目失敗；`?` 結尾正規化成 question；沒有 `partnerLineZh` 時不輸出類型；去掉類型前綴與 emoji（✅）
5. `partnerLeaksAnswer`：原句 ≥ 5 字時相同字數 ≥ 60%、或用到句型且 ≥ 40% → 洩漏；只用到句型但內容不同 → 不算；原句 < 5 字時只有包含整句才算；`createVerifiedCue` 遇到洩漏會重產，仍洩漏時中英文對方說與類型都移除（✅）
5b. 後端正規化：statement／correction／thanks 以 `?` 結尾 → question；complaint、news、joke、opinion、request 以 `?` 結尾保留；後端不因字數丟英文；英文對方說超過 25 字且覆述原句 → 判定洩漏（中英文都移除），未覆述 → 只丟英文題目（✅ 行為測試）
5d. `createVerifiedCue`：洩漏的一輪不送品質檢查；第 1 輪沒洩漏、第 2 輪洩漏 → 用第 1 輪；兩輪都洩漏或第 2 輪拋錯且第 1 輪洩漏 → 寫入時中英文對方說與類型都不存在（✅ 替身測試）
5e. 換題串接：`generateAndSavePracticeCue` 以傳入的 `currentType` 計算建議類型；手動 `regeneratePrompts` 與自動模式 `requestCue` 都傳 force 與 currentType，一般產生與預先產生都不傳（✅）
5c. `suggestPartnerLineType` 換題：同一句連續換 8 次走遍其他 8 種類型；id 格式不符回傳 undefined；前後端類型清單相同（✅）
6. 前端路徑：英文題目可用與不可用兩種情況，`generateAndSavePracticeCue` 都保留類型（✅ 以替身測試）
7. `applyCueToSentence`：有類型且有 `partnerLineZh` 才寫；新題目沒有類型時移除舊類型；保留熟練度、排程、圖片等其他欄位；沒有類型時不出現這個 key（✅）
8. 練習畫面標籤只從 `cue` 讀；題目語音（`promptTexts`、`prefetchSpeech`）不含類型（✅ 原始碼檢查＋既有 `promptAudioPartnerOnly` 測試）
9. 自動模式「換一組題目」不會拿到快取的同一份題目（✅ 行為測試）
10. 舊句子（沒有 `partnerLineType`、`cueVersion` 2）照常顯示與練習，不觸發重新產生（✅）
11. 「你想說」中文意思、英文改寫、評分、熟練度完全不變（✅ 既有測試全數通過，不修改舊斷言）
12. 👀 新造 10 句（固定用同一個句型的第 1 組）：記錄實際類型分布；目標至少 4 種、問句不超過 3 句（軟目標，未達到時回報擁有者，不算失敗）；每句接得自然、沒有念出答案
13. 👀 iPhone 實際聽抱怨、玩笑、含澳洲口語的題目，TTS 沒有念出標籤或符號
14. 👀 品質檢查通過率（`cueVerified`）沒有明顯下降

## 手動試用步驟
1. 用 Email 測試帳號登入預覽網站，語言模型 → 任一句型 → 造 10 句（或從示範例句加入）
2. 打開題組內容頁，逐句看「對方說」的類型與內容
3. 進入練習，確認「對方說」旁的類型標籤（若採用）
4. 對舊句子按「換一組題目」，確認類型改變

## 不要做的事
- 不放寬評分、不改熟練度與解鎖規則
- 不改「你想說」`meaningZh`、`meaningEn` 的規則
- 不做一次全部重刷舊題目
- 不做多輪對話、換角色（屬「應用」練習）

## 資料相容與備份（改到 Firestore 資料結構時必填）
- 新程式能否讀取舊格式資料：要能（沒有 `partnerLineType` 時照舊）
- 是否改寫既有資料：只有使用者按「換一組題目」或新造句時寫入新題目（與現況相同）；不批次改寫
- Merge 前的備份方式：不另做備份；被取代的只有 AI 產生的題目，可隨時重新產生

## 新增套件（若有，需擁有者核准）
無

## 決策紀錄
- 2026-12-21：擁有者確認範圍＝①「對方說」類型多樣化（不含同一句多種問法、真人使用紀錄、應用練習）；級別大；規劃文件附練習方法一起審

## 進度紀錄
- 2026-12-26：擁有者決定暫停；類型表（9 類）、建議類型輪替、洩漏檢查、後端正規化等設計保留供新改版沿用
- 2026-12-21：建立規劃文件
- 2026-12-21：退回判斷第 3 輪：沒有尚未處理的 🔴／🟠；規劃報告交擁有者
- 2026-12-21：Codex 第 3 輪無意見；退回判斷第 2 輪 1 條 🟠（自動模式 currentType）已修正，送第 3 輪（最後一輪）確認
- 2026-12-21：Codex 第 2 輪 1 條 🟠、退回判斷第 1 輪 1 條 🟠＋3 條 🟡，已整合；送第 2 輪確認
- 2026-12-21：問題盤點 5 個子代理（17 條，全部寫進做法）；開草稿 PR #69；委員會第一輪（Gemini、DeepSeek 有回覆，3 位失敗）＋Codex 3 條 🟠，整合進規劃
