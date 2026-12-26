import { LanguagePattern } from '../types';
import { getUsageCount, effectiveTier, STAGE_THRESHOLDS, type EarnedTier } from './patternStage';

// 勳章房：只讀計算，門檻沿用 STAGE_THRESHOLDS（10／40／100），看活用度（語言模型改版 ④）；已取得的勳章保留

export type BadgeTier = '可用' | '熟練' | '精通';

export const BADGE_TIERS: ReadonlyArray<{ tier: BadgeTier; target: number; key: EarnedTier }> = [
  { tier: '可用', target: STAGE_THRESHOLDS.usable, key: 'usable' },
  { tier: '熟練', target: STAGE_THRESHOLDS.proficient, key: 'proficient' },
  { tier: '精通', target: STAGE_THRESHOLDS.mastered, key: 'mastered' },
];

export interface BadgeSummary { usable: number; proficient: number; mastered: number }

export interface BadgeRow {
  pattern: LanguagePattern;
  /** 活用度（getUsageCount） */
  usage: number;
  /** 目前取得的最高勳章（活用度推算與已記錄取高者）；還沒有為 null */
  tier: BadgeTier | null;
  /** 下一個門檻；三枚都已取得為 null */
  next: { tier: BadgeTier; target: number } | null;
  /** 距離下一個門檻還差多少活用度；沒有下一個門檻為 0 */
  remaining: number;
}

export interface NextBadge { pattern: LanguagePattern; tier: BadgeTier; target: number; remaining: number }

const byText = (a: LanguagePattern, b: LanguagePattern) => (a.text || '').localeCompare(b.text || '', 'en');
const tierIndex = (p: LanguagePattern) => BADGE_TIERS.findIndex(t => t.key === effectiveTier(p));

function toRow(pattern: LanguagePattern): BadgeRow {
  const usage = getUsageCount(pattern);
  const idx = tierIndex(pattern);
  const nextTier = BADGE_TIERS[idx + 1] || null;
  return {
    pattern,
    usage,
    tier: idx >= 0 ? BADGE_TIERS[idx].tier : null,
    next: nextTier ? { tier: nextTier.tier, target: nextTier.target } : null,
    remaining: nextTier ? Math.max(0, nextTier.target - usage) : 0,
  };
}

/** 達到各門檻的句型數（累計：精通的句型也算在可用、熟練） */
export function badgeSummary(patterns: LanguagePattern[]): BadgeSummary {
  const sum = { usable: 0, proficient: 0, mastered: 0 };
  for (const p of patterns) {
    const i = tierIndex(p);
    if (i >= 0) sum.usable++;
    if (i >= 1) sum.proficient++;
    if (i >= 2) sum.mastered++;
  }
  return sum;
}

/** 所有句型：活用度高的在前，同分依句型文字（英文規則）；不改動傳入的陣列 */
export function badgeRows(patterns: LanguagePattern[]): BadgeRow[] {
  return patterns.map(toRow).sort((a, b) => b.usage - a.usage || byText(a.pattern, b.pattern));
}

/** 最快拿到的下一枚勳章：差最少 → 活用度高 → 句型文字；沒有句型或全部精通時為 null */
export function nextBadge(patterns: LanguagePattern[]): NextBadge | null {
  const candidates = patterns.map(toRow).filter((r) => r.next !== null);
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => a.remaining - b.remaining || b.usage - a.usage || byText(a.pattern, b.pattern));
  const best = candidates[0];
  return { pattern: best.pattern, tier: best.next!.tier, target: best.next!.target, remaining: best.remaining };
}
