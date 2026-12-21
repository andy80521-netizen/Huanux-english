# 規劃：自動跟讀一直出現「麥克風暫停了，自動跟讀已停止」

- **級別**：中（改錄音時序與麥克風判斷；擁有者 2026-12-22 同意 A～D 與中級）
- **PR**：#70
- **狀態**：規劃中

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
- 加停滯期限：`audioTime` 連續 `stallMs`（預設 300ms）沒前進 → 歸零（真的凍住時不會靠舊資料通過）
- 累積仍以音訊時間計算（第一個與最新一個高於門檻的新樣本差 ≥ `stableMs`）

### B. 自動跟讀：安靜但麥克風正常時照常開始（F2）
- `waitForMicLive` 回傳加上原因：逾時時區分 `quiet`（running、時間有前進、只是沒超過 -80 dBFS）與 `stalled`（不是 running，或時間幾乎沒前進）；保留舊的 `'live' | 'timeout' | 'cancelled'` 呼叫方式不變（新增選填的詳細結果，或回傳物件另加函式，實作時擇一並寫進測試）
- `ShadowingPracticeView` 自動模式逾時：
  - `quiet` 且**這支麥克風本場次曾經確認收音過**（同一個 `MicHandle` 曾回傳 live；`KEEP_MIC_OPEN` 下第 2 句起都符合）→ 照常播原音、錄音（同手動）
  - 其他（`stalled`、或這支麥克風從沒確認過，例如剛重開）→ 維持 `stopAuto('mic')`
- 真的錄到數位零時，既有「沒有聲音」判斷（`SILENT_VOICED_MS`、連續 `AUTO_SILENT_STOP` 句就停止）仍會擋下，不送評分
- 手動跟讀、語言模型練習、複述的行為**不變**

### C. 麥克風短暫 muted 時不立刻重開（F3）
- `micSession.ts` `acquire()`：目前的 handle 音軌是 live、enabled，只是 `muted`，且 context 沒有 closed → 最多等 1 秒 `unmute`；恢復就沿用，逾時才照舊丟棄重開
- `usable()` 的其他條件（ended、closed）不變
- 影響範圍：跟讀、語言模型練習、複述都用同一個 `acquire()`，需確認三處沒有回歸

### D. 診斷紀錄補足（F4）
- `waitForMicLive` 逾時時回傳統計：樣本數、新樣本比例、最大／最小 dB、最大 `audioTime` 間隔、最後的 context 狀態
- `ShadowingPracticeView` 寫進 trace（「複製診斷紀錄」看得到）：
  - 收音確認結果與上述統計（live 也寫毫秒數）
  - `acquire()` 是沿用、等 unmute 後沿用、還是重開（原因：muted 逾時／ended／closed）
  - M1 恢復前後的 context 狀態；M2 的觸發來源（ended／onerror／onstop 時音軌已 ended）
- 不記音訊內容；trace 單筆字數加上限

## 驗收條件
1. `waitForMicLive`：running、-40 dBFS、輪詢 20ms，`currentTime` 每 40ms、100ms 跳一次 → 回傳 live（✅ 修改前會失敗）
2. `waitForMicLive`：`currentTime` 完全不動（凍住）、音量很高 → timeout，原因 `stalled`（✅）
3. `waitForMicLive`：running、時間正常前進、-95 dBFS → timeout，原因 `quiet`；統計含最大／最小 dB 與新樣本比例（✅）
4. `waitForMicLive`：既有測試全數不改照樣通過（✅）
5. 自動跟讀逾時決策（抽成純函式）：`quiet`＋曾確認收音 → 繼續；`quiet`＋沒確認過 → 停止；`stalled` → 停止（✅）
6. `acquire()`：音軌 muted、1 秒內 unmute → 沿用同一個 handle，不呼叫 getUserMedia；1 秒內沒 unmute → 重開；ended → 立刻重開（✅ 假的 track 事件）
7. 手動跟讀、語言模型練習、複述的逾時處理不變（✅ 既有測試＋原始碼檢查）
8. trace 有收音結果與統計、acquire 來源、M1／M2 細節（✅ 原始碼檢查）
9. 👀 iPhone 安靜房間自動跟讀連續 20 句，不再出現「麥克風暫停了」；戴與不戴耳機各一次
10. 👀 手動跟讀、語言模型自動練習各做幾句，行為和以前一樣

## 手動試用步驟
1. 預覽網站用 Email 測試帳號登入，進一份教材的跟讀，開自動跟讀
2. 在安靜房間跟著原音念 20 句（不戴耳機一次、戴耳機一次）
3. 若仍出現提示，按「複製診斷紀錄」貼回
4. 手動跟讀 3 句、語言模型自動練習 3 句，確認正常

## 不要做的事
- 不改「沒有聲音」的門檻、不改手動模式逾時行為
- 不關掉 iOS 的回音消除／降噪（會改變音訊路徑，WebKit 有聲音改從聽筒出的回報）

## 資料相容與備份（改到 Firestore 資料結構時必填）
- 不涉及資料

## 新增套件（若有，需擁有者核准）
無

## 決策紀錄
- 2026-12-22：擁有者同意修法 A～D、級別中

## 進度紀錄
- 2026-12-21：建立診斷文件；請擁有者提供診斷紀錄
- 2026-12-21：子代理 4 個、委員會、Codex 完成調查，結果見上方「調查結果」；等擁有者決定修法
