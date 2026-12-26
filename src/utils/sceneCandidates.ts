// 情境接話：出題目標與判定候選（語言模型改版 docs/plans/lm-revamp.md D「判定候選與出題目標分開」）
import type { LanguagePattern } from '../types';
import { effectiveReview } from './patternReview';
import { getSydneyCalendarDaysDiff, isSydneyDateReached } from './sydneyTime';
import { matchPattern } from './patternMatch';

export const MAX_SCENE_TARGETS = 3;
export const MAX_JUDGE_CANDIDATES = 15;

type P = Pick<LanguagePattern, 'id' | 'text' | 'category' | 'exampleSentences'> & Partial<Pick<LanguagePattern, 'review' | 'meaningZh' | 'usageContext'>>;

/** 正在練習的句型＝至少一句通過檢查 */
export const isPracticing = (p: P) => (p.exampleSentences || []).some(s => s.checked);

interface DueInfo<T> { p: T; dueAt: number; overdueDays: number }

/** 到期句型，依「過期天數多 → 到期日早」排序 */
export function dueSorted<T extends P>(patterns: T[], now: number, anchor: number): T[] {
  const due: DueInfo<T>[] = [];
  for (const p of patterns) {
    if (!isPracticing(p)) continue;
    const r = effectiveReview(p, anchor);
    if (!r || !isSydneyDateReached(r.dueAt, now)) continue;
    due.push({ p, dueAt: r.dueAt, overdueDays: getSydneyCalendarDaysDiff(r.dueAt, now) });
  }
  due.sort((a, b) => b.overdueDays - a.overdueDays || a.dueAt - b.dueAt || a.p.id.localeCompare(b.p.id));
  return due.map(d => d.p);
}

/** 出題目標（給對方說製造時機）：到期句型前 3 個 */
export function pickSceneTargets<T extends P>(patterns: T[], now: number, anchor: number, max: number = MAX_SCENE_TARGETS): T[] {
  return dueSorted(patterns, now, anchor).slice(0, max);
}

/**
 * 判定候選（給 sceneTurn，最多 15 個）：①逐字稿 full／proverb ②partial ③這張圖的出題目標 ④其他到期；依此順序截斷
 */
export function pickJudgeCandidates<T extends P>(transcript: string, patterns: T[], targets: T[], now: number, anchor: number, max: number = MAX_JUDGE_CANDIDATES): T[] {
  const practicing = patterns.filter(isPracticing);
  const strong: T[] = [];
  const weak: T[] = [];
  for (const p of practicing) {
    const m = matchPattern(p.text, transcript, p.category);
    if (m === 'full' || m === 'proverb') strong.push(p);
    else if (m === 'partial') weak.push(p);
  }
  const practicingIds = new Set(practicing.map(p => p.id));
  const out: T[] = [];
  const seen = new Set<string>();
  const add = (list: T[]) => {
    for (const p of list) {
      if (out.length >= max) return;
      if (seen.has(p.id) || !practicingIds.has(p.id)) continue;
      seen.add(p.id);
      out.push(p);
    }
  };
  add(strong);
  add(weak);
  add(targets);
  add(dueSorted(practicing, now, anchor));
  return out;
}
