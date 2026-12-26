// 今日複習：今天到期／過期的句型（語言模型改版 ④ E；只看句型的 review 排程）
import type { LanguagePattern } from '../types';
import { effectiveReview, isReviewOverdue } from './patternReview';
import { isSydneyDateReached, getSydneyCalendarDaysDiff } from './sydneyTime';
import { isPracticing } from './sceneCandidates';

export interface DueItem { pattern: LanguagePattern; dueAt: number; overdue: boolean; overdueDays: number }

export function todayDueList(patterns: LanguagePattern[], now: number, anchor: number): DueItem[] {
  const out: DueItem[] = [];
  for (const p of patterns) {
    if (!isPracticing(p)) continue;
    const r = effectiveReview(p, anchor);
    if (!r || !isSydneyDateReached(r.dueAt, now)) continue;
    out.push({ pattern: p, dueAt: r.dueAt, overdue: isReviewOverdue(r, now), overdueDays: getSydneyCalendarDaysDiff(r.dueAt, now) });
  }
  return out.sort((a, b) => b.overdueDays - a.overdueDays || a.dueAt - b.dueAt || a.pattern.id.localeCompare(b.pattern.id));
}

/** 還沒到期的句型：下次複習日最近的在前（給「接下來」清單） */
export function upcomingList(patterns: LanguagePattern[], now: number, anchor: number, max = 5): DueItem[] {
  const out: DueItem[] = [];
  for (const p of patterns) {
    if (!isPracticing(p)) continue;
    const r = effectiveReview(p, anchor);
    if (!r || isSydneyDateReached(r.dueAt, now)) continue;
    out.push({ pattern: p, dueAt: r.dueAt, overdue: false, overdueDays: 0 });
  }
  return out.sort((a, b) => a.dueAt - b.dueAt).slice(0, max);
}
