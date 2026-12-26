import { LanguagePattern } from '../types';

export type PatternStage = 'learning' | 'usable' | 'proficient' | 'mastered';
export type EarnedTier = 'usable' | 'proficient' | 'mastered';

// 深度階段門檻（活用度）：勳章房與階段標籤共用，不可隨意改值
export const STAGE_THRESHOLDS = { usable: 10, proficient: 40, mastered: 100 } as const;
const TIER_ORDER: EarnedTier[] = ['usable', 'proficient', 'mastered'];

/**
 * 活用度（語言模型改版 docs/plans/lm-revamp.md）：已通過檢查的句數＋情境接話／複述用對的次數。
 * 讀取時計算、不另存總數，舊句型不需改寫資料
 */
export function getUsageCount(pattern: Pick<LanguagePattern, 'exampleSentences'> & { appliedCount?: number }): number {
  const checked = (pattern.exampleSentences || []).filter(s => s.checked).length;
  const applied = Number(pattern.appliedCount);
  return checked + (Number.isFinite(applied) ? Math.max(0, Math.floor(applied)) : 0);
}

/** 活用度推算的階段 */
export function tierForUsage(n: number): EarnedTier | null {
  if (n >= STAGE_THRESHOLDS.mastered) return 'mastered';
  if (n >= STAGE_THRESHOLDS.proficient) return 'proficient';
  if (n >= STAGE_THRESHOLDS.usable) return 'usable';
  return null;
}
const rank = (t: EarnedTier | null | undefined) => (t ? TIER_ORDER.indexOf(t) : -1);

/** 「活用度推算」與「已記錄的勳章」取高者（刪句子讓活用度下降也不收回勳章） */
export function effectiveTier(pattern: Pick<LanguagePattern, 'exampleSentences'> & { appliedCount?: number; badgeTierEarned?: EarnedTier }): EarnedTier | null {
  const a = tierForUsage(getUsageCount(pattern));
  const b = pattern.badgeTierEarned && TIER_ORDER.includes(pattern.badgeTierEarned) ? pattern.badgeTierEarned : null;
  return rank(a) >= rank(b) ? a : b;
}

/** 寫入後的活用度跨過更高門檻 → 回傳要記錄的勳章；否則 null（只升不降） */
export function nextBadgeTierEarned(existing: EarnedTier | undefined, usageAfter: number): EarnedTier | null {
  const t = tierForUsage(usageAfter);
  return rank(t) > rank(existing) ? t : null;
}

// 深度階段：學習中 → 可用（10）→ 熟練（40）→ 精通（100）
export function getPatternStage(pattern: Pick<LanguagePattern, 'exampleSentences'> & { appliedCount?: number; badgeTierEarned?: EarnedTier }): { stage: PatternStage; label: string; className: string } {
  const t = effectiveTier(pattern);
  if (t === 'mastered') return { stage: 'mastered', label: '精通', className: 'bg-gold text-white dark:text-ground' };
  if (t === 'proficient') return { stage: 'proficient', label: '熟練', className: 'bg-accent text-on-accent' };
  if (t === 'usable') return { stage: 'usable', label: '可用', className: 'bg-accent-soft text-ink' };
  return { stage: 'learning', label: '學習中', className: 'bg-surface-2 text-muted border border-line' };
}
