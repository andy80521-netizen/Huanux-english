# 規劃：語言模型練習「對方說」類型多樣化（接話練習）

- **級別**：大（重要 AI 提示詞；可能新增句子選填欄位；擁有者 2026-12-21 確認）
- **PR**：#（開草稿 PR 後填入）
- **狀態**：規劃中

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
- **建議類型純函式** `suggestPartnerLineType(patternId, sentenceId, currentType?)`（`src/utils/practiceCue.ts`）：
  - 固定輪替表（10 格，問句最多 2～3 格，例如 statement, request, question, complaint, news, opinion, correction, question, thanks, joke）
  - 句子 id 是 `p_<組>_<i>`：取 `i` ＋ `hash(patternId::組)` 當偏移，在輪替表上依序取 → 同一組 10 句保證分散、不同句型的 `p_0_0` 不會都一樣（盤點 P-2）
  - **不存「換一組次數」**：有 `currentType`（目前已存的類型）時，回傳輪替表上它之後第一個不同的類型；沒有時用基準類型。結果確定、重複呼叫一致、不用新增計數欄位、背景產生與練習畫面算出來一樣（盤點 P-1）
- **傳送**：`generatePracticeCue(sentenceText, patternText, suggestedType?)` → `ai-text` payload `suggestedType`；`validCuePayload` 只接受表內代碼，其他值當成沒帶；`buildPracticeCuePrompt` 加第 3 個**選填**參數，沒帶時提示詞照舊可用（盤點 P-5，避免注入）
- 提示詞寫明建議類型；若讓原句接得不自然（例如原句本身是問句、道謝接不上），AI 可改成**最自然的其他類型**，但不可只因方便改回問句
- AI 回傳 `partnerLineType`；後端只收表內代碼，未知值丟掉（題目其他部分照常）
- **後端正規化**（盤點 P-6）：`partnerLineEn` 以 `?` 結尾、類型卻不是 `question`／`request` → 改成 `question`（避免標籤寫「抱怨」內容卻是問句）
- **防洩漏答案**（盤點 P-7）：`englishCueUsable` 另外檢查 `partnerLineEn`：依序用到句型片段（`usesPattern`），或和原句相同的字數 ≥ 原句字數 60% → 英文題目不可用（退回中文題目）；提示詞明確禁止對方說覆述原句內容（中英文都是）
- **對方說只放那句話本身**（盤點 P-10、P-12、P-13）：提示詞要求一句話、英文 ≤ 20 字、中文 ≤ 35 字、不加類型標籤、不加表情符號與外層引號、`partnerLineZh` 完整翻成中文（不夾英文俚語）、反話在中文也要保留反話語氣；`sanitizePracticeCue` 去掉開頭「（抱怨）」「抱怨：」「Complaint:」這類前綴與 emoji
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
- 自動模式 idle 畫面按「換一組題目」時，`createCueRequests`（`src/utils/autoReview.ts`）會把 60 秒內成功的結果還回來，拿到同一份題目；換題要繞過快取（或把目前類型放進 key）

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

## 需要擁有者決定（草案，委員會後定稿）
1. 熟練度 500 以上、英文「對方說」文字隱藏時，類型標籤要不要也隱藏？建議：**顯示**（標籤不洩漏答案用字，又能補 TTS 念不出的反話語氣）

## 驗收條件
1. 提示詞不再寫「例如問句」；列出全部類型與一行定義；含「不可包含原句內容或答案」、一句話與字數上限、不加標籤／emoji／外層引號；示範例子不是問句；擁有者案例（「一本書」反例）保留（✅ 提示詞測試）
2. `buildPracticeCuePrompt` 沒帶建議類型時仍可用；帶表外值時被忽略（✅）
3. `suggestPartnerLineType`：任一句型任一組 10 句至少 4 種類型、問句最多 3 句；有目前類型時回傳不同的類型；同樣輸入結果相同；不同句型的同一個 id 不全相同（✅ 純函式）
4. 後端：只收表內 `partnerLineType`，未知值丟掉不讓題目失敗；`?` 結尾正規化成 question；沒有 `partnerLineZh` 時不輸出類型；去掉類型前綴與 emoji（✅）
5. `englishCueUsable`：對方說依序用到句型、或和原句相同字數 ≥ 60% → 不可用（✅）
6. 前端路徑：英文題目可用與不可用兩種情況，`generateAndSavePracticeCue` 都保留類型（✅ 以替身測試）
7. `applyCueToSentence`：有類型且有 `partnerLineZh` 才寫；新題目沒有類型時移除舊類型；保留熟練度、排程、圖片等其他欄位；沒有類型時不出現這個 key（✅）
8. 練習畫面標籤只從 `cue` 讀；題目語音（`promptTexts`、`prefetchSpeech`）不含類型（✅ 原始碼檢查＋既有 `promptAudioPartnerOnly` 測試）
9. 自動模式「換一組題目」不會拿到快取的同一份題目（✅ 行為測試）
10. 舊句子（沒有 `partnerLineType`、`cueVersion` 2）照常顯示與練習，不觸發重新產生（✅）
11. 「你想說」中文意思、英文改寫、評分、熟練度完全不變（✅ 既有測試全數通過，不修改舊斷言）
12. 👀 新造 10 句：實際回報的類型至少 4 種、問句不超過 3 句，每句接得自然、沒有念出答案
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
- 2026-12-21：建立規劃文件
