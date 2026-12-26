# AI 協作經驗紀錄

Claude 每完成一個功能就更新這份文件；開工前先讀。累積約 5 個功能後，依「委員表現」調整委員名單。

## 專案地雷
<!-- 容易出錯的地方、隱藏的相依關係、環境差異 -->
- 預覽網站（Netlify deploy preview）連的是**正式 Firebase**（`src/firebase.ts` 寫死專案），試用一律用測試帳號
- 預覽網站的 Netlify functions 使用正式的 Gemini／OpenAI 金鑰，試用會產生 API 費用
- 預覽網站**無法用 Google 登入**（2026-10-30 起取代 GitHub 登入；每個 PR 網址不同，不在 Firebase 授權網域）；手動試用一律用 **Email 測試帳號**
- Firebase 專案 `huanux-english` 的帳號系統與 CasHu（Google 登入、另一個具名 Firestore 資料庫）共用：未驗證的 Gmail 帳號第一次用 Google 登入時，Firebase 會**移除原本的密碼登入**（UID 不變、資料還在），用「忘記密碼？」或主控台重設密碼即可恢復（2026-10-30 擁有者遇到）
- push 後幾秒內就轉正式審查，PR 驗證與防作弊檢查可能都變成 skipped；`gh_ai.py wait` 會自動偵測並關閉再重開 PR 重新觸發
- Gemini Flash 免費版經常 HTTP 503（過載，PR #2、#4 都發生）；委員會與 Gemini 審查會自動重試，仍失敗時依序改用其他 Gemini 模型（可用 variable `AI_GEMINI_FALLBACK` 調整），審查最後才改用 DeepSeek
- 2026-10-27 起 Gemini 指定 `gemini-3.8-flash`（免費版最新 Flash），不用 `gemini-flash-latest` 別名（依 Google 更新紀錄，別名當時指向 3.5 Flash，該模型 10/8 起被導向 3.6 Flash）；回覆會附上 Google 回報的實際模型。Pro／Argon 只能付費
- Gemini 免費版（Default Gemini Project）額度：3.8 Flash 每分鐘 5 次、每日很少（2026-10-27 兩次審查加重試就用滿）；3.5 Flash Lite 每分鐘 15 次。Gemini 429 不重試、直接換 Flash Lite。付費專案 huanux-paid（Tier 1）有 Gemini 4 Argon／3.8 Flash 大額度，需要時可改用該專案的金鑰
- main 已設保護規則（必須透過 PR）：2026-10-27 有工作階段在 repo 剛加入、尚未讀到 CLAUDE.md 時直接推送到 main（ceb931e）
- Codex 審查偶爾卡在「Running」超過 30 分鐘（PR #3）；超過 15 分鐘就推送新版本或再留言 `@codex review` 一次
- 只改 `docs/` 的推送不會重建預覽網站（`netlify.toml`），所以預覽網址可能停在上一個程式版本，這是正常的
- 2026-10-27 起 Tailwind 為 v4 建置（`src/styles/app.css`），不再用 CDN。v4 與舊 v3 同名但大小不同：`shadow-sm`、`blur-sm`、`backdrop-blur-sm`、`outline-none` 要用 `-xs`／`outline-hidden`；`flex-shrink-*`、`flex-grow-*` 已移除（改 `shrink-*`、`grow-*`）。官方 `@tailwindcss/upgrade` 在沒有 v3 設定檔時不會做這些改名，要自己處理並對照 build 出來的 CSS
- `indigo`／`slate` 色階已改成 A「靜讀」的玉綠／帶綠中性灰（靜態、不隨深色模式變），新程式優先用語意色 `bg-ground`、`text-ink`、`bg-accent` 等
- `ShadowingPracticeView` 的「Cleanup on unmount」effect 依賴 `recordedBlobUrl`，**每次錄音結束都會重跑**，不是只在離開時跑；要在離開時才做的事（例如換句計數）必須放在 `[]` 依賴的 effect
- 會讓使用者在非同步流程中途換畫面的功能（例如跳句），要逐一檢查每個 `await`（`getUserMedia`、`audioCtx.resume`、轉錄、寫入）回來後是否已過期
- 畫面自檢可用本機假資料預覽：另建 vite 設定，把 `../firebase`、`firebase/firestore`、`firebase/storage`、`services/gemini` 換成模擬模組，Chromium 加 `--use-fake-device-for-media-stream` 可跑完整錄音流程；Tailwind 要用 `@source` 指到 repo 的 `src`
- 本機 build 沒有 `GEMINI_API_KEY` 時整頁空白（Gemini SDK 載入時就拋錯），本機截圖要用 `GEMINI_API_KEY=placeholder… npx vite build`；沙盒連不到 Google Fonts 與 Firebase，截圖會是備援字體＋未登入畫面

- 桌機驗收不能只看 1280px：App 有 232px 側欄，1024px 時三欄卡片內寬只剩約 165px（PR #12 按鈕溢出）。窄卡片內的排版用 container query（`@container`＋`@[16rem]:flex-row`），不要只靠視窗斷點
- 匯入頁、複述頁都是「頁面內」捲動容器：新內容出現在下方（解析結果、複述回饋）時使用者看不到，要 `scrollIntoView`；切換到另一個畫面（進入校對）時要把捲動位置歸零
- 本機假資料預覽要模擬匯入流程時，`doc()` 模擬必須回傳 `id`，否則存檔會走到沒有 materialId 的舊分支，看起來像程式錯誤

- 熟練度寫入用 `updatePatternSentences`（Firestore 交易）：更新函式可能重試，外部變數要在函式開頭清空，並以回傳值（null＝沒寫入）判斷是否真的提交（PR #13）
- 「練習後」的畫面不要只靠 `onSnapshot` 的最新資料：監聽可能晚到，完成畫面會先顯示 +0。練習期間自己記一份「真的寫入的結果」（PR #13 的 `onMasteryUpdated`）
- 同一個元件放在不同寬度的頁面（例如練習畫面同時出現在 1200px 與 768px 的頁面）時，雙欄用 container query（`@container`＋`@[60rem]:`），不要用 `lg:`
- 本機假資料預覽要測寫入流程時，Firestore 模擬要支援 `runTransaction` 的 `get`／`update` 並重新通知監聽；錄音用 `--use-file-for-fake-audio-capture=<靜音 wav>`，靜音偵測才會自動停止
- `Button` 元件的基本 class 有 `inline-flex`，直接加 `hidden lg:inline-flex` 不會隱藏（PR #14 手機出現兩個刪除鈕）；要在外面包 `<span className="hidden lg:block">`
- React 19＋TS：檔案內的區域函式元件被傳 `key` 會型別錯誤，宣告成 `React.FC<Props>`
- iPhone／iPad 的 `audio.volume` 唯讀（設了讀回仍是 1）；要調音量只能走 Web Audio，而跨網域音檔（Firebase Storage）接 Web Audio 需要 CORS，沒有時依規範輸出靜音且元素拆不回來。2026-10-28 擁有者決定先不設 Storage CORS（PR #20）
- 跟讀是「邊播原音邊錄音」：手機沒戴耳機時原音進麥克風、回音消除會連人聲一起壓 → 辨識差。語言模型複習錄音時不播聲音，所以辨識好（兩邊用同一套轉錄）
- 語言模型複習舊版從按下錄音就算 1.5 秒靜音：回想句子或中途停頓會被切斷 → 開口前 5 秒、開口後 2.5 秒（PR #22）；評分時長仍用「最後出聲 + 1.5 秒」，避免同樣的朗讀分數變低
- Whisper 帶 prompt（參考原句）在長句（約 20 秒）會吐出與錄音無關的幻覺句（2026-11-07：「In the following video, we will discuss…」→ 內容 2 分）。帶原句的結果一定要跟不帶原句的結果雙向比對（多補字、少很多字、與原句重疊更少），只有帶原句成功時要檢查與原句的重疊（PR #33）
- 播放一句只靠 `timeupdate` 判斷句尾會多播：Chromium 實測 36～187ms（所有瀏覽器約每 250ms 觸發一次）。一律用 `src/utils/segmentEnd.ts` 的 `watchSegmentEnd`（PR #35）；新增的 Hooks 要放在元件所有提早 `return` 之前（教材詳情頁有 `if (!material) return`）
- 教材的 `sentences` 是整個陣列寫回：任何寫入都要用交易讀最新陣列、只改那一句；用畫面上的舊陣列 `updateDoc` 會蓋掉別處同時做的修改（PR #36 跟讀熟練度改交易）
- 校對畫面拆句時不可把整句翻譯複製給兩半；合併時任一半還沒補翻譯就要清空並要求補齊；捨棄確認區的「確定存檔」也要再檢查一次（PR #36）
- 後端用使用者 ID Token 寫 Firestore REST 時，**不可用 `beginTransaction`（正式環境回 403 PERMISSION_DENIED）**，改用 `netlify/shared/firestoreRest.ts` 的 `runOptimistic`：讀取記下 `updateTime`、寫入以它為前置條件、多筆用一次 `commit`（批次寫入可用）。需要「舊執行不可再寫入」時，用 `saveAttempt`＋`leaseId` 每次重讀確認（PR #37、#40）
- 假的 Firestore 測不到權限問題：用到新的 Firestore REST 端點時，要在預覽網站實際跑一次才算驗證；背景函式的錯誤要寫回文件（`saveDiag`）才看得到（PR #39）
- 同一元件顯示不同資料（例如切換校對的教材）時要給 `key`；本專案元件型別不接受直接傳 `key`，用 `React.Fragment key` 包起來（PR #37）
- 委員會針對性質詢時，Codex 收到一般 `@codex` 問題會回「需要建立環境」；要把問題寫進規劃文件、推送後用 `@codex review 只需檢查 <舊>..<新>` 才會逐題回答（PR #35）
- 規格附錄 B 列了已放棄的做法但沒記原因（`word` 顆粒度、`findPreciseBoundary`、緩衝）；2026-11-08 擁有者同意 `word` 顆粒度只做離線對照
- 跟讀改成先錄音、錄音真正開始後 300ms 才播原音；原音在 await 之後才播放，iPhone 要在點擊當下先靜音 play/pause 解鎖（PR #22）
- 語音轉文字主力 2026-10-30 起是 Groq `whisper-large-v3`（`netlify/shared/transcribe.ts`）→ OpenAI `whisper-1` → Gemini（只用 Flash，不用 flash-lite）。Netlify 函式整條鏈 9 秒內完成；空字串是合法結果（沒有人聲），與服務失敗分開（PR #23）
- Gemini SDK 的 `response.text` 在沒有文字時是 undefined：要看 `finishReason` 分辨「正常的空白」與「被擋下」（PR #23）
- 驗收測試只比對原始碼字串時，抽掉關鍵的 await 也會通過；時序類需求要抽成函式、用假計時器測行為（PR #22，Codex）
- 播放「一句」的保險計時不要從 play() 起算就硬停：網路緩衝會截斷句尾；到期時看 currentTime 有沒有前進（PR #20）
- 讀取狀態的「已有資料」要看實際筆數：空集合的 snapshot 之後監聽失敗，若當成已有資料就會停在空狀態、沒有重試（PR #16）
- 同一份規格跨 PR 會互相牽動：③a 的測試鎖住了 `WIDE_TABS`，④ 拿掉時要先問擁有者改測試；規劃時就先 `grep tests` 找出會被影響的舊斷言
- 轉場動畫的 `animation-fill-mode` 不要用 `both`／`forwards`：Chrome 會把結束值 `transform: none` 留成 identity matrix，祖先仍是 `position: fixed` 的定位容器；用 `backwards`（PR #18）
- 全域「減少動態」規則只縮短時間不夠，`animation-delay`／`transition-delay` 也要歸零，否則逐列延遲期間元素是透明的（PR #18）
- `onSnapshot` 一定要處理錯誤回呼：Firestore 出錯後會結束該監聽，只印 console 會讓畫面永遠停在「載入中」；文件監聽也要處理 `exists()` 為 false。重試用 `retryKey` 放進 effect 依賴重新訂閱（PR #15）
- 用正則檢查原始碼的驗收測試，`[\s\S]*?` 可能跨到別處的程式而誤判通過；寫完要確認修改前真的會失敗（PR #15 有一條原本誤判通過，推送前已收緊）
- 文案守門測試用正則抓屬性時，`onChange={(e) => …}` 裡的 `=>` 會讓 `[^>]*` 提早結束；className 放在事件屬性前面
- 評分比對的英美拼字對照在 `src/utils/spellingVariants.ts`：只收發音相同的拼法、全部明確列出；不要加 `-our→-or`、`-ise→-ize` 通用規則（會誤改 hour、rise、promise），也不要做「相鄰兩字合併」（now here／nowhere 會被算對）（PR #24）
- 個人頁同步狀態由 `App.tsx` 的 `createConnectionWatcher`（`src/utils/syncStatus.ts`）決定；只偵測網路與恢復連線後的上傳、以及 `syncError`，有網路時單筆寫入被拒絕不會反映在這裡（PR #26）
- `tests/uiCopyBadgesProfile.test.ts` 規定 `animate-pulse` 一定要加 `motion-safe:`（減少動態時不閃）
- 語言模型練習的評分是「一字不差」，所以題目必須足以還原原句：開放式「回答問題」「情境任務」「只看圖」會讓使用者照情境回答反被判錯（2026-10-31 擁有者回報 All that she wrote will be published 的題目變成「一本書」）。新題目（`cueVersion` 2）一律含完整意思，見 `src/utils/practiceCue.ts`（PR #29）
- 檢查「是否直接用了句型」要依序比對句型片段（so ... that ...），不能把佔位拿掉後接成連續字串（PR #29 Codex 抓到）
- iPhone 的 MediaRecorder `start` 事件不代表麥克風已收音：暖機期間錄到的是數位零（約 -90 dBFS，比房間背景還安靜），使用者開頭的字會被吃掉。錄音一律經 `src/utils/micSession.ts`（整頁共用麥克風、`waitForMicLive` 確認收音）；判定收音要求 AudioContext running 且 `currentTime` 前進，暫停時 Analyser 會一直回傳舊資料（PR #30）
- iPhone 麥克風開著時播放可能變小聲或改從聽筒出聲（音訊 session 類別改變）；若實測發生，把 `KEEP_MIC_OPEN` 改成 false（擁有者已同意的備案）
- 錄音轉文字（影子跟讀、語言模型練習）會把原句交給 Whisper（`prompt`），**同時**跑一次不帶原句的；不帶原句那次字數 < 60% 時改用它（防「補了沒念的字」）。Gemini 備援不帶原句（PR #31）
- 語言模型複習的通過判斷一律用 `canAccumulatePattern({ errors, targetCount })`：錯 1 個字以內算通過、原句 3 字以內要全對；不傳 `targetCount` 會被當成要全對（PR #31）
- 影子跟讀的原音語速：每次錄音拍下速度快照（`lastRecordingRef` 的 `speed`），評分（`scoreShadowingAttempt`）、重試評分、聽聽看都讀快照，不讀目前設定；放慢時流暢度用放慢後的原音長度（PR #32）
- iPhone 播放：沙盒只有 Chromium，測不到 WebKit。PR #35 把「未載入就等 loadedmetadata 才設起點」→ iPhone 每句從頭播（PR #42 修）；PR #42 的起點確認「一播放就判斷」又在 iPhone 誤判、中止跟讀，失敗後每次換 `#t=` 重新下載讓情況更糟（PR #43 修：先就位才錄音、位置確實前進才判斷）。**播放時序的修改一律先加診斷紀錄（`playbackTrace`），推測的原因不能當成已證實**（Codex）；不要在非同步流程中換 `src`

- **iPhone（WebKit）跳轉中呼叫 `pause()` 會讓播放器回到 0 秒並宣告 ended**，之後跳轉都落在 0、按播放從頭播（PR #45，擁有者貼回的診斷紀錄證實）。規則：不要在 `seeking` 時暫停（用 `pauseSafely`）、靜音解鎖不跳位置；PR #35～#43 的推測都沒抓到這點，直到加了 `playbackTrace` 才找到
- **OpenAI whisper-1 只要求 `timestamp_granularities[]=segment` 時，segment 時間是整數秒**（2026-11-12 診斷：230／230 段）；同時要求 `word` 才有約 0.01 秒精度。匯入時間不準的主因不是切句，是這個參數（PR #48）。改轉錄參數前先用「時間軸診斷」比較原始回應
- 自動跟讀（PR #50）：流程控制在 `src/utils/autoShadowing.ts`（純函式、世代＋作答編號），元件只送事件。**停止錄音一律無條件拿掉 `onstop`**：`MediaRecorder.stop()` 之後、`onstop` 執行前，狀態已是 inactive，只在 `state === 'recording'` 時中止會漏掉已排入佇列的評分（Codex）。準備中取消用 `startCancelRef`，不可遞增 `scoringTokenRef`（評分中停止時結果要照常顯示）
- 句子解析（PR #51）：Netlify 同步函式上限目前是 60 秒（官方文件），不是 10 秒；`callGeminiFreeThenPaid` 原本沒有整體截止時間，長任務要傳 `deadline`。AI 不可回傳原句文字（意群只回切點編號、從原句切）。React StrictMode 下 `useEffect(() => () => { ref = false })` 會讓旗標永遠是 false：初始化時要設回 true（Codex）。會因錄音而卸載的面板，進行中的請求與未存結果要放在服務層（Codex）
- 漏洞修正（PR #52）：AI 回應「HTTP 200 但截斷或格式壞掉」也要走備援（`callQualityTextTimed` 的 `validate`；Groq 看 `finish_reason`）。讀出存檔一律先整理格式（App 沒有 ErrorBoundary，壞資料會白屏）。原句切片類資料不可逐段截斷。錄音中麥克風音軌 `ended` 會讓 MediaRecorder 正常 stop：要另外偵測、不評分（Codex）。前端長請求要有截止時間，清 inflight 時確認仍是同一個請求
- 諺語（PR #54）：新增句型類別要同時改 `PatternCategory`、四個元件的類別標籤、篩選清單、`netlify/shared/extractNormalize.ts` 的 `PATTERN_CATEGORIES`（萃取與萃取審查共用）。萃取規則（原形、不整句照抄、最多 6 個固定字）都是為片語與句型設計的，整句類別要明確寫例外；造句檢查提示詞只在 proverb 時多加規則，其他類別輸出不可變。Firestore 規則不在 repo，新類別值要在預覽網站實測能存
- 語組選用（PR #55）：「沒選」的值要統一成 `null`：`ref.current?.id` 沒選時是 `undefined`，跟存下的 `null` 比較永遠不相等（Codex 抓到，示範例句的檢查結果會被清掉）→ 用 `collocationIdOf()`。舊 PR 的驗收測試固定了函式呼叫形式時，新功能另開函式（`checkSentenceWithCollocation`、提示詞附加段），不要改舊測試
- 自動練習（PR #56）：句子 id `p_<組>_<i>` 跨句型會重複，凡是「這一句」的判斷（題目自動產生、產生中、晚到結果、維持分桶）一律用 `patternId::sentenceId`。作答編號要跨場次唯一（`s<N>:…`），事件依編號找回原場次的控制器，否則停止→新的一場時，舊的評分會流進新場次（Codex 🔴）。「產生中」不可用元件層級的 `promptStatus` 擋，換句當次 render 還是上一句的狀態（Codex）。iPhone 解鎖用的靜音播放，它的 pause 會停掉緊接著播的題目 → 等解鎖結束再播。舊 PR 測試固定了 `prefetchSpeech(` 呼叫數與 `showEnText || scored ?` 字樣：新功能改用 helper 與 effect，不改舊測試
- 萃取比對類別（PR #58）：`classifyPatterns` 原本只送 text／meaningZh，AI 不知道類別 → 諺語可能被判成它裡面那個片語的重複。修正要涵蓋**所有**會把關係改成 duplicate 的地方：後端 AI 結果（`enforceCategoryRelations`）之外，`patternSave` 的「同一句重新萃取、同來源變體＝重複」也要套例外（Codex 抓到）。送給後端的選填欄位要先過濾成已知值，否則舊資料一筆怪值就讓整個比對 400、退化成全部不比對
- 自動練習修正（PR #60）：
  - 自動模式（沒有點擊）一定要有麥克風三道保護：每句前 AudioContext 恢復檢查、收音確認逾時就停、錄音中音軌 ended／mute 或 AudioContext 被暫停就停；否則被 Siri、來電打斷會被誤報成「連續沒聲音」。「時間有前進」不代表有收音，要再取樣確認不是數位零
  - 熟練度交易重試：寫入時沒有新的 `nextAvailableAt` 會保留舊值，判斷「第一次已提交」要比對實際寫入的值，不是計算結果（第 2 輪子代理抓到的 🔴）
  - 手動模式收音逾時照常錄音（擁有者決定），任何新的 AudioContext 檢查都要先想手動模式會不會被誤判
  - 「繼續」的入口數字要和 resume 的規則同一份（`resumableCount`），不要在畫面另外算
  - 程式審查子代理首次使用：第 1 輪 3 個找到 9 條 🟡＋1 🟠（與 Codex 重疊）；第 2 輪 1 個只看新修改找到 🔴，Codex 沒抓到
- 影子跟讀熟練度（PR #62）：滿分常數 `MASTERY_MAX`（`materialProgress.ts`）是跟讀、教材進度、自動跟讀「已精熟略過」共用的；語言模型的 1000 是另一套寫死的值，不要混用。降低上限時，舊資料超過新上限不改寫（`nextShadowingMastery` 維持原值），畫面用 `displayShadowingMastery` 封頂
- GitHub（2026-12-02 起）：公開 repo 預設封鎖 `pull_request_target`。防作弊檢查、規劃委員會靠 repo「Settings → Actions → Policies」的政策「允許 AI 工作流程」（只放行 `ai-guard.yml`、`ai-council.yml` 的 `pull_request_target`）。看到 Startup failure 先檢查這條政策
- 提示詞依設定分版本時，先把**修改前的提示詞原文**存成 fixture（`tests/fixtures/learnerLevelB2.json`），再逐函式寫明允許的差異；快照只比「基礎提示詞」時，接在後面的附加段要另外檢查它有沒有改變原本行為（PR #64：造句附加段一度把「句子正確就不給建議」寫進去，會取消原本的用字／時態／語域建議，快照抓不到，靠子代理發現）
- 提示詞裡「值得萃取」的通用例子會跟「某程度已經會」的例子打架（make a mistake、run out of）；程度化時要檢查同一份提示詞裡例子有沒有互相矛盾
- 委員會成員 `openrouter:poolside/laguna-s-2.1:free` 已下架（2026-12-06 回 404），名單要換人

- 寫回 Firestore 的累加值（熟練度等）要在**交易內以最新值計算**，不可用畫面上的 props：畫面還沒收到上一次的更新就再寫一次，會蓋掉上一次加的分數（PR #66，跟讀「再念一次」）

- 背景函式＋共用 Firestore 文件（例如每日用量）：多份工作同時寫，要「交易內重讀最新值＋加自己的增量」再整份取代；不可把記憶體裡的總數直接寫回（PR #67）
- REST `updateMask` 的欄位名稱含連字號（例如模型名 `gemini-3.6-flash`）要用反引號，否則整筆 commit 被拒；以模型名稱當 key 的文件改用不帶 mask 的整份取代（PR #67）
- 自動續接的「逾時」判斷要把「最近一次開始／續接的時間」也算進去，否則續接後在背景認領前又被判逾時，一直重複續接（PR #67）
- 只比對原始碼字串的測試擋不住行為錯誤（Codex 第 3 輪指出）：重要的修正要有故障注入的行為測試，並暫時拿掉修正確認測試會失敗（PR #67）
- 元件的 state 一開始是 null 時，在 hook 區塊直接讀 `pattern.id` 會讓畫面當掉；沒有渲染測試時要特別注意（PR #67，Gemini 抓到）
- **iPhone 麥克風收音確認（PR #70）**：`AudioContext.currentTime` 在 iPhone 可能每 40～500ms 才跳一次；輪詢比它快時，「沒前進就歸零」會讓收音確認永遠失敗（Codex 以假時鐘證實）。舊樣本要略過、停滯改用新樣本時的「實際時間－音訊時間」漂移判斷。自動模式在原音前等收音時使用者還沒開口，安靜房間只能靠背景聲，不可把「沒超過門檻」直接當成麥克風失效；`usable()` 不可把暫時 muted 當成壞掉而在沒有手勢時重開麥克風
- 語言模型改版第 ①（PR #71）：`updatePatternSentences` 的呼叫端會**原地修改**傳入陣列（`sentences.push`），要比較「修改前後」一定要在 mutate 前另存快照；只比對原始碼字串的測試抓不到這種錯，服務層要用假的 `runTransaction` 實際執行。Firestore 規則不在 repo：新增子集合讀取或新欄位寫入都要在預覽網站實測，清理用途的讀取失敗不可擋住主流程
- 語言模型改版第 ②（PR #72）：`ai-text` 新增 task 一定要同時加進 `ALLOWED_TASKS` 白名單，並補一個經過 handler 入口的測試（只測純函式抓不到，三方審查都抓到）。背景產圖的失敗要依 HTTP 狀態分類：連線／429／5xx 不計次、401／403／404 是設定問題不可永久標 failed；寫回結果不確定（提交後斷線）時，刪檔前要重新讀取確認沒被引用。背景排程要持續小批執行並在登出、換帳號時停止，不能只跑一次
- 語言模型改版第 ③a（PR #73）：句型比對的佔位詞只能用規劃清單（time／place／person／number 是真字，加進去會讓 on time、take place 幾乎什麼都 full）；去 -s／-ed／-ing 的猜測詞幹要排除太短與功能字（used→us、noted→not），但不規則表的原形（went→go）要保留；`'s` 只在後面（跳過副詞）接過去分詞時才當 has；相鄰固定字之間要限制插入字（how did you come ≠ how come）。請子代理寫探針實測比讀程式碼有效得多。`src/` 第一次直接引用 `netlify/shared/`（`patternMatch.ts` 必須保持純函式、不可用 Node API）
- 語言模型改版第 ③b（PR #74）：把一局的流程寫成不碰 DOM 的控制器（`sceneGame.ts`，依賴注入計時、錄音、AI），時序問題才能用假的 deps 寫測試重現。常見地雷：手動按下時開口時限要從按下起算；「語音太慢」計時是準備時間上限，拿到網址就要清掉，不可等播完；不要用 `clearTimers()` 一次清光（會清掉剛排好的下一步）；晚到結果要寫回所屬的那一局；暫停要記住「繼續」該做什麼，已送出判定的輪次不可重答；分頁層級的畫面不要在掛載時就開麥克風
- 語言模型改版第 ④a（PR #75）：兩條路共用同一套判定時，要連「疑似辨識錯誤不判用錯」這類旗標一起傳（只傳 used 會漏掉保護）；提示詞裡同一個詞（「原文」）不可同時指教材和學習者的話；後端改掉 AI 的判定時，AI 原本的說明也要跟著換掉

## 防作弊機制的已知限制（2026-10-25 多輪攻擊測試後）
- 「把斷言改弱」「mock 掉被測程式」「程式偵測測試環境」只能列為 ⚠️ 注意事項，無法自動判定是否作弊，要靠審查者與完成報告說明
- Claude 若繞過 `gh_ai.py` 直接用 `gh api` 留言，留言會被當成擁有者的發言（Claude 使用擁有者帳號）；只能靠規則遵守

## 常見誤判
<!-- 審查者反覆提出、但其實不成立的意見，以及原因 -->
- Gemini 審查偏寬鬆：PR #2 把未達成的驗收條件判為達成、PR #6 漏掉 3 項真問題；以 Codex 與 Claude 實測為準

## 委員表現
<!-- 每個功能一行：功能｜成員｜提出真問題數／誤判數｜備註 -->
| 功能 | 成員 | 真問題 | 誤判 | 備註 |
|---|---|---|---|---|
| 流程修正（PR #3） | Codex | 1 | 0 | 重試總耗時超過 job 上限（🟠）；第一次審查卡住 30 分鐘 |
| 評分正規化修正（PR #6，規劃） | Codex | 3 | 0 | 口頭禪兩邊都有會誤判、數字正則不支援無逗號、可選 and 需編輯距離支援 |
| 評分正規化修正（PR #6，規劃） | Nemotron／DeepSeek／Poolside | 4 | 0 | Unicode 負號、輸入上限、How'd＝did、既有測試相容 |
| 評分正規化修正（PR #6，審查） | Codex | 3 | 0 | 英數混合字放水（🔴）、constructor 撞內建屬性、複合縮寫 |
| 評分正規化修正（PR #6，審查） | Gemini（Flash Lite 備援） | 0 | 0 | 兩輪都說沒問題，漏掉 Codex 抓到的 3 項 |
| UI 改版①（PR #7，規劃） | Codex | 5 | 0 | warn 對比不足、既有色階配對要測、首屏底色與惰性初始化、v4 outline 語意、瀏覽器下限 |
| UI 改版①（PR #7，規劃） | Grok | 6 | 0 | 色階靜態、主題值勿用 JSON 存、桌機頁首去留、viewport-fit、字重、減少動態留載入圖示 |
| UI 改版①（PR #7，規劃） | DeepSeek | 3 | 0 | warn 對比、字重不足、v3/v4 取捨 |
| UI 改版①（PR #7，規劃） | Nemotron／Poolside／Gemini Lite | 2 | 2 | color-scheme、鍵盤操作；誤判：@custom-variant 不支援（Poolside）、要沿用舊 isDarkMode（Gemini） |
| UI 改版①（PR #7，審查） | Codex／Gemini Lite | 0 | 0 | 第 1 輪皆無意見 |
| UI 改版②a（PR #8，規劃） | Codex | 4 | 0 | 評分中跳句覆蓋（🔴）、跳句原音不停、gain 定義錯、按鈕巢狀 |
| UI 改版②a（PR #8，規劃） | Grok | 8 | 0 | 文案變更沒列清單、寬度分層、中文 fallback、舊熟練度來源、RetellSection 雙框、JS 動畫要另判減少動態等 |
| UI 改版②a（PR #8，規劃） | DeepSeek／Nemotron／Poolside／Gemini | 2 | 1 | RetellSection 雙框、色階遺漏；誤判：objectURL 未釋放（Gemini，現行已釋放） |
| UI 改版②a（PR #8，審查） | Codex | 1 | 0 | 等待麥克風權限期間跳句會啟動舊錄音（🔴） |
| UI 改版②a（PR #8，審查） | Gemini Lite | 0 | 0 | 兩輪皆無意見，漏掉 Codex 的 🔴 |
| UI 改版②b（PR #12，規劃） | Codex | 3 | 0 | 舊題庫沒有分析步驟、底部動作列的捲動容器與鍵盤行為、萃取預覽 Esc 有副作用 |
| UI 改版②b（PR #12，規劃） | Grok | 9 | 1 | 校對中隱藏選項卡、沿用原提示文字、實心警告色對比、文案清單補齊等；駁回：改用 fixed（會蓋到分頁列） |
| UI 改版②b（PR #12，規劃） | Gemini／Nemotron／Poolside／DeepSeek | 1 | 1 | 底部動作列要實機驗收；誤判：max-w-3xl 在 RetellView 內（Poolside） |
| UI 改版②b（PR #12，審查） | Codex | 1 | 0 | 1024px 桌機文字卡按鈕溢出（🟠） |
| UI 改版②b（PR #12，審查） | Gemini Lite | 0 | 0 | 兩輪皆無意見，漏掉 Codex 的 🟠 |
| UI 改版③a（PR #13，規劃） | Codex | 4 | 0 | 起始值鍵名不一致（gain 永遠 0）、交易重試殘留 outcome、完成畫面監聽競態、共用元件接線驗收 |
| UI 改版③a（PR #13，規劃） | Grok | 9 | 0 | 金色語意衝突、+0 不顯示、容器斷點 960px、1024px 不硬塞三欄、錄音鈕固定底部、守門補動態句 |
| UI 改版③a（PR #13，規劃） | DeepSeek／Gemini Lite | 3 | 1 | 鍵名轉換、button 內排版、空格與 0 分格要分得出來；誤判：要加頁首標題（DeepSeek，設計稿沒有） |
| UI 改版③a（PR #13，規劃） | Nemotron／Poolside | 0 | 3 | 誤判：SegmentedControl 不存在、熟練度樂觀更新；超出範圍：重試上限 |
| UI 改版③a（PR #13，審查） | Codex／Gemini Lite | 0 | 0 | 第 1 輪皆無意見（規劃階段已處理主要風險） |
| UI 改版③b（PR #14，規劃） | Codex | 2 | 0 | 拿掉暫時寬度會改到 ③a 練習畫面、卡片點擊與鍵盤契約 |
| UI 改版③b（PR #14，規劃） | Grok | 9 | 0 | 共用顯示元件、數字口徑不變、早退畫面要有切換、16px 輸入框、長字換行、速覽卡無障礙、精熟分支換樣式、載入中卡住（另開 PR） |
| UI 改版③b（PR #14，規劃） | DeepSeek／Nemotron／Gemini Lite／Poolside | 3 | 4 | 16px、長字、aria-modal；誤判：token 不存在（Gemini、Poolside）、地圖要橫捲（Gemini）、另掃一次資料（DeepSeek）；超出範圍：hover、重試上限 |
| UI 改版③b（PR #14，審查） | Codex／Gemini Lite | 0 | 0 | 第 1 輪皆無意見 |
| 載入中卡住修正（PR #15，審查） | Codex／Gemini Flash | 0 | 0 | 第 1 輪皆無意見 |
| UI 改版④（PR #16，規劃） | Codex | 1 | 0 | 重試要能驗行為、需允許重建訂閱 |
| UI 改版④（PR #16，規劃） | DeepSeek | 7 | 0 | 提醒色 orange 在禁令內、同步錯誤條 max-w-3xl、側欄 active 深淺色、排序固定語系、換帳號清空、手機不自動聚焦輸入框、列階段不能用 getPatternStage |
| UI 改版④（PR #16，規劃） | Nemotron／Poolside／Gemini Lite | 3 | 3 | ConfirmDialog 是 alertdialog 不能直接套用、motion-safe、左欄 sticky；誤判：App 其他分頁也有舊色（Poolside）、印章放符號、移除閃爍；Grok 本輪未出現 |
| UI 改版④（PR #16，審查） | Codex | 1 | 0 | 空集合後監聽失敗會卡在空狀態（🟠） |
| UI 改版④（PR #16，審查） | Gemini Flash／Lite | 0 | 0 | 兩輪皆無意見，漏掉 Codex 的 🟠 |
| 刪除舊單字庫（PR #17，審查） | Codex／Gemini Lite | 0 | 0 | 第 1 輪皆無意見 |
| UI 改版⑤（PR #18，規劃） | Codex | 2 | 0 | 印章名稱要依實際門檻、減少動態要連延遲歸零 |
| UI 改版⑤（PR #18，規劃） | DeepSeek | 4 | 0 | 逐列延遲上限、數字跑動獨立元件、手機輕壓 transition、fixed 對話框風險 |
| UI 改版⑤（PR #18，規劃） | Nemotron／Gemini Lite／Poolside | 3 | 3 | StrictMode 旗標、空資料、data-card-link；誤判：整組精熟用平均值（Poolside）、要 will-change／分批（Nemotron、Gemini）；Grok 未出現 |
| UI 改版⑤（PR #18，審查） | Codex／Gemini Lite | 0 | 0 | 第 1 輪皆無意見 |
| 跟讀辨識改善（PR #20，規劃） | Codex | 2 | 0 | iOS CORS 退回不能沿用已接 Web Audio 的元素（🔴）、播放流程要有行為測試 |
| 跟讀辨識改善（PR #20，規劃） | Grok／DeepSeek | 9 | 0 | 偵測音量用暫時元素、AudioContext 分開、音量在所有中斷路徑還原、endTime 為 0、對齊基準、aria、localStorage 帶版本、靜音對照 |
| 跟讀辨識改善（PR #20，規劃） | Nemotron／Poolside／Gemini Lite | 2 | 2 | CORS 風險、資源清理；誤判：提醒卡會破壞 iPhone 手勢（Gemini）、不再提醒後隱藏既有提示（Poolside） |
| 跟讀辨識改善（PR #20，審查） | Codex／Gemini Flash | 2 | 0 | 保險計時在緩衝延後時截斷句尾（兩者都抓到）、自動播放被擋仍顯示播放中（Gemini）；第 2 輪 Codex 卡住 18 分鐘，重新留言後完成 |
| 辨識快速修正（PR #22，審查） | Codex | 2 | 0 | 時序驗收只檢查原始碼（🔴，改成行為測試）、靜音等待變長會拉低流暢度 |
| 辨識快速修正（PR #22，審查） | Gemini Flash | 0 | 0 | 兩輪皆無意見，漏掉 Codex 兩項 |
| Groq Whisper（PR #23，規劃） | Codex | 4 | 0 | 備援鏈總時間預算、OpenAI 也要空白防呆、空字串與失敗分開、複述頁接模型 |
| Groq Whisper（PR #23，規劃） | Grok／Gemini／Nemotron | 7 | 2 | Gemini 不用 flash-lite、缺欄位不誤刪、太短不送、413 不重試、64 kbps、日誌不記文字；駁回：whisper-1 改名（Grok）、前端限流（Nemotron） |
| Groq Whisper（PR #23，審查） | Codex | 1 | 0 | Gemini 缺少文字的回應被當成「沒有人聲」 |
| Groq Whisper（PR #23，審查） | Gemini Flash | 0 | 0 | 兩輪皆無意見 |
| 英美拼字（PR #24，規劃） | Codex | 1 | 0 | 通用相鄰字合併會讓 now here／nowhere 算對（🔴） |
| 英美拼字（PR #24，規劃） | Gemini／Nemotron／Poolside／DeepSeek | 5 | 3 | 單字轉換與合寫拆字分開、e-mail 在切字前已被拆開、所有格順序、補齊缺字；駁回：IPA lint、NFC、超長輸入（超出範圍）；DeepSeek 建議納入 maybe 等合寫，擁有者選不納入 |
| 英美拼字（PR #24，審查） | Codex／Gemini Flash | 0 | 0 | 第 1 輪皆無意見 |
| 刪除 enableBackgroundAudioHack（PR #25，審查） | Codex／Gemini Flash | 0 | 0 | 小級刪除死碼，第 1 輪皆無意見 |
| 個人頁同步狀態（PR #26，審查） | Codex／Gemini Flash | 0 | 0 | 小級，第 1 輪皆無意見 |
| Google 登入＋忘記密碼（PR #27，審查） | Codex／Gemini Flash | 0 | 0 | 小級，第 1 輪皆無意見 |
| 出題方式（PR #29，規劃） | Codex | 3 | 0 | 中文全意仍可能有多種譯法、要保留完整意思（🔴）；反向作答只能當篩檢；檢查耗盡與失敗的終止行為 |
| 出題方式（PR #29，規劃） | Gemini／Nemotron／Poolside／DeepSeek／Grok | 6 | 3 | 新欄位並存、漸進更新不批次、看圖要附文字、方向 B 延後、單字庫（Grok）；駁回：中文題目不能朗讀（Gemini）、檢查不過就擋練習（Nemotron、Poolside）、允許 1 字差異（DeepSeek） |
| 出題方式（PR #29，審查） | Codex | 2 | 0 | 當場產生的題目品質檢查結果被清空、句型中間有佔位時檢查失效 |
| 出題方式（PR #29，審查） | Gemini Flash Lite（3.8 Flash 503／逾時） | 0 | 1 | 把 👀 手動項目判成「達成」（無法從程式判斷） |
| 出題方式（PR #29，第 3 輪，中文對話形式） | Codex／Gemini Flash | 0 | 0 | 皆無意見 |
| 麥克風暖機（PR #30，規劃） | Codex | 4 | 0 | 逾時行為需擁有者決定（🔴）、暫停時 Analyser 舊資料誤判、取得中途離開的釋放、`track.enabled=false` 備案未經驗證 |
| 麥克風暖機（PR #30，規劃） | Gemini／Nemotron／Poolside／DeepSeek | 3 | 0 | 點擊當下 resume、準備中狀態與防連按、安靜房間門檻；延後：音量偵測改 dBFS、複述靜音停止 |
| 麥克風暖機（PR #30，審查） | Codex | 1 | 0 | 音訊分析初始化失敗時麥克風沒釋放 |
| 麥克風暖機（PR #30，審查） | Gemini Flash Lite（3.8 Flash 503） | 0 | 0 | 兩輪皆無意見 |
| 參考原句＋錯 1 字（PR #31，規劃） | Codex | 4 | 0 | 評分時長不能防補字、第二次失敗不可直接採信、空白作答在 1 字句會通過、AGENTS.md 要同步（🔴） |
| 參考原句＋錯 1 字（PR #31，規劃） | Gemini／Nemotron／Poolside／DeepSeek | 4 | 2 | 短句排除、空字串 reference、超長保留尾端；駁回 avg_logprob 判照抄、Gemini 也帶原句 |
| 參考原句＋錯 1 字（PR #31，審查） | Codex／Gemini Flash Lite | 0 | 0 | 第 1 輪皆無意見 |
| 跟讀語速（PR #32，規劃） | Codex | 1 | 0 | 速度快照要用行為測試驗證（評分、重試、重疊播放各階段速度一致） |
| 跟讀語速（PR #32，規劃） | Gemini／Nemotron／Poolside／DeepSeek | 3 | 0 | 解鎖預播放也要套速度、MediaLike 加 playbackRate、停止時速度還原 |
| 跟讀語速（PR #32，審查） | Codex／Gemini Flash Lite | 0 | 0 | 第 1 輪皆無意見 |
| 參考原句幻覺修正（PR #33，小級，審查） | Codex | 1 | 0 | 帶原句判定沒有人聲時，新的 short 規則會被不帶原句的幻覺蓋過 |
| 參考原句幻覺修正（PR #33，小級，審查） | Gemini Flash Lite（3.8 Flash 503） | 0 | 0 | 兩輪皆無意見 |
| 維持複習文案（PR #34，小級，審查） | Codex／Gemini Flash | 0 | 0 | 皆無意見；防作弊檢查一度回報測試數減少，原因是審查期間 main 合入 PR #33，合入 main 後即正常 |
| 時間軸精確度（PR #35，規劃） | Codex | 7 | 0 | Groq 支援 word 的前提有誤、B 的記憶體以解碼峰值估算、校對與聽聽看也要納入 A、A 要處理暫停／seek／背景、C 不可當自動切點（🔴）、E 缺字級時間無法定句界（🔴）、先建基準 |
| 時間軸精確度（PR #35，規劃） | Gemini／Nemotron／DeepSeek／Grok（Poolside 已下架） | 8 | 5 | 校對播放晚停、seek 未完成就播、縮寫表太窄、空結果卡住、多播量＝0.25×速度（Grok）；駁回：Whisper prompt 寫指令（Gemini）、ffmpeg.wasm／torch、單筆重新轉錄覆寫資料（Nemotron）、間隔一半的起點緩衝（Gemini）、碎片起點（Grok 第一輪，第二輪自行推翻） |
| 時間軸精確度（PR #35，質詢） | Codex／Grok | 2 | 0 | 播放寬限公式會被「下一句已提前 0.1 秒的起點」夾住，反而比句尾早停 |
| 時間軸 PR-A（PR #35，審查） | Codex | 3 | 0 | Hooks 在提早 return 之後（🔴）、校對播放中改句尾未更新、refresh 前未清排程 |
| 時間軸 PR-A（PR #35，審查） | Gemini 3.8 Flash | 1 | 4 | 跟讀起點改用 seekSegmentStart；誤判：暫停時未清監看（已有）、元素移除後繼續播放（規格會自動暫停）、`#t=` 讓 currentTime 從 0 起算 |
| 時間軸 PR-G（PR #36，審查） | Codex | 4 | 0 | 拆句複製翻譯、跟讀以舊陣列寫回會蓋掉新時間、合併消掉待補翻譯、確認存檔繞過檢查 |
| 時間軸 PR-G（PR #36，審查） | Gemini 3.8 Flash | 2 | 2 | 聽句尾／編輯器播放中改時間停止點未跟著改；誤判：拆出的句子沒有 id（存檔時統一產生）、補翻譯後仍誤擋 |
| 背景存檔（PR #37，規劃） | Codex | 6 | 0 | 交接不可靠、舊執行不失效、已建教材被標失敗（皆 🔴）、Token 效期、任務文件兩份全文 |
| 背景存檔（PR #37，規劃） | Gemini／Nemotron／DeepSeek／Grok（Poolside 已下架） | 8 | 3 | 轉錄函式會蓋回狀態、安全驗證清單（DeepSeek）、預覽網址自呼叫；駁回：寫入頻率限制（Nemotron）、`-background` 檔名（Gemini）、直接 import 封面／重逢（Gemini、Nemotron） |
| 背景存檔（PR #37，質詢） | Codex／Grok／Gemini | 3 | 0 | 同 attempt 需要租約、心跳不可用平行計時器、`process.env.URL` 在預覽指向正式站 |
| 背景存檔（PR #37，審查） | Codex | 2 | 0 | 切換回到校對沿用上一份句子（🔴）、交接中仍可編輯 |
| 背景存檔（PR #37，審查） | Gemini（3.8 Flash 額度用完改 Flash Lite） | 0 | 0 | 兩輪皆無意見 |
| 存檔按鈕顯示進度（PR #38，小級，審查） | Codex／Gemini Flash | 0 | 0 | 皆無意見 |
| 背景存檔診斷（PR #39，小級，審查） | Codex | 0 | 0 | 無意見；診斷顯示 beginTransaction 403 |
| 背景存檔改前置條件寫入（PR #40，小級，審查） | Codex | 1 | 0 | 逐筆備援會破壞「建立教材＋任務改 saved」的原子性（🔴） |
| iPhone 跳轉修正（PR #42，小級，審查） | Codex | 2 | 0 | #t= 重新載入後 play 被拒被吞掉、聽聽看丟掉診斷文字 |
| iPhone 跳轉修正（PR #42，小級，審查） | Gemini 3.8 Flash | 1 | 2 | 跟讀錄音中重新載入會脫鉤；駁回（列擁有者）：src 留著 #t= 會拉回、補跳 seeked 重複計數 |
| 跟讀播放穩定（PR #43，規劃） | Codex | 3 | 0 | 原因分析是推測（規範上 currentTime／pause 行為不符），要先加診斷；只靠 timeupdate 停句尾會多播 0.25 秒 |
| 跟讀播放穩定（PR #43，規劃） | Gemini／Nemotron／DeepSeek（Poolside 已下架） | 5 | 2 | 逾時換 src 可能讓 iPhone 播放權限失效（Gemini）、暫停時 readyState 可能停在 1（DeepSeek）、未儲存狀態要提升；駁回：未儲存提醒拆 PR（DeepSeek）、逾時 3 秒（擁有者定 6 秒） |
| 跟讀播放穩定（PR #43，審查） | Codex／Gemini 3.8 Flash | 0 | 0 | 皆無意見 |
| iPhone 跳轉中暫停（PR #45，小級，審查） | Codex | 1 | 0 | pauseSafely 的延遲暫停會中斷新的播放（聽聽看切換、快速重播） |
| iPhone 跳轉中暫停（PR #45，小級，審查） | Gemini（3.8 Flash 逾時／過載，備援模型） | 0 | 0 | 兩輪皆無意見 |
| 時間軸量測基準（PR #46，規劃） | Codex | 7 | 0 | 教材 audioUrl 也要驗證（SSRF）、評分不能用句子編號對應、合成文字回歸、依 Firestore 規則算大小、Groq 兩種 400 分開降級、D 句尾不用下一字起點、標註音檔分段 |
| 時間軸量測基準（PR #46，審查） | Codex | 3 | 0 | 分塊合併寫入殘留舊資料、冷卻檢查非原子、前端卡在 running |
| 時間軸量測基準（PR #46） | Gemini（規劃與審查） | 0 | 0 | 規劃意見與草案相同；審查兩輪無意見 |
| 診斷加 OpenAI segment-only（PR #47，小級） | Codex／Gemini | 0 | 0 | 皆無意見 |
| 自動跟讀（PR #50，規劃） | Codex | 5 | 0 | 世代與「每次作答最多前進一次」、逐階段停止、麥克風失敗要看得到（皆 🔴）、沒有聲音改用錄音音量、摘要結算 |
| 自動跟讀（PR #50，規劃） | Gemini／Nemotron／DeepSeek | 1 | 0 | 「沒有聲音」改看錄音音量（Nemotron、DeepSeek，與 Codex 相同）；其餘與草案相同 |
| 自動跟讀（PR #50，審查） | Codex | 1 | 0 | 緩衝結束 stop() 後、onstop 前按停止仍會送評分 |
| 自動跟讀（PR #50，審查） | Gemini（3.8 Flash 逾時，Flash Lite） | 0 | 0 | 無意見 |
| 句子解析（PR #51，規劃） | Codex | 5 | 0 | 同步上限是 60 秒、意群不可讓 AI 改寫原句、快取失效條件、晚到寫入與刪除教材、最低內容契約、提示詞注入 |
| 句子解析（PR #51，規劃＋質詢） | Gemini Flash Lite／Nemotron／DeepSeek／Grok | 4 | 6 | 意群用切點編號、交易內讀教材才寫、同一筆交易刪除、A 不複述翻譯；駁回：教材軟刪除排程清理、規則頻率限制、自動重切、Admin SDK 寫入、F 二次審核、背景函式 |
| 句子解析（PR #51，審查） | Codex | 2 | 0 | StrictMode 掛載旗標、錄音中卸載丟掉未存結果 |
| 句子解析（PR #51，審查） | Gemini | 0 | 0 | 兩輪無意見 |
| 漏洞審查（PR #52，規劃） | Codex | 4 | 0 | 確認 Claude 6 點；新增麥克風音軌中斷、前端請求逾時 |
| 漏洞審查（PR #52，規劃） | Gemini／Nemotron／DeepSeek | 8 | 10 | DeepSeek 最有用（孤兒未存結果、刪除清理提示、pagehide、聽聽看）；Gemini 的 iPhone 跳句手勢、錄音換 src 與 Nemotron 多項已防住的問題駁回 |
| 漏洞審查（PR #52，審查） | Codex | 1 | 0 | 意群逐段截斷 |
| 漏洞審查（PR #52，審查） | Gemini | 1 | 1 | 逾時提示兩層括號；閉包抓上一句為誤判 |
| 諺語＋語組＋自動練習（PR #54，規劃） | Codex／Gemini／Nemotron／DeepSeek／Grok | — | — | 逐條整合在規劃文件；三個 PR 共用 |
| 諺語（PR #54，審查） | Codex／Gemini | 0 | 0 | 皆無意見 |
| 語組選用（PR #55，審查） | Codex | 1 | 0 | 沒選語組 undefined／null 比較，示範例句檢查結果被清掉 |
| 語組選用（PR #55，審查） | Gemini | 0 | 0 | 兩輪無意見 |
| 自動練習（PR #56，審查） | Codex | 2 | 0 | 🔴 跨場次晚到評分；🟠 上一句產生中擋住新句 |
| 自動練習（PR #56，審查） | Gemini | 0 | 0 | 兩輪主要模型逾時／過載，改用 flash-lite，無意見 |
| 萃取比對類別（PR #58，審查） | Codex | 1 | 0 | 同一句重新萃取時又改回重複 |
| 萃取比對類別（PR #58，審查） | Gemini | 0 | 0 | 主要模型逾時，flash-lite 無意見 |
| 自動練習修正（PR #60，審查） | Codex | 2 | 0 | 繼續入口沒算沒聲音句；收音逾時補救放過數位零 |
| 自動練習修正（PR #60，審查） | Gemini | 0 | 0 | 三輪無意見 |
| 自動練習修正（PR #60，審查） | 程式審查子代理 | 14 | 0 | 第 1 輪 3 個（去重後 2 🟠、9 🟡）；第 2 輪 1 個抓到 🔴 存檔重試判斷錯值 |
| 隨機維持卡連續（PR #61，審查） | Codex／Gemini | 0 | 0 | 無意見；擁有者同意修改 PR #56 的隨機驗收測試 |
| 跟讀熟練度 500（PR #62，審查） | Codex／Gemini | 0 | 0 | 無意見；擁有者同意修改寫死舊規則的 4 個測試檔 |
| 萃取花費顯示（PR #63，審查） | Codex／Gemini | 0 | 0 | 無意見（Gemini 主模型過載，改用 flash-lite） |
| 英文程度設定（PR #64，規劃） | Codex | 2 | 0 | 🟠 B2 快照範圍與附加段矛盾；🟠「不限」用字沒規格 |
| 英文程度設定（PR #64，規劃） | 委員會 | 2 | 0 | DeepSeek 抓到 C1 例子優先級衝突、逐函式差異；laguna 下架 |
| 英文程度設定（PR #64，規劃） | 退回判斷子代理 | 1 | 0 | 🟠 C1「已會」例子與「值得萃取」例子重疊 |
| 英文程度設定（PR #64，審查） | Codex／Gemini | 0 | 0 | 兩輪無意見 |
| 英文程度設定（PR #64，審查） | 程式審查子代理 | 6 | 0 | 🟠 造句附加段會取消原本的建議；5 🟡 修 2、3 條影響小不修 |
| 跟讀滿分 300＋已完成分頁（PR #65，審查） | Codex／Gemini | 0 | 0 | 無意見；擁有者同意修改寫死 500 的 4 個測試檔 |
| 跟讀再念一次分數被蓋掉（PR #66，審查） | Codex／Gemini | 0 | 0 | 無意見 |
| 集體萃取（PR #67，規劃） | 問題盤點子代理 ×5 | 41 | 0 | 2 次退回判斷＋最終檢查另補 O-13～O-21、O-A～O-D |
| 集體萃取（PR #67，規劃） | Codex | 7 | 0 | jobId／attempt 分開、沒有上限的承諾、可恢復存檔、實測驗收 |
| 集體萃取（PR #67，規劃） | 委員會（Grok） | 8 | 0 | 四種操作分開、存檔交易細節、實測方法、去重篩選、失敗路徑 |
| 集體萃取（PR #67，審查） | Codex | 7 | 0 | 用量欄位名、用量互相覆蓋、續存去重、例句檢查點、最後一批寫入、測試只比字串 |
| 集體萃取（PR #67，審查） | Gemini | 7 | 4 | 抓到 pattern 為 null 當掉（成立）；replace 不能建立文件、日光節約（誤判） |
| 集體萃取（PR #67，審查） | 程式審查子代理 | 24 | 2 | 自動續接自我觸發、寫入韌性、畫面多項 |
| 自動跟讀麥克風停止（PR #70，診斷＋規劃） | Codex | 9 | 0 | 實跑重現收音歸零缺陷、漂移檢查時機、確認世代、分類視窗、6b 驗收、500ms 相位 |
| 自動跟讀麥克風停止（PR #70，規劃） | 委員會（Gemini Lite、DeepSeek） | 4 | 1 | DeepSeek 漂移判斷（成立）；Gemini 建議改回傳物件（會打破測試，未採納） |
| 自動跟讀麥克風停止（PR #70，規劃） | 問題盤點＋退回判斷子代理 | 16 | 0 | 安靜房間永遠不確認的循環、pending 競態、確認失效、點擊判定、視窗邊界 |
| 自動跟讀麥克風停止（PR #70，審查） | Codex／Gemini／子代理 | 3 | 0 | Codex、Gemini 兩輪都沒有意見；子代理 3 條 🟡 全部修正 |
| 語言模型改版第 ①（PR #71，審查） | Codex | 1 | 0 | 呼叫端原地修改陣列、首句 review 永遠寫不進去（成立，只比對原始碼的測試沒抓到） |
| 語言模型改版第 ①（PR #71，審查） | Gemini（3.8 Flash 逾時改 Lite）／子代理 | 0／9 | 0 | Gemini 兩輪無意見；子代理 Firestore 規則風險 2 條 🟠、7 條 🟡（5 條修正、2 條留給 ③） |
| 語言模型改版第 ②（PR #72，審查） | Codex | 4 | 0 | 白名單漏加（🔴）、背景只跑一次、上傳暫時失敗計次會永久停產、寫回不確定時誤刪圖；4 輪後無意見 |
| 語言模型改版第 ②（PR #72，審查） | Gemini 3.8 Flash／子代理 | 2／13 | 0 | Gemini 白名單（🔴）、首次失敗不重試；子代理 3 條 🟠 全成立，🟡 大多修正，3 條影響小未修 |
| 語言模型改版第 ③a（PR #73，審查） | Codex | 4 | 0 | 重產失敗回洩漏句、validate 契約、殘字過濾誤刪不規則原形、`'s` 完成式；3 輪後無意見 |
| 語言模型改版第 ③a（PR #73，審查） | Gemini／子代理 | 1／18 | 0 | 子代理用探針抓到佔位詞（🔴）、詞形還原過寬、易混淆降級失效等；Gemini 第 2 輪 `'s` 副詞插入 |
| 語言模型改版第 ③b（PR #74，審查） | Codex | 7 | 0 | 晚到判定寫到新局（🔴）、暫停後重答同一輪（🔴）、6 秒計時、再聽一次、寫入失敗、舊請求改動新局、載入中暫停；3 輪後無意見 |
| 語言模型改版第 ③b（PR #74，審查） | Gemini／子代理 | 3／26 | 0 | Gemini 兩條 🔴（手動開口時限、6 秒計時）；子代理實測重現 8 條時序問題 |
| 語言模型改版第 ④a（PR #75，審查） | Codex／Gemini／子代理 | 2／0／10 | 0 | Codex：複述缺疑似辨識錯誤保護、寫入失敗不可見；子代理：提示詞「原文」撞名、說明與判定矛盾 |
| 語言模型改版第 ④b（PR #76，審查） | Codex／Gemini／子代理 | 2／0／6 | 0 | 子代理抓到勳章房讀已改名欄位（🔴）：repo 沒有 `@types/react`，元件 props 不受型別檢查，**改名欄位要 grep 全部用到的地方**；刪測試要逐條看，不可整個 it 刪掉 |
