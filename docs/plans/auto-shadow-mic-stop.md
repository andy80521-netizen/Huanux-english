# 規劃：自動跟讀一直出現「麥克風暫停了，自動跟讀已停止」

- **級別**：診斷階段（原因確定後再定級；擁有者 2026-12-21 要求開委員會與子代理檢查原因）
- **PR**：#70
- **狀態**：診斷中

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
- `docs/plans/auto-shadowing.md`
- `docs/plans/mic-warmup.md`
- `docs/plans/review-fixes-50-51.md`
- `docs/ai-lessons.md`

## 需要的證據
- 擁有者下次出現時按「複製診斷紀錄」貼回（已請擁有者提供）
- 是否戴耳機、跟讀幾句後出現、當時有無通知

## 做法
（原因確定後填寫）

## 驗收條件
（原因確定後填寫）

## 手動試用步驟

## 不要做的事
- 在找到原因前不修改程式

## 資料相容與備份（改到 Firestore 資料結構時必填）
- 不涉及資料

## 新增套件（若有，需擁有者核准）
無

## 決策紀錄

## 進度紀錄
- 2026-12-21：建立診斷文件；請擁有者提供診斷紀錄
