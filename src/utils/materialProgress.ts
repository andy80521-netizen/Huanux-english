/** 熟練度達到這個值的句子算「畢業」（影子跟讀；擁有者 2026-12-06 由 1000 改 500、2026-12-12 改 300；舊資料超過 300 不改寫，一律算畢業） */
export const MASTERY_MAX = 300;

type SentenceLike = { mastery?: number; deleted?: boolean };

/**
 * 教材進度：只算未刪除的句子；熟練度 ≥ MASTERY_MAX（300）算畢業。
 * 教材列表與詳情頁共用，確保兩邊數字一致。
 */
export function materialProgress(sentences: ReadonlyArray<SentenceLike> | null | undefined): { total: number; completed: number } {
  let total = 0;
  let completed = 0;
  for (const s of sentences ?? []) {
    if (s.deleted) continue;
    total += 1;
    if (isSentenceCompleted(s)) completed += 1;
  }
  return { total, completed };
}

/** 這一句是否已完成（熟練度 ≥ 300；缺值當 0）。教材詳情的「已完成」分頁、進度、下一句共用 */
export function isSentenceCompleted(s: SentenceLike | null | undefined): boolean {
  const m = s && Number.isFinite(s.mastery) ? (s.mastery as number) : 0;
  return m >= MASTERY_MAX;
}

/** 跟讀練習「下一句」：往後找第一句沒刪除、沒完成的句子；沒有回傳 -1（擁有者 2026-12-12：跳過已完成） */
export function nextPracticeIndex(sentences: ReadonlyArray<SentenceLike>, from: number): number {
  for (let i = from + 1; i < sentences.length; i += 1) {
    const s = sentences[i];
    if (!s.deleted && !isSentenceCompleted(s)) return i;
  }
  return -1;
}
