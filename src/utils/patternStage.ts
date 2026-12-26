import { LanguagePattern } from '../types';

export type PatternStage = 'learning' | 'usable' | 'proficient' | 'mastered';

// 已精熟句數（mastery 達 1000）
export function getMasteredCount(pattern: Pick<LanguagePattern, 'exampleSentences'>): number {
  return (pattern.exampleSentences || []).filter(s => s.checked && (s.mastery || 0) >= 1000).length;
}

// 深度階段門檻（精熟句數）：勳章房與階段標籤共用，不可隨意改值
export const STAGE_THRESHOLDS = { usable: 10, proficient: 40, mastered: 100 } as const;

// 深度階段：未滿 10 句＝學習中；10 句＝可用（第 1 組全精熟）；40 句＝熟練；100 句＝精通
export function getPatternStage(pattern: Pick<LanguagePattern, 'exampleSentences'>): { stage: PatternStage; label: string; className: string } {
  const n = getMasteredCount(pattern);
  if (n >= STAGE_THRESHOLDS.mastered) return { stage: 'mastered', label: '精通', className: 'bg-gold text-white dark:text-ground' };
  if (n >= STAGE_THRESHOLDS.proficient) return { stage: 'proficient', label: '熟練', className: 'bg-accent text-on-accent' };
  if (n >= STAGE_THRESHOLDS.usable) return { stage: 'usable', label: '可用', className: 'bg-accent-soft text-ink' };
  return { stage: 'learning', label: '學習中', className: 'bg-surface-2 text-muted border border-line' };
}

/**
 * 活用度（語言模型改版 docs/plans/lm-revamp.md）：已通過檢查的句數＋情境接話／複述用對的次數。
 * 讀取時計算、不另存總數，舊句型不需改寫資料。第 ④ 批起勳章與階段改看這個值；getMasteredCount 保留到 ④。
 */
export function getUsageCount(pattern: Pick<LanguagePattern, 'exampleSentences'> & { appliedCount?: number }): number {
  const checked = (pattern.exampleSentences || []).filter(s => s.checked).length;
  const applied = Number(pattern.appliedCount);
  return checked + (Number.isFinite(applied) ? Math.max(0, Math.floor(applied)) : 0);
}
