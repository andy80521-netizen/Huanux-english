// 自動練習的小判斷（docs/plans/auto-review-fixes.md；PR #60 第 2 輪），抽出來方便測試

/** 與 waitForMicLive 相同的門檻：高於 -80 dBFS 才算真的收到訊號（數位零是 -Infinity 或很低） */
export const MIC_SIGNAL_FLOOR_DB = -80;
export function isMicSignal(db: number): boolean {
    return Number.isFinite(db) && db > MIC_SIGNAL_FLOOR_DB;
}

/**
 * 熟練度存檔重試時，讀到的句子是不是「第一次其實已經提交」的結果：
 * 比對實際寫進去的值——沒有新的 nextAvailableAt 時，寫入保留的是舊值（不是 undefined）
 */
export function isSameCommittedMastery(
    current: { mastery?: number; nextAvailableAt?: number },
    prev: { oldMastery: number; newMastery: number; newNextAvailableAt?: number; oldNextAvailableAt?: number }
): boolean {
    if (prev.newMastery === prev.oldMastery) return false;   // 沒有變化：無法分辨，當成沒提交（重寫也是同一個值）
    const writtenNext = prev.newNextAvailableAt !== undefined ? prev.newNextAvailableAt : prev.oldNextAvailableAt;
    return (current.mastery || 0) === prev.newMastery && current.nextAvailableAt === writtenNext;
}
