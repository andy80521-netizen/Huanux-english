import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// PR #58 審查第 1 輪（Codex）：重新萃取同一句時，「同來源的變體＝重複」把諺語又改回重複
const mod = async () => (await import('../src/utils/patternRelation')) as any;

describe('同一句重新萃取', () => {
  const phrase = { text: 'an early bird', category: 'phrase' };
  const proverb = { text: 'The early bird catches the worm', category: 'proverb' };
  it('類別不同、文字不同 → 保留變體（兩個都留）', async () => {
    const { shouldTreatSameSourceVariantAsDuplicate } = await mod();
    expect(shouldTreatSameSourceVariantAsDuplicate(proverb, phrase, true)).toBe(false);
  });
  it('同類別 → 照原本規則當作重複；不是同一句 → 不當作重複', async () => {
    const { shouldTreatSameSourceVariantAsDuplicate } = await mod();
    expect(shouldTreatSameSourceVariantAsDuplicate({ text: 'be about to do', category: 'structural' }, { text: 'What [someone] is about to [verb] is...', category: 'structural' }, true)).toBe(true);
    expect(shouldTreatSameSourceVariantAsDuplicate(proverb, phrase, false)).toBe(false);
  });
  it('舊資料沒有類別 → 照原本規則', async () => {
    const { shouldTreatSameSourceVariantAsDuplicate } = await mod();
    expect(shouldTreatSameSourceVariantAsDuplicate({ text: 'a b' }, { text: 'a b c' }, true)).toBe(true);
  });
  it('patternSave 的同來源判斷經過 shouldTreatSameSourceVariantAsDuplicate', () => {
    const s = readFileSync(resolve(__dirname, '..', 'src/services/patternSave.ts'), 'utf8');
    expect(s).toMatch(/shouldTreatSameSourceVariantAsDuplicate\(c, target, isPatternFromSentence\(/);
  });
});

describe('前後端的文字比對相同', () => {
  it('sameNormalizedText 前端與後端輸出一致', async () => {
    const front = (await import('../src/utils/patternRelation')) as any;
    const back = (await import('../netlify/shared/patternRelation')) as any;
    const pairs: [string, string][] = [['Make a decision!', 'make  a decision'], ['an early bird', 'The early bird'], ["don't", 'dont'], ['', ' '], ['A-B', 'a b']];
    for (const [a, b] of pairs) expect(front.sameNormalizedText(a, b)).toBe(back.sameNormalizedText(a, b));
  });
});
