# 規劃：語言模型複習自動練習＋萃取新增諺語＋語組改為造句時選用

- **級別**：大（新增 AI 提示詞規則與新的資料欄位／類別；涉及萃取、造句檢查、複習三個流程）
- **PR**：#54
- **狀態**：已核准（擁有者 2026-11-28）；① 諺語已 Merge（PR #54）；② 語組選用已 Merge（PR #55）；③ 自動練習已上線（PR #56；運作漏洞修正見 auto-review-fixes.md）

## 目標
1. **語言模型複習自動練習**（像影子跟讀的自動跟讀）：自動出題 → 錄音 → 評分 → 播正確答案與自己的錄音 → 倒數 → 下一句，直到按停止
   - 第一層：今日複習裡**每張卡片**（一般複習的「句型＋組」、維持複習的 3 句）都有「自動・順序」「自動・隨機」
   - 第二層：今日複習**全部需要練習的句子**（一般複習＋維持複習）「全部自動・順序」「全部自動・隨機」
2. **萃取新增第四類「諺語」**（proverb）：跟結構句型、片語一樣可造 10 組 × 10 句
3. **語組不再單獨造句**：造結構句型／片語／諺語的句子時，可以從語組庫挑一個語組用進去，AI 檢查確認有用到

## 背景與使用情境（擁有者 2026-11-28）
- 擁有者原話：「語言模型複習要增加自動播放功能，其中有兩個層次：第一層：某個句型（或片語或諺語）的十個句型的自動順序播放和自動隨機播放；第二層：語言模型複習全部句子自動順序播放和自動隨機播放。萃取增加：諺語。語組造句改成應用在結構句型、片語、諺語的句子上」
- 擁有者已回答的釐清問題：
  - 自動播放＝**自動練習**（像自動跟讀，照常加熟練度），不是只聽
  - 第二層範圍＝**今天需要練習的句子**，**包含維持複習**
  - 題目語音（對方的話）**播完馬上開始錄音**（錄音中 5 秒內開口、開口後安靜 2.5 秒算講完，沿用現有規則）
  - 第一層入口：**一般複習＋維持複習的每張卡片**
  - 諺語：**新增第四類、可造句**；**只從教材萃取**（不做手動新增）
  - 語組：**不再自己造句**；**造句時從語組庫挑**（選用）；選了但 AI 檢查發現沒用到或用錯 → **不能存**，要改句子或取消選擇
  - 擁有者表示**目前沒有造過語組句子**
- 相關的既有決定：題目只念「對方的話」，「你想說／你想表達」直接顯示（PR #53）；評分錯 1 個字以內算通過，3 個字以內要全對；維持複習 3 句中 2 句通過

## 相關檔案
- `src/components/TodayReviewView.tsx`
- `src/components/PatternPracticeSessionView.tsx`
- `src/components/LanguageModelPracticeView.tsx`
- `src/components/LanguageModelListView.tsx`
- `netlify/shared/prompts.ts`
- `netlify/functions/ai-text.ts`
- `src/types.ts`
- `src/utils/autoShadowing.ts`
- `src/utils/maintenanceLogic.ts`
- `src/utils/silenceDetection.ts`

## 現況（對照程式）
- 今日複習（`TodayReviewView`）：維持複習卡片（每個精熟句型抽 3 句）＋一般複習卡片（依「句型＋組」分組，只列 `nextAvailableAt` 已到的句子）；按卡片後建立 `sessionQueue`，逐句用 `PatternPracticeSessionView` 練習，`onNext` 換下一句；維持複習用 `maintenanceScoresRef` 記每句是否通過，整個佇列做完才結算
- 練習畫面（`PatternPracticeSessionView`）：題目準備好時自動播「對方的話」（iPhone 第一次可能被擋）；按錄音 → 5 秒內開口、安靜 2.5 秒停止（`silenceDetection.ts`）→ 評分 → 先播正確答案再播自己的錄音；題目還沒產生（`needsNewCue`）時會自動產生
- 萃取：`buildExtractFromSentencePrompt`／段落萃取只有三類；`normalizeExtractedPatterns` 只收三類；`isAcceptablePatternText` 會擋掉固定字超過 6 個的項目（長諺語會被擋）
- 造句檢查：`buildCheckSentencePrompt(patternText, userSentence)`；`LanguageModelPracticeView` 呼叫 `checkSentenceQuality`
- 類別：`PatternCategory = 'structural' | 'phrase' | 'collocation'`；句型庫篩選、標籤對照散在 `LanguageModelListView`、`LanguageModelDetailView`、`PatternQuickCard`、`ExtractPreviewDialog`、`LanguageModelMode`
- 自動跟讀（PR #50／#52）的流程控制可參考：`src/utils/autoShadowing.ts`（世代、每次作答最多前進一次、停止各階段、沒有聲音、麥克風失敗、Wake Lock、摘要）

## 做法（草案，待委員會評估）

### A. 自動練習
- **流程控制**：新增純函式模組 `src/utils/autoReview.ts`（比照 `autoShadowing.ts`）：佇列、世代、每次作答最多前進一次、停止原因、摘要
- **建立佇列**：
  - 第一層：該卡片的句子（一般複習＝該句型該組今天到期的句子；維持複習＝那 3 句）
  - 第二層：畫面順序（維持複習卡片在前，再一般複習卡片），卡片內依句子順序
  - 隨機：開始時洗牌一次（不重複）；順序／隨機都在開始時固定成快照
- **每一句**：
  1. 題目還沒產生 → 自動產生並等待（最多 30 秒）；失敗 → 略過，摘要列出「題目產生失敗」
  2. 播「對方的話」（沒有語音或播放失敗 → 等 1 秒）
  3. 播完**馬上開始錄音**（沿用 5 秒開口、2.5 秒靜音規則）
  4. 沒有聲音（5 秒內沒開口）→ 不送評分，顯示「沒有偵測到聲音」；**連續 2 句**就停止
  5. 評分 → 照常寫熟練度與間隔 → 播正確答案 → 播自己的錄音 → **倒數 5 秒**（「立即下一句」「停止」）→ 下一句
  6. 沒通過照樣進下一句，摘要列出
- **自動模式不顯示提示按鈕**（看提示會讓這次不加熟練度）
- **維持複習**：某個維持句型的 3 句都做完才結算（沿用 `computeMaintenanceOutcome`）；中途停止 → 那個句型照現有「沒做完」處理，不結算
- **停止與中斷**（比照自動跟讀）：停止鈕；鎖屏／切 App（`visibilitychange`＋`pagehide`）；返回；麥克風中斷 →「點一下繼續」；錄音中停止不評分；評分中停止照常存檔但不前進
- **Wake Lock**：自動期間不讓螢幕鎖定
- **iPhone 自動播放**：點「自動」那一下解鎖題目語音、錄音播放器與麥克風；之後換句沿用同一組播放器（`PatternPracticeSessionView` 不可因換句重新掛載，否則播放器要重新解鎖）
- **結束摘要**：練習句數、通過句數、平均總分、熟練度增加句數、沒有聲音句數、題目產生失敗句數、維持複習結算結果、沒通過清單

### B. 諺語（proverb）
- `PatternCategory` 新增 `'proverb'`（舊資料不受影響）；所有標籤對照與篩選加上「諺語」
- 萃取提示詞（單句、段落）：新增第四類定義——**廣為流傳、有比喻或勸誡意義的完整諺語**（例：The early bird catches the worm）；**慣用語（break the ice）仍歸片語**；沒有就不要硬找
- `normalizeExtractedPatterns`、萃取複審：接受 `proverb`；`isAcceptablePatternText` 對諺語不套用「固定字最多 6 個」的限制（改成合理上限，例如 15 個字）
- 造句檢查：諺語可以整句引用（例：As they say, the early bird catches the worm.）或常見變體；AI 要確認用法正確
- 練習題目：`meaningEn` 不可直接用諺語（沿用「不可使用句型」規則）
- 重逢比對（`detect-sightings`）照常（不分類別）

### C. 語組改為造句時選用
- 語組（`collocation`）**不開造句**：句型詳情不顯示造句區，改顯示「語組不單獨造句，造其他句型的句子時可以選用」；萃取、瀏覽照舊
- 結構句型／片語／諺語造句時：可選一個語組（從自己的語組庫搜尋）
  - 造句檢查多傳語組文字，AI 回傳 `collocationUsed`（有沒有用到、用得對不對）；沒用到或用錯 → 不能存，顯示原因與建議改法（建議改法必須同時保留句型與語組）
  - 句子新增選填欄位：`collocationId`、`collocationText`（快照，語組被刪也看得到）
- 語組詳情顯示「被用在哪些句子」
- 舊資料：擁有者表示沒有語組句子；程式仍能讀取（若有舊語組句子，照常顯示與複習，只是不能新增）

## 驗收條件（草案）
1. ✅ 第一層／第二層、順序／隨機的佇列內容與順序正確（含維持複習、只含到期句子、隨機不重複）
2. ✅ 每次作答最多前進一次；停止各階段處理正確；沒有聲音連續 2 句停止；題目產生失敗略過
3. ✅ 維持複習 3 句都做完才結算；中途停止不結算
4. ✅ 自動模式不顯示提示
5. ✅ 萃取接受 `proverb`；長諺語不被固定字上限擋掉；三類行為不變
6. ✅ 語組不顯示造句；造句選語組時 AI 回 `collocationUsed=false` 不能存
7. ✅ 舊資料（沒有 proverb、沒有 collocationId）照常讀取
8. 👀 iPhone：自動練習連續 10 句，題目語音、錄音、答案、自己的錄音都正常；鎖屏停止
9. 👀 萃取一句含諺語的教材句子，出現「諺語」
10. 👀 造句時選語組，沒用到時不能存

## 委員會第一輪＋Codex 整合（2026-11-28，待擁有者決定）
成員：Gemini 3.8 Flash、Nemotron、DeepSeek、Grok 有回覆；Poolside 失敗。Codex：2 項 P1（🔴）、5 項 P2（🟠）。

### 已對照程式確認的關鍵問題（全部要修進做法）
1. 🔴 **卡片入口第一句無法解鎖播放器**（Codex、DeepSeek、Grok）：按卡片時 `PatternPracticeSessionView` 還沒掛載，兩個 `<audio>` 在子元件內（630–633 行），點擊當下解鎖不到 → 第一句題目在 iPhone 會被擋
2. 🔴 **跨句型句子 ID 會撞**（Codex、Grok）：句子 ID 是 `p_${groupIndex}_${i}`（`LanguageModelPracticeView.tsx:209`），`maintenanceScoresRef`、`sessionAfter`、`onScored` 只用 sentenceId；第二層混合佇列 A 句型會覆蓋 B → 一律改用 `patternId::sentenceId`
3. 🟠 **維持複習結算只支援一張卡**（Codex、Grok、DeepSeek）：現在 `sessionQueue` 結束才 `finishMaintenance`；`computeMaintenanceOutcome` 只看傳入的 results，**少一句也會結算**（2 句通過＋1 句缺席＝通過）→ 每張維持卡分桶記錄，三句都有結果才結算，缺任一句（沒聲音、出題失敗、評分失敗）＝沒做完
4. 🟠 **完成訊號**（Codex）：`onScored` 在熟練度交易前就發出（421 行），`onMasteryUpdated` 只在通過且寫入成功時發出（448 行）→ 新增「作答完成」事件（通過與否、交易結果、增量），交易完成才可倒數
5. 🟠 **晚到的題目覆蓋新句**（Codex）：`generatePrompts` 成功回呼直接 `setGeneratedCue`（236–247 行）沒核對是哪一句 → 回呼核對句子鍵與世代
6. 🟠 **沒開口仍送評分**（Grok）：`onstop` 一律 `runScoring` → 自動模式沒開口改走「沒有聲音」
7. 🟠 **題目會播兩次**（Grok）：`promptKey` effect 在 idle 自動播 → 自動模式關掉，改由流程控制播完才錄音
8. 🟠 **諺語會被原形化與複審刪除**（Codex、Grok）：`EXTRACTION_RULES`「動詞用原形」「不要整段照抄」（176、173 行）與複審第 1 項（302 行）會把 The early bird catches the worm 改成 catch 或刪掉 → 諺語保留公認完整措辭，萃取與複審同一套定義
9. 🟠 **語組檢查可以被繞過**（Codex、Grok）：`checkSentence` 回應是白名單（`ai-text.ts`），`handleAddSeed`（示範例句加入）是第二條存檔路徑 → 有選語組時只有 `collocationUsed === true` 才可存，缺欄位／錯型別／API 失敗都不可；換語組或取消時作廢舊檢查；兩條路徑共用 `canSaveSentence`
10. 🟡 草案寫錯：只有「看單字提示」會讓這次不加熟練度，「看提示」不會（`canAccumulateWithHint`）→ 自動模式仍全部隱藏提示類按鈕（理由改為「自動模式沒有手動操作」）
11. 🟡 「畫面順序」在寬螢幕不成立（維持複習在側欄）→ 佇列依資料順序：維持卡在前、一般卡在後
12. 🟡 練當前句時先產生下一句的題目（Grok），減少等待
13. 🟡 答案語音、自己的錄音播放失敗或不結束 → 保險計時（比照自動跟讀）

### 委員會建議、Claude 採納
- 流程控制新寫 `src/utils/autoReview.ts`（不可直接用 `createAutoSession`：它會略過已精熟，維持句全是 1000）
- `PatternPracticeSessionView` 加 `mode: 'auto'` 與回呼；手動流程不變；不可加會隨換句改變的 `key`
- 洗牌用 Fisher–Yates，可注入亂數供測試
- 佇列開始時固定快照，之後 Firestore 更新不改這次佇列
- `normalizeExtractedPatterns` 只收精確的 `'proverb'`；`isAcceptablePatternText` 諺語改用英文單字上限 25，不套用固定字 6 與空格規則
- 造句檢查與示範例句提示詞傳 `category`；諺語允許整句引用與常見變體；`buildPracticeCuePrompt` 的 `meaningEn` 不可用諺語原文（保留）
- 語組「被用在哪些句子」：用已載入的句型清單過濾，不加索引、不改舊資料；語組被刪後句子顯示快照文字
- Firestore 規則不在 repo：若規則限制 `category` 值，寫入諺語會失敗 → 列 👀 預覽網站實測

### 駁回的意見
- 諺語只造 1 組 10 句（Gemini）：擁有者已決定「跟結構句型、片語一樣 10 組 × 10 句」
- 每次打字即時查 Firestore 找語組（Nemotron 方案 A）：句型清單已在畫面上，前端過濾即可
- 自動模式「題目產生失敗」也停止整場（無人）：擁有者規劃為略過

## 需要擁有者決定的問題（委員會後整理）
見 PR #54 規劃報告（2026-11-28）

## 不要做的事
- 不改評分標準、熟練度、間隔複習規則、維持複習的通過條件
- 不改既有資料（不轉換舊語組、不刪資料）
- 不做手動新增諺語

## 資料相容與備份
- 新程式能讀舊格式：是（新類別與新欄位都是新增、選填）
- 是否改寫既有資料：否
- Merge 前備份：不需要（不改寫既有資料）；Firestore 規則若有驗證類別值，需確認（規則不在 repo）

## 新增套件
無

## 決策紀錄
- 2026-11-28 擁有者決定（委員會後）：
  1. 卡片按「自動」先進入自動練習畫面，再按一次「開始」（iPhone 在這一下解鎖播放器與麥克風）
  2. 第二層「全部自動・隨機」：**全部打散**（維持句與一般句一起洗牌）；每張維持卡分桶記錄，3 句都有結果才結算
  3. 評分失敗：自動重試 1 次，仍失敗就略過，摘要列出；維持句評分失敗＝那張維持卡沒做完、不結算
  4. 維持卡 3 句都有結果後，即使在倒數中按停止也要結算
  5. 分三個 PR 依序做：① 諺語 → ② 語組選用 → ③ 自動練習
  6. 諺語存成公認的完整說法；只有明確在引用諺語才萃取，單獨的 early bird 之類歸片語
- 2026-11-28 擁有者回答釐清問題（見「背景與使用情境」）

## 進度紀錄
- 2026-11-28 建立規劃草案，送委員會第一輪
- 2026-11-28 委員會＋Codex 回覆，整合完成；擁有者回答 6 個決策問題
- 2026-11-28 擁有者核准；① 諺語在 PR #54 實作（② 語組、③ 自動練習之後各開 PR，沿用本文件）
- 2026-11-28 ① 驗收測試 `81f286c`；實作 `0da16fd`；check.sh 通過（1285 測試）；verify／guard 通過；Codex、Gemini 審查皆無意見。下一步：擁有者試用 Merge 後，從最新 main 開 ② 語組選用
- 2026-11-28 擁有者 Merge PR #54。② 驗收測試 `be5a8d1`（`tests/collocationPick.test.ts`）。為了不改 ① 的驗收測試（它固定了 `checkSentenceQuality` 與 `buildCheckSentencePrompt` 的呼叫形式），語組檢查另開 `checkSentenceWithCollocation`，提示詞用 `buildCollocationCheckAddon` 接在原提示詞後面；語組詳情的「被用在哪些句子」打開時讀一次全部句型（詳情頁沒有已載入的清單）
- 2026-11-28 ② 實作 `cd9a2c4`；審查第 1 輪 Codex 1 項（沒選語組 undefined／null）→ 修正 `403ba29`＋補測試；第 2 輪 Codex、Gemini 無意見。下一步：擁有者試用 Merge 後，從最新 main 開 ③ 自動練習
- 2026-11-29 擁有者 Merge PR #55。③ 驗收測試 `75510b4`（`tests/autoReview.test.ts`）。實作：
  - 流程控制 `src/utils/autoReview.ts`（佇列快照、Fisher–Yates、作答編號 token、每個編號最多前進一次、停止後晚到結果仍計入、繼續從沒有結果的句子接著做、維持卡分桶 `maintenanceSettlement`）
  - `PatternPracticeSessionView` 加 `auto`（AutoReviewBridge）：開始畫面在練習畫面內（這一下解鎖兩個播放器與麥克風）、題目 → 播對方的話 → 馬上錄音、沒有聲音不送評分、評分失敗自動重試 1 次、交易完成才回報、保險計時；手動流程不變
  - `TodayReviewView`：每張卡「自動・順序／隨機」、標題下「全部自動・順序／隨機」、鎖屏／切 App 停止、Wake Lock、預先產生下一句題目（練習畫面取用，不重複呼叫 AI）、結果視窗（含維持複習結算、沒通過清單、繼續）
  - 自查修正：題目自動產生原本只用 sentenceId 判斷（跨句型 p_0_0 會被略過）→ 改 patternId::sentenceId；開始時靜音解鎖的 pause 可能停掉第一題 → 等解鎖結束再播
  - 為了不改 PR #53 的驗收測試：預先產生語音改用 `prefetchSentenceSpeech`（只含對方的話與原句）；語音失敗時顯示對方的話改用 effect 設定 showEnText
- 2026-11-29 ③ 實作 `26daf79`；審查第 1 輪 Codex 2 項（🔴 跨場次晚到評分、🟠 上一句產生中擋住新句）→ 修正 `1cb48bf`＋`tests/autoReviewRound1.test.ts`；第 2 輪 Codex、Gemini 無意見。三個 PR 全部完成；下一步：擁有者 iPhone 試用、Merge；更新 Project 規格補充
- 2026-12-05 擁有者改規格：隨機模式維持卡 3 句連在一起（卡內打亂），取代「全部打散」（見 auto-review-fixes.md 決策紀錄）
