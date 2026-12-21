# 規劃：自動跟讀一直出現「麥克風暫停了，自動跟讀已停止」

- **級別**：中（改錄音時序與麥克風判斷；擁有者 2026-12-22 同意 A～D 與中級）
- **PR**：#70
- **狀態**：可以試用（等擁有者 iPhone 手動試用後 Merge）

## 目標
找出擁有者在 iPhone（iOS 26.5.1，Safari，正式站）自動跟讀時，頻繁出現「麥克風暫停了，自動跟讀已停止」的根本原因，再決定修法。

## 背景與使用情境
- 2026-12-21 17:48 擁有者截圖：教材第 77／102 句，原音速度 0.75×，熟練度 220／300；畫面頂端 Safari 網址列有麥克風圖示、狀態列有橘點（麥克風使用中）
- 這個提示只在 `ShadowingPracticeView.tsx` 的 `autoReason === 'mic'` 時出現（`stopAuto('mic')`）
- 擁有者描述「一直出現」：發生頻率高，不是偶發一次

## 會觸發 `stopAuto('mic')` 的 4 條路徑（`src/components/ShadowingPracticeView.tsx`）
| 代號 | 位置 | 條件 | 診斷紀錄字樣 |
|---|---|---|---|
| M1 | 約第 665～682 行 | 自動跟讀換句時 `h.ctx.state !== 'running'`，`resume()` 等 1 秒後仍不是 running | 「自動：麥克風 … 嘗試恢復」「麥克風仍是 … → 停止」 |
| M2 | 約第 733～749、774 行 | 錄音中麥克風音軌 `ended`、`MediaRecorder.onerror`，或 `onstop` 時音軌已 ended | 「麥克風音軌中斷 → 中止這次錄音、不評分」 |
| M3 | 約第 806～815 行 | `waitForMicLive`（`src/utils/micSession.ts`）1.5 秒內沒確認收音：AudioContext running、時間前進、音量 > -80 dBFS 連續 60ms | 「自動：麥克風收音確認逾時 → 停止」 |
| M4 | 約第 862～878 行 | 取得麥克風或其他步驟拋錯（catch） | 同時顯示「無法取得麥克風權限…」 |

## 初步假設（待子代理與委員會驗證或推翻）
- H1（M3）：`getUserMedia({ audio: true })` 在 iOS 預設開啟回音消除／降噪（語音處理），安靜環境下開口前可能輸出接近數位零的訊號，`waitForMicLive` 的 -80 dBFS 門檻在「使用者還沒開口、原音還沒播」的時間點達不到 → 逾時 → 自動模式停止。手動模式逾時照常開始，所以只有自動跟讀受影響
- H2（M1）：iOS 在原音播放結束、進入緩衝倒數或切換句子時，把 AudioContext 變成 `interrupted`／`suspended`，沒有手勢無法恢復
- H3（M2）：通知聲、Siri、藍牙耳機切換讓麥克風音軌 ended
- H4：最近的修改造成回歸（例如 PR #62～#66 的跟讀熟練度與 300 分、PR #68 語音模型）

## 相關檔案
- `src/components/ShadowingPracticeView.tsx`
- `src/utils/micSession.ts`
- `src/utils/recordingTiming.ts`
- `src/utils/autoShadowing.ts`
- `src/components/PatternPracticeSessionView.tsx`
- `src/components/RetellView.tsx`
- `tests/micSession.test.ts`
- `docs/plans/auto-shadowing.md`
- `docs/plans/mic-warmup.md`
- `docs/plans/review-fixes-50-51.md`
- `docs/ai-lessons.md`

## 調查結果（2026-12-21：4 個子代理、委員會 Gemini Lite／DeepSeek、Codex）
- **F1（M3 程式缺陷，Codex 實際執行確認）**：`waitForMicLive`（`micSession.ts` 約第 153～160 行）遇到 `audioTime` 沒前進的樣本就把累積歸零。輪詢 20ms、`currentTime` 每 40ms 或 100ms 才跳一次時，音量 -40 dBFS 也在 1.5 秒回傳 timeout；每 25ms 跳一次仍可 live。iPhone 的更新間隔未量測（藍牙耳機、邊播邊錄時緩衝較大，推測）
- **F2（M3 設計，全體同意）**：自動模式在原音播放前等收音，使用者等原音才開口 → 只能靠房間背景通過 -80 dBFS；當初實測背景約 -70 dBFS（`mic-warmup.md`），邊際只有 10 dB。手動模式逾時照常開始（擁有者決定），PR #50 在自動模式改成停止，規劃沒評估安靜環境
- **F3（M1 路徑，子代理×2＋Codex）**：`usable()` 把暫時 `muted` 的音軌當成不能用 → 換句時丟掉麥克風、在沒有手勢時重開麥克風與 AudioContext → 新 context 可能是 suspended → M1（或暖機中 → M3）
- **F4（診斷紀錄不足，DeepSeek）**：紀錄只寫觸發哪條路徑，沒有音量、context 狀態、時間增量、acquire 是否重建
- 排除：M4（畫面沒有紅色錯誤框）、M2 程式缺陷（全專案只有 `stopStream` 會停音軌，換句不呼叫）、H4（PR #62～#68 沒碰麥克風流程，`micSession.ts` 自 PR #30 後沒改）

## 需要的證據
- 擁有者下次出現時按「複製診斷紀錄」貼回（已請擁有者提供）
- 是否戴耳機、跟讀幾句後出現、當時有無通知

## 做法（擁有者 2026-12-22 同意方向 A～D）

### A. 修正 `waitForMicLive` 遇到「時間沒前進」就歸零（F1）
- `src/utils/micSession.ts`：`audioTime` 沒前進的樣本**跳過**，不清掉累積；只有「新樣本低於門檻」或「AudioContext 不是 running」才歸零
- **停滯判斷只在新樣本時做**（Codex 第 2 輪 🔴，取代「每次輪詢算漂移」）：
  - 舊樣本（`audioTime` 沒前進）**完全略過**：不歸零、不檢查漂移
  - 每個新樣本：高於門檻時，若還沒開始累積 → 記下起點（音訊時間與 `now()`）；已在累積 → 先算 `wall = now() − 起點 now`、`audio = (audioTime − 起點 audioTime) × 1000`，`wall − audio > stallMs`（300ms）→ 中途凍住過，以這個樣本重新起算；否則 `audio ≥ stableMs` → live
  - 新樣本低於門檻、或 state 不是 running → 歸零
  - 這樣 `currentTime` 每 500ms 才跳一次時，兩個相鄰新樣本的 wall 與 audio 都約 500ms，不會被誤判；真的凍住時沒有新樣本，不可能判定 live
- 累積仍以音訊時間計算（第一個與最新一個高於門檻的新樣本差 ≥ `stableMs`）

### B. 自動跟讀：安靜但麥克風正常時照常開始（F2）
- **介面不變**：`waitForMicLive` 照舊回傳 `'live' | 'timeout' | 'cancelled'`；新增選填 `onDetail?: (d: MicLiveDetail) => void`，逾時時回報 `reason` 與統計。三個畫面、`tests/micSession.test.ts`「三個畫面接線」與 `tests/autoReviewFixes.test.ts:72` 的原文斷言都不用改（盤點 P-6、R-1）
- 逾時原因分三種，**只看逾時前最近的視窗**（Codex 第 2 輪 🔴，避免用早已失效的樣本放行），依優先順序判斷：
  1. `stalled`：最後的 state 不是 running，或「距最後一個新樣本的 `now()` 時間」超過視窗（退回判斷 N-2）
     - 視窗＝`min(750ms, max(300ms, 最大新樣本間隔 × 1.5))`；**最大新樣本間隔只算相鄰兩個新樣本之間**，不含最後到逾時還在進行的那段
     - 新樣本少於 2 個（算不出間隔）→ 視窗用 300ms；完全沒有新樣本 → `stalled`
     - 上限 750ms：避免中途凍住拉長視窗後，最後一段凍住被誤判成 quiet；支援每 500ms 更新（500×1.5＝750）
     - 取捨（交擁有者決定）：最後凍住不到視窗長度（最多 750ms）時會判成 quiet；若剛好已確認或點擊開始，會照常錄音，麥克風真的凍住時由「沒有聲音」連續 2 句停止
  2. `zero`：最近 500ms 內的新樣本全是完全零（≤ -200 dBFS）
  3. `quiet`：其他（最近有新樣本、有非零但沒超過 -80 dBFS）
  - 例：前 100ms 有 -95 dBFS、之後凍住到逾時 → `stalled`；前段非零、後段持續數位零 → `zero`
- 決策抽成純函式 `shouldContinueOnMicTimeout({ reason, handleConfirmed, startedByTap })`（`src/utils/autoShadowing.ts`）：
  - `quiet` 且（這支麥克風**已確認**，或這一句是**使用者點擊開始**的）→ 照常播原音、錄音（同手動）
  - `zero`、`stalled`，或 `quiet` 但既沒確認也不是點擊開始 → 維持 `stopAuto('mic')`
- **「已確認」記在 `MicHandle` 上**（`micSession.ts` 的 `WeakMap<MicHandle, { confirmed: boolean; epoch: number }>`，`markConfirmed`／`isConfirmed`／`clearConfirmed`／`confirmEpoch`；監聽在 handle 被 dispose 時移除）（盤點 P-1、R-4）：
  - 來源一：`waitForMicLive` 回傳 live
  - 來源二：用這支麥克風錄完一句，`voicedMsRef ≥ SILENT_VOICED_MS`（真的錄到人聲；安靜房間第 1 句之後就能確認，盤點 🔴 P-1）
  - **確認世代**（Codex 第 2 輪 🔴）：每個 handle 有一個「確認世代」數字，清除確認時 +1；開始錄音時記下當時的世代，`onstop` 只有世代沒變才用來源二標記。錄音中途 mute／unmute 或中斷過，中斷前的人聲不能拿來重新確認
  - 重開麥克風＝新的 handle，自然沒有確認
  - 音軌 `mute`／`unmute`、AudioContext `statechange` 離開 running、C 等 unmute 後沿用 → 清掉確認（unmute 後可能重新暖機，盤點 🟠 P-3）；trace 記清掉的原因
- **點擊開始的判定**（退回判斷 N-1，第 2 輪修正）：由 `src/utils/autoShadowing.ts` 的場次自己記「這個場次的第 1 個作答編號」——`sentenceReady` 產生作答時，若本場次還沒有第 1 個就記下；新增 `isFirstAttempt(key)`。`handleStart` 以 `session.isFirstAttempt(autoKey)` 決定 `startedByTap`。這樣從已精熟句開始（`begin` 先 `goTo`、換句 effect 才產生作答）也正確；不用「點擊旗標」ref；場次結束（含 none-left）後舊編號的場次號不會再出現，不會誤判
- **點擊開始**：自動跟讀第 1 句（`handleAutoStart`）與「點一下繼續」是使用者點擊；此時麥克風已在掛載時預先暖機（`useMicSession`），風險與手動模式相同（擁有者已接受手動逾時照常開始）。避免安靜房間「停 → 點繼續 → 又停」的循環（盤點 🔴 P-1）
- B 照常開始時：原音在逾時 1.5 秒＋`PLAYBACK_LEAD_MS` 後才播，`recordingStartTimeRef` 在播放時才設，**流暢度不受影響**（與手動一致）；不呼叫 `stopAuto` 時 `isCancelled` 仍只由 `startCancelRef` 與換句控制
- 真的錄到數位零時，既有「沒有聲音」判斷（`SILENT_VOICED_MS`、連續 `AUTO_SILENT_STOP` 句就停止）仍會擋下，不送評分；`zero` 會直接走 `stopAuto('mic')`，不會被誤報成「沒有聲音」（ai-lessons 第 81 行）
- 手動跟讀、語言模型練習、複述的逾時處理**不變**
- **已知限制**（退回判斷 N-3）：iOS 暖機或降噪的「近零」（約 -90～-140 dBFS）與安靜房間的背景在數值上分不開，只有完全零（≤ -200 dBFS）能判成 `zero`。所以「已確認或點擊開始」後，若麥克風靜默失效但音軌與 context 都正常，會先錄 2 句、以「沒有偵測到聲音」停止（不送評分）。這種情況需要系統打斷才會發生；D 的紀錄會記下 dB，之後可依實測再調門檻

### C. 麥克風短暫 muted 時不立刻重開（F3）
- `micSession.ts` `acquire()`：目前的 handle 音軌是 live、enabled，只是 `muted`，且 context 沒有 closed → 最多等 1 秒 `unmute`；恢復就沿用（並清掉「已確認」），逾時才照舊丟棄重開
- **等待放在 `pending` 裡**、記下 `generation`：等待中再呼叫 `acquire()` 拿到同一個 pending，不會重複開麥克風；等待中 `release()` → 等待結束時丟 `MicReleasedError`、不呼叫 `getUserMedia`；等不到就在同一個 pending 裡接著重開（盤點 🟠 P-2）
- 先掛 `unmute` 監聽、**再檢查一次 `muted`**，避免中間剛好 unmute 而白等 1 秒（盤點 🟡）
- `acquire()` 對呼叫端回報來源（沿用／等 unmute 後沿用／重開＋原因），給 D 與 B 使用
- 影響：三個畫面在音軌 muted 時，按下錄音最多晚 1 秒開始（顯示「準備中…」）；1 秒內沒恢復才重開，總時間比現在多 1 秒（盤點 P-3）

### D. 診斷紀錄補足（F4）
- `onDetail` 統計：樣本數、新樣本比例、最大／最小 dB、完全零樣本比例、最大 `audioTime` 間隔、最後的 context 狀態、原因
- `ShadowingPracticeView` 寫進 trace（「複製診斷紀錄」看得到）：
  - 收音確認結果與統計（live 也寫毫秒數）、B 的決策與依據（已確認／點擊開始）
  - `acquire()` 來源；「已確認」被清掉的原因
  - M1 恢復前後的 context 狀態；M2 的觸發來源（ended／onerror／onstop 時音軌已 ended）
- 不記音訊內容；trace 單筆字數加上限

## 驗收條件
「修改前會失敗」的是 1、1b、3、3b、5、5b、6a、6b、6c；2、6b'、6d 是回歸保護
1. `waitForMicLive`：running、-40 dBFS、輪詢 20ms，`currentTime` 每 40ms、100ms、500ms 跳一次 → live（✅）
1b. `waitForMicLive`：高音量累積途中凍住 400ms 再恢復 → 不可在恢復當下判定 live，需重新累積（✅）
2. `waitForMicLive`：`currentTime` 完全不動（凍住）、音量很高 → timeout，`onDetail` 原因 `stalled`（✅）
3. `waitForMicLive`：running、時間正常前進、-95 dBFS → timeout、原因 `quiet`；全是完全零 → 原因 `zero`；統計含最大／最小 dB、新樣本比例、完全零比例（✅）
3c. 視窗邊界：只有 1 個新樣本、之後 400ms 沒有新樣本 → `stalled`；0～100ms 有樣本、凍住到 600ms、600～700ms 恢復、再凍住到 1500ms 逾時（最大間隔 500ms、視窗 750ms、最後凍住 800ms）→ `stalled`（✅）
3b. 轉態：前 100ms -95 dBFS 之後凍住到逾時 → `stalled`；前段 -95 dBFS、最後 500ms 全零 → `zero`；`currentTime` 每 500ms 更新（新樣本在 100、600、1100ms，逾時時距上次更新 400ms）＋-95 dBFS → `quiet`（不是 stalled），且 `shouldContinueOnMicTimeout` 對已確認或點擊開始回傳繼續（✅）
4. `micSession.test.ts` 既有 `waitForMicLive` 測試與三個畫面接線測試全數不改照樣通過（✅）
5. `shouldContinueOnMicTimeout`：`quiet`＋已確認 → 繼續；`quiet`＋點擊開始 → 繼續；`quiet`＋兩者皆否 → 停止；`zero`、`stalled` → 停止；並以原始碼檢查確認 `ShadowingPracticeView` 的 waitLive 逾時分支真的呼叫它（✅）
5c. `isFirstAttempt`（autoShadowing 行為測試）：場次第 1 個作答 → 是；同場次之後的作答 → 否；新場次（點一下繼續）的第 1 個 → 是；**從已精熟句開始（先 goTo 再 sentenceReady）的第 1 個作答 → 是**；並以原始碼檢查確認 waitLive 分支用它決定 `startedByTap`（✅）
5b. 「已確認」：handle A 確認後換成新的 handle B，B 是未確認；清除後是未確認；「開始錄音 → 錄到人聲 → 清除確認 → onstop（世代已變）」不會被重新確認（✅）
6. `acquire()`（假的 track 事件）：
   - 6a. 音軌 muted、1 秒內 unmute → 沿用同一個 handle，不呼叫 getUserMedia，回報「等 unmute 後沿用」（✅）
   - 6b. muted 時同時呼叫兩次、期限內 unmute → 兩次都拿到**原本的** handle、getUserMedia 沒有新增呼叫、舊音軌與 context 沒被關閉（✅ 修改前會失敗）
   - 6b'. muted 時同時呼叫兩次、等待逾時 → getUserMedia 只新增一次，兩次拿到同一個新的 handle（✅）
   - 6c. 等待中 release → 拋 `MicReleasedError`，不呼叫 getUserMedia（✅）
   - 6d. 1 秒內沒 unmute → 重開；ended → 立刻重開（✅）
7. 手動跟讀、語言模型練習、複述的**逾時處理**不變；muted 時開始錄音最多晚 1 秒（✅ 既有測試＋👀）
8. trace 有收音結果與統計、B 的決策、acquire 來源、確認被清掉的原因、M1／M2 細節（✅ 原始碼檢查）
9. 👀 iPhone 安靜房間自動跟讀連續 20 句，不再出現「麥克風暫停了」；戴與不戴耳機各一次
10. 👀 手動跟讀、語言模型自動練習、複述各做幾句，行為和以前一樣

## 手動試用步驟
1. 預覽網站用 Email 測試帳號登入，進一份教材的跟讀，開自動跟讀
2. 在安靜房間跟著原音念 20 句（不戴耳機一次、戴耳機一次）
3. 若仍出現提示，按「複製診斷紀錄」貼回
4. 手動跟讀 3 句、語言模型自動練習 3 句，確認正常

## 不要做的事
- 不改「沒有聲音」的門檻、不改手動模式逾時行為
- 語言模型自動練習在安靜房間的同類問題（`isMicSignal` 也用 -80 dBFS）**已知仍存在，另案處理**，不屬於這次的回歸（盤點 🟡）
- 不關掉 iOS 的回音消除／降噪（會改變音訊路徑，WebKit 有聲音改從聽筒出的回報）

## 資料相容與備份（改到 Firestore 資料結構時必填）
- 不涉及資料

## 新增套件（若有，需擁有者核准）
無

## 問題盤點結果（2026-12-22，3 個子代理：前端時序、iPhone、回歸）
共 16 條，去重後 11 條，對照程式碼後全部成立，已寫進做法：
| 編號 | 嚴重度 | 問題 | 處理 |
|---|---|---|---|
| P-1 | 🔴 | 「曾確認」只靠 live，安靜房間永遠不成立 → 第 1 句停、點繼續又停（兩個子代理） | 錄到人聲也算確認；點擊開始的那一句比照手動（B） |
| P-2 | 🟠 | C 的等待不在 pending 裡、沒檢查世代 → 重複開麥克風、release 後回傳已關閉的 handle（兩個子代理） | 等待放進 pending＋世代檢查（C） |
| P-3 | 🟠 | 「已確認」沒有失效，unmute 後重新暖機會吃掉句首 | 記在 handle 上，mute／unmute／statechange 清除（B） |
| P-4 | 🟠 | 麥克風停在完全零但 running，會被誤報成「沒有聲音」 | 新增 `zero` 原因 → 停止（B） |
| P-5 | 🟠 | C 會讓三個畫面 muted 時多等 1 秒，規劃寫「不變」不準確 | 改寫驗收 7 |
| R-1 | 🟠 | 改函式名稱或回傳物件會打破原始碼檢查測試與型別 | 介面不變，改用 `onDetail`（B） |
| R-4 | 🟠 | 「已確認」若是每頁一個 boolean，重開後還是 true | `WeakSet<MicHandle>`，驗收 5b |
| 其他 | 🟡 | 停滯用 `now()` 量；B 不影響流暢度；先掛監聽再查 muted；語言模型同類問題另案；驗收哪些修改前會失敗 | 都已寫進做法或驗收 |

## 決策紀錄
- 2026-12-22：擁有者同意修法 A～D、級別中
- 2026-12-22：擁有者核准規劃（含「最後凍住未滿視窗判 quiet」取捨與近零已知限制）

## 進度紀錄
- 2026-12-22：審查 2 輪：Codex、Gemini 都沒有意見；程式審查子代理 3 條 🟡（暫停不算間隔、批次零判斷、trace 單筆上限）已修正並補測試（`9c6f80f`）；main 已包含在分支內
- 2026-12-22：驗收測試 commit `90b6955`（修改前 32/33 失敗）；實作 A～D，`check.sh` 通過（83 檔、1570 測試）
- 2026-12-21：建立診斷文件；請擁有者提供診斷紀錄
- 2026-12-22：退回判斷第 3 輪（最後一輪）：N-1、N-2 已處理；N-4 指出驗收 3c 第 2 例與規則矛盾（Claude 例子寫錯）→ 已改例子；「最後凍住未滿視窗判 quiet」的取捨列給擁有者決定。規劃報告交擁有者
- 2026-12-22：退回判斷第 2 輪：N-3 已處理；N-1（跳句時拿不到編號）、N-2（視窗邊界與上限）2 條 🟠 已修正，送第 3 輪（最後一輪）
- 2026-12-22：Codex 第 3 輪（只看修改）：前 4 條沒有再提；新增 1 條 🟠「固定 300ms 視窗誤判 500ms 更新」＝退回判斷 N-2，已用動態視窗處理，驗收 3b 補上 Codex 的相位案例
- 2026-12-22：退回判斷第 1 輪（全新子代理）：盤點與 Codex 意見都已處理；新增 N-1 點擊判定、N-2 stalled 視窗、N-3 近零（列已知限制）3 條 🟠，已寫進做法
- 2026-12-22：Codex 第 2 輪 3 條 🔴＋1 條 🟠（漂移檢查時機、確認世代、分類視窗、6b 驗收）全部採納
- 2026-12-22：委員會（Gemini Lite、DeepSeek）採納 DeepSeek「漂移判斷停滯」；Gemini 建議回傳物件未採納（會打破原始碼檢查測試與兩個畫面的型別，改用 onDetail）
- 2026-12-22：問題盤點 3 個子代理（11 條，全部寫進做法）；送委員會
- 2026-12-21：子代理 4 個、委員會、Codex 完成調查，結果見上方「調查結果」；等擁有者決定修法
