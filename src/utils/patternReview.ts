// 句型層級間隔複習（語言模型改版 docs/plans/lm-revamp.md B；擁有者 2026-12-26 核准）
import type { LanguagePattern, PatternExampleSentence, PatternReview } from '../types';
import { addSydneyCalendarDays, getSydneyCalendarDaysDiff, isSydneyDateReached } from './sydneyTime';

/** 間隔表（天）：level 0～5 */
export const REVIEW_INTERVALS = [2, 4, 8, 30, 90, 180] as const;
const MAX_LEVEL = REVIEW_INTERVALS.length - 1;
/** 過期超過幾天要特別標示 */
export const OVERDUE_DAYS = 7;
/** review.appliedTurnIds 最多保留幾筆 */
export const MAX_APPLIED_TURN_IDS = 30;

export type ReviewResult = 'correct' | 'hint' | 'wrong';
/** 情境接話／複述的判定：better＝用對但有更好的說法（算通過） */
export type PatternUseResult = 'correct' | 'better' | 'hint' | 'wrong';

const toCount = (x: unknown) => { const n = Number(x); return Number.isFinite(n) ? Math.max(0, Math.floor(n)) : 0; };
const clampLevel = (x: unknown) => Math.min(MAX_LEVEL, toCount(x));
const withLevel = (review: PatternReview, level: number, now: number, result: ReviewResult): PatternReview => ({
  ...review,
  level,
  dueAt: addSydneyCalendarDays(now, REVIEW_INTERVALS[level]),
  lastReviewedAt: now,
  lastResult: result,
});

/**
 * 套用一次判定。now 必須在寫入當下取得（不用畫面記住的日期）。
 * - 到期且用對 → 升一級
 * - 看提示後用對 → 不升級，以原間隔重排
 * - 用錯（不論是否到期）→ 退兩格（不低於 0）
 * - 未到期但用對 → review 不變（只加活用度）
 */
export function applyReviewResult(review: PatternReview, result: ReviewResult, now: number): PatternReview {
  const level = clampLevel(review.level);
  if (result === 'wrong') return withLevel(review, Math.max(0, level - 2), now, 'wrong');
  const due = isSydneyDateReached(review.dueAt, now);
  if (!due) return review;
  if (result === 'hint') return withLevel(review, level, now, 'hint');
  return withLevel(review, Math.min(MAX_LEVEL, level + 1), now, 'correct');
}

/** 過期超過 OVERDUE_DAYS 天（以雪梨日差計算） */
export function isReviewOverdue(review: PatternReview, now: number): boolean {
  return getSydneyCalendarDaysDiff(review.dueAt, now) > OVERDUE_DAYS;
}

/** 字串雜湊（FNV-1a，結果固定） */
function hashString(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** 改版前的舊句型：以錨點（REVAMP_START）起算，分散在 1～7 天後（同一句型結果固定） */
export function legacyVirtualDueAt(patternId: string, anchor: number): number {
  return addSydneyCalendarDays(anchor, (hashString(patternId) % 7) + 1);
}

const checkedCount = (sentences: PatternExampleSentence[] | undefined) => (sentences || []).filter(s => s.checked).length;

/** 句型目前的排程：有 review 就用；沒有但有已檢查句子 → 虛擬到期日；都沒有 → null（不是正在練習的句型） */
export function effectiveReview(
  pattern: Pick<LanguagePattern, 'id' | 'exampleSentences'> & { review?: PatternReview },
  anchor: number,
): PatternReview | null {
  if (pattern.review) {
    // ①～③ 之間造第一句的句型：排程早於改版上線、還沒被判定過 → 跟舊句型一樣分散到上線後 7 天內（第 ① 批審查留給 ③）
    const r = pattern.review;
    if (!r.lastReviewedAt && (Number(r.level) || 0) === 0 && typeof r.dueAt === 'number' && r.dueAt < anchor) {
      return { ...r, dueAt: Math.max(r.dueAt, legacyVirtualDueAt(pattern.id, anchor)) };
    }
    return r;
  }
  if (checkedCount(pattern.exampleSentences) === 0) return null;
  return { level: 0, dueAt: legacyVirtualDueAt(pattern.id, anchor) };
}

/** 造完第一句（已檢查句數 0→1）且還沒有 review → 隔天到期；其他情況 null */
export function firstReviewIfNeeded(
  before: PatternExampleSentence[],
  after: PatternExampleSentence[],
  existing: PatternReview | undefined,
  now: number,
): PatternReview | null {
  if (existing) return null;
  if (checkedCount(before) !== 0 || checkedCount(after) === 0) return null;
  return { level: 0, dueAt: addSydneyCalendarDays(now, 1) };
}

/**
 * 交易內計算一個句型的寫入內容（只有 appliedCount 與 review 兩個欄位）。
 * 同一個 turnId 已套用過 → null（防重試重複 +1、重複退兩格）。
 */
export function computePatternResultUpdate(
  data: Pick<LanguagePattern, 'id' | 'exampleSentences'> & { appliedCount?: number; review?: PatternReview },
  input: { result: PatternUseResult; turnId: string },
  now: number,
  anchor: number,
): { appliedCount: number; review: PatternReview } | null {
  const stored = data.review;
  // 沒有排程、也沒有已檢查句子 → 不是正在練習的句型，不建立排程（呼叫端應先篩選）
  if (!stored && checkedCount(data.exampleSentences) === 0) return null;
  const eff = stored && typeof stored.dueAt === 'number' && Number.isFinite(stored.dueAt) ? effectiveReview({ ...data, review: stored }, anchor) : null;
  const dueAt = eff ? eff.dueAt : legacyVirtualDueAt(data.id, anchor);
  const current: PatternReview = stored
    ? { ...stored, level: clampLevel(stored.level), dueAt, appliedTurnIds: Array.isArray(stored.appliedTurnIds) ? stored.appliedTurnIds : [] }
    : { level: 0, dueAt };
  if (current.appliedTurnIds?.includes(input.turnId)) return null;
  const reviewResult: ReviewResult = input.result === 'wrong' ? 'wrong' : input.result === 'hint' ? 'hint' : 'correct';
  const next = applyReviewResult(current, reviewResult, now);
  const turnIds = [...(current.appliedTurnIds || []), input.turnId].slice(-MAX_APPLIED_TURN_IDS);
  const applied = toCount(data.appliedCount) + (input.result === 'wrong' ? 0 : 1);
  return { appliedCount: applied, review: { ...next, appliedTurnIds: turnIds } };
}

/** 同一輪同一句型出現多次時合併成一筆：wrong ＞ hint ＞ better ＞ correct（看過提示就不算直接用對） */
const RESULT_PRIORITY: Record<PatternUseResult, number> = { wrong: 3, hint: 2, better: 1, correct: 0 };
export function mergePatternResults<T extends { patternId: string; result: PatternUseResult }>(results: T[]): T[] {
  const byId = new Map<string, T>();
  for (const r of results) {
    const prev = byId.get(r.patternId);
    if (!prev || RESULT_PRIORITY[r.result] > RESULT_PRIORITY[prev.result]) byId.set(r.patternId, r);
  }
  return [...byId.values()];
}

