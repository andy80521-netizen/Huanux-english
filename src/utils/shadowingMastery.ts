import { isShadowingPass } from './scoring';
import { MASTERY_MAX } from './materialProgress';

/**
 * 跟讀評分後的新熟練度（擁有者 2026-12-06）：
 * 總分 > 50 就通過、加這次的總分，上限 300；gain 是新舊值的差。
 * 舊規則留下、已超過 300 的值不改寫（維持原值、增加 0），一律算畢業。
 * 評分時只算一次，寫入 Firestore 與畫面顯示都用這份結果。
 */
export function nextShadowingMastery<S extends { content: number; total: number }>(
  current: number,
  scores: S,
): { mastery: number; gain: number } {
  const base = Number.isFinite(current) ? current : 0;
  if (!isShadowingPass(scores) || base >= MASTERY_MAX) return { mastery: base, gain: 0 };
  const mastery = Math.min(MASTERY_MAX, base + scores.total);
  return { mastery, gain: mastery - base };
}

/** 畫面顯示用：超過 300 的舊資料顯示成 300；缺值視為 0 */
export function displayShadowingMastery(m: number | undefined | null): number {
  const v = Number.isFinite(m) ? (m as number) : 0;
  return Math.min(MASTERY_MAX, Math.max(0, v));
}
