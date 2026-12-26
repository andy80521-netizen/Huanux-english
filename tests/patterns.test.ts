import { describe, expect, it } from 'vitest';
import { interleaveByKey } from '../src/utils/interleave';
import type { LanguagePattern } from '../src/types';

const sentence = (groupIndex: number, mastery: number, checked = true) =>
  ({ groupIndex, mastery, checked }) as unknown as LanguagePattern['exampleSentences'][number];

const pattern = (sentences: ReturnType<typeof sentence>[], unlockedGroups = 0) =>
  ({ exampleSentences: sentences, unlockedGroups }) as unknown as LanguagePattern;

const group = (g: number, mastery: number, count = 10) => Array.from({ length: count }, () => sentence(g, mastery));

// 精熟句數、階段與組別解鎖測試已隨語言模型改版第 ④ 批移除（階段改看活用度，見 tests/lmRevampSwitch.test.ts；擁有者 2026-12-26 同意，盤點 S-7）

describe('interleaveByKey', () => {
  it('不會遺漏或重複任何項目', () => {
    const items = ['a1', 'a2', 'a3', 'b1', 'b2', 'c1'];
    const out = interleaveByKey(items, (s) => s[0]);
    expect([...out].sort()).toEqual([...items].sort());
  });

  it('能交錯時，相鄰項目不屬於同一組', () => {
    const items = ['a1', 'a2', 'b1', 'b2', 'c1', 'c2'];
    for (let t = 0; t < 50; t++) {
      const out = interleaveByKey(items, (s) => s[0]);
      for (let i = 1; i < out.length; i++) expect(out[i][0]).not.toBe(out[i - 1][0]);
    }
  });

  it('第一項避開 initialLastKey', () => {
    for (let t = 0; t < 30; t++) {
      expect(interleaveByKey(['a1', 'b1'], (s) => s[0], 'a')[0]).toBe('b1');
    }
  });
});
