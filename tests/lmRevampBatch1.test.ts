import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { getUsageCount } from '../src/utils/patternStage';
import {
  REVIEW_INTERVALS, applyReviewResult, legacyVirtualDueAt, effectiveReview, isReviewOverdue,
  firstReviewIfNeeded, computePatternResultUpdate, MAX_APPLIED_TURN_IDS,
} from '../src/utils/patternReview';
import { addSydneyCalendarDays, getSydneyCalendarDaysDiff, getSydneyDateString } from '../src/utils/sydneyTime';
import type { LanguagePattern, PatternExampleSentence } from '../src/types';

// 規劃：docs/plans/lm-revamp.md 第 ① 批（擁有者 2026-12-26 核准）
const read = (f: string) => readFileSync(resolve(__dirname, '..', f), 'utf8');
const DAY = 24 * 3600 * 1000;
// 2026-12-27 雪梨下午 1 點
const NOW = Date.UTC(2026, 11, 27, 2, 0, 0);
const sent = (over: Partial<PatternExampleSentence> = {}): PatternExampleSentence =>
  ({ id: 'p_0_0', text: 'x', checked: true, groupIndex: 0, mastery: 0, attemptCount: 0, ...over });
const daysFrom = (ts: number) => getSydneyCalendarDaysDiff(NOW, ts);

describe('驗收 1：活用度＝已通過檢查句數＋appliedCount', () => {
  it('舊句型沒有 appliedCount → 只算已檢查句數', () => {
    const p = { exampleSentences: [sent(), sent({ checked: false }), sent()] } as Pick<LanguagePattern, 'exampleSentences' | 'appliedCount'>;
    expect(getUsageCount(p)).toBe(2);
  });
  it('有 appliedCount → 相加；mastery 不影響', () => {
    const p = { exampleSentences: [sent({ mastery: 1000 }), sent({ mastery: 0 })], appliedCount: 5 };
    expect(getUsageCount(p)).toBe(7);
  });
  it('沒有句子 → 0', () => {
    expect(getUsageCount({ exampleSentences: [] })).toBe(0);
  });
});

describe('驗收 2：間隔複習規則', () => {
  it('間隔表', () => {
    expect(REVIEW_INTERVALS).toEqual([2, 4, 8, 30, 90, 180]);
  });
  it('擁有者核准的例子：第一次到期用對 → 4 → 8 → 30 → 90 → 180，之後維持 180', () => {
    let review = { level: 0, dueAt: NOW };
    let now = NOW;
    const gaps: number[] = [];
    for (let i = 0; i < 6; i++) {
      const next = applyReviewResult(review, 'correct', now);
      gaps.push(getSydneyCalendarDaysDiff(now, next.dueAt));
      review = next;
      now = next.dueAt + 3 * 3600 * 1000;   // 到期日當天
    }
    expect(gaps).toEqual([4, 8, 30, 90, 180, 180]);
  });
  it('在 30 天那級用錯 → 退兩格，4 天後', () => {
    const next = applyReviewResult({ level: 3, dueAt: NOW }, 'wrong', NOW);
    expect(next.level).toBe(1);
    expect(daysFrom(next.dueAt)).toBe(4);
    expect(next.lastResult).toBe('wrong');
  });
  it('未到期也用錯 → 一樣退兩格（擁有者確認）', () => {
    const next = applyReviewResult({ level: 4, dueAt: addSydneyCalendarDays(NOW, 20) }, 'wrong', NOW);
    expect(next.level).toBe(2);
    expect(daysFrom(next.dueAt)).toBe(8);
  });
  it('用錯不會低於 level 0（2 天）', () => {
    const next = applyReviewResult({ level: 1, dueAt: NOW }, 'wrong', NOW);
    expect(next.level).toBe(0);
    expect(daysFrom(next.dueAt)).toBe(2);
  });
  it('看提示後用對 → 不升級，以原間隔重排', () => {
    const next = applyReviewResult({ level: 2, dueAt: NOW }, 'hint', NOW);
    expect(next.level).toBe(2);
    expect(daysFrom(next.dueAt)).toBe(8);
    expect(next.lastResult).toBe('hint');
  });
  it('未到期但用對 → review 完全不變', () => {
    const review = { level: 2, dueAt: addSydneyCalendarDays(NOW, 3) };
    expect(applyReviewResult(review, 'correct', NOW)).toEqual(review);
  });
  it('到期判斷依雪梨日：到期日當天早上就算到期', () => {
    const dueToday = addSydneyCalendarDays(NOW, 0);
    const morning = Date.UTC(2026, 11, 26, 20, 0, 0);   // 雪梨 12/27 早上 7 點
    expect(getSydneyDateString(morning)).toBe('2026-12-27');
    expect(applyReviewResult({ level: 0, dueAt: dueToday }, 'correct', morning).level).toBe(1);
  });
  it('過期超過 7 天才算過期（雪梨日差）', () => {
    expect(isReviewOverdue({ level: 0, dueAt: addSydneyCalendarDays(NOW, -7) }, NOW)).toBe(false);
    expect(isReviewOverdue({ level: 0, dueAt: addSydneyCalendarDays(NOW, -8) }, NOW)).toBe(true);
  });
});

describe('驗收 3：舊句型的虛擬第一次到期日', () => {
  const ANCHOR = Date.UTC(2027, 0, 5, 2, 0, 0);
  it('以傳入錨點計算、落在錨點後 1～7 天、同一句型結果固定', () => {
    const ids = Array.from({ length: 40 }, (_, i) => `pat${i}`);
    const days = ids.map(id => getSydneyCalendarDaysDiff(ANCHOR, legacyVirtualDueAt(id, ANCHOR)));
    days.forEach(d => { expect(d).toBeGreaterThanOrEqual(1); expect(d).toBeLessThanOrEqual(7); });
    expect(new Set(days).size).toBeGreaterThan(3);   // 有分散
    expect(legacyVirtualDueAt('pat3', ANCHOR)).toBe(legacyVirtualDueAt('pat3', ANCHOR));
  });
  it('隔天再讀結果不變（不以今天起算）', () => {
    const p = { id: 'abc', exampleSentences: [sent()] };
    const a = effectiveReview(p, ANCHOR);
    const b = effectiveReview(p, ANCHOR);
    expect(a).toEqual(b);
    expect(a?.dueAt).toBe(legacyVirtualDueAt('abc', ANCHOR));
  });
  it('已有 review → 用它；沒有已檢查句子 → 沒有排程', () => {
    expect(effectiveReview({ id: 'x', exampleSentences: [sent()], review: { level: 3, dueAt: 123 } }, ANCHOR)).toEqual({ level: 3, dueAt: 123 });
    expect(effectiveReview({ id: 'x', exampleSentences: [sent({ checked: false })] }, ANCHOR)).toBeNull();
  });
});

describe('驗收 4：交易寫入的計算（純函式）', () => {
  const base = { id: 'pa', exampleSentences: [sent()], appliedCount: 2, review: { level: 1, dueAt: NOW } };
  it('用對：appliedCount +1、review 依規則、只回傳 appliedCount 與 review 兩個欄位', () => {
    const u = computePatternResultUpdate(base, { result: 'correct', turnId: 's1:0:0' }, NOW, NOW)!;
    expect(Object.keys(u).sort()).toEqual(['appliedCount', 'review']);
    expect(u.appliedCount).toBe(3);
    expect(u.review.level).toBe(2);
    expect(u.review.appliedTurnIds).toEqual(['s1:0:0']);
  });
  it('🟡 better 與看提示也 +1；用錯不加', () => {
    expect(computePatternResultUpdate(base, { result: 'better', turnId: 't1' }, NOW, NOW)!.appliedCount).toBe(3);
    expect(computePatternResultUpdate(base, { result: 'hint', turnId: 't2' }, NOW, NOW)!.appliedCount).toBe(3);
    const w = computePatternResultUpdate(base, { result: 'wrong', turnId: 't3' }, NOW, NOW)!;
    expect(w.appliedCount).toBe(2);
    expect(w.review.level).toBe(0);
  });
  it('同一個 turnId 重複套用 → null（不再 +1、不再退兩格）', () => {
    const once = computePatternResultUpdate(base, { result: 'wrong', turnId: 'dup' }, NOW, NOW)!;
    const after = { ...base, appliedCount: once.appliedCount, review: once.review };
    expect(computePatternResultUpdate(after, { result: 'wrong', turnId: 'dup' }, NOW, NOW)).toBeNull();
  });
  it('舊句型沒有 review → 以虛擬到期日為起點計算', () => {
    const ANCHOR = Date.UTC(2026, 11, 20, 2, 0, 0);
    const legacy = { id: 'old', exampleSentences: [sent()] };
    const u = computePatternResultUpdate(legacy, { result: 'correct', turnId: 'x' }, NOW, ANCHOR)!;
    expect(u.appliedCount).toBe(1);
    expect(u.review.level).toBe(1);   // 虛擬到期日最晚 12/27，已到期 → 升級
  });
  it(`appliedTurnIds 最多保留 ${MAX_APPLIED_TURN_IDS} 筆（最新的）`, () => {
    let data: any = { ...base, review: { ...base.review, appliedTurnIds: Array.from({ length: MAX_APPLIED_TURN_IDS }, (_, i) => `old${i}`) } };
    const u = computePatternResultUpdate(data, { result: 'correct', turnId: 'newest' }, NOW, NOW)!;
    expect(u.review.appliedTurnIds).toHaveLength(MAX_APPLIED_TURN_IDS);
    expect(u.review.appliedTurnIds!.at(-1)).toBe('newest');
    expect(u.review.appliedTurnIds).not.toContain('old0');
  });
  it('交易函式：只 update 新欄位、找不到的句型略過', () => {
    const src = read('src/services/patternReviewWrites.ts');
    expect(src).toMatch(/runTransaction\(/);
    expect(src).toMatch(/computePatternResultUpdate\(/);
    expect(src).toMatch(/tx\.update\(/);
    expect(src).not.toMatch(/tx\.set\(/);
    expect(src).toMatch(/if \(!snap\.exists\(\)\) (continue|return)/);
  });
});

describe('驗收 5：造完第一句隔天到期', () => {
  it('已檢查句數 0→1 且沒有 review → 隔天到期、level 0', () => {
    const r = firstReviewIfNeeded([], [sent()], undefined, NOW)!;
    expect(r.level).toBe(0);
    expect(daysFrom(r.dueAt)).toBe(1);
  });
  it('已有 review、或原本已有已檢查句子（舊句型）、或新句子未通過檢查 → 不寫', () => {
    expect(firstReviewIfNeeded([], [sent()], { level: 2, dueAt: 1 }, NOW)).toBeNull();
    expect(firstReviewIfNeeded([sent()], [sent(), sent({ id: 'p_0_1' })], undefined, NOW)).toBeNull();
    expect(firstReviewIfNeeded([], [sent({ checked: false })], undefined, NOW)).toBeNull();
  });
  it('updatePatternSentences 在同一筆交易判斷並寫入 review', () => {
    const src = read('src/services/sentenceWrites.ts');
    expect(src).toMatch(/firstReviewIfNeeded\(/);
    expect(src).toMatch(/review:/);
  });
});

describe('驗收 6：刪除句型一併刪 usages', () => {
  it('deletePattern 刪 usages 子集合', () => {
    const src = read('src/services/patternDelete.ts');
    expect(src).toMatch(/\/usages`/);
  });
});


// ── 審查後補充（第 1 輪）──
import { mergePatternResults } from '../src/utils/patternReview';

describe('審查補充：異常資料與同輪重複', () => {
  it('appliedCount 非數字 → 當 0，不寫 NaN', () => {
    expect(getUsageCount({ exampleSentences: [sent()], appliedCount: 'abc' as any })).toBe(1);
    const u = computePatternResultUpdate({ id: 'a', exampleSentences: [sent()], appliedCount: {} as any, review: { level: 0, dueAt: NOW } }, { result: 'correct', turnId: 't' }, NOW, NOW)!;
    expect(u.appliedCount).toBe(1);
  });
  it('review.dueAt 不是數字 → 退回虛擬到期日；level 字串可轉換', () => {
    const u = computePatternResultUpdate({ id: 'a', exampleSentences: [sent()], review: { level: '2' as any, dueAt: 'x' as any } }, { result: 'wrong', turnId: 't' }, NOW, NOW)!;
    expect(u.review.level).toBe(0);
    expect(Number.isFinite(u.review.dueAt)).toBe(true);
  });
  it('沒有已檢查句子也沒有 review → 不建立排程', () => {
    expect(computePatternResultUpdate({ id: 'a', exampleSentences: [] }, { result: 'correct', turnId: 't' }, NOW, NOW)).toBeNull();
  });
  it('同一句型同輪多筆 → 合併，wrong ＞ hint ＞ better ＞ correct', () => {
    const m = mergePatternResults([
      { patternId: 'a', result: 'correct' as const }, { patternId: 'a', result: 'hint' as const },
      { patternId: 'b', result: 'better' as const }, { patternId: 'b', result: 'wrong' as const },
    ]);
    expect(m).toEqual([{ patternId: 'a', result: 'hint' }, { patternId: 'b', result: 'wrong' }]);
  });
  it('刪除句型：usages 讀取失敗不擋住刪除', () => {
    expect(read('src/services/patternDelete.ts')).toMatch(/catch \(e\)/);
  });
});
