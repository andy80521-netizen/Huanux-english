import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// 實作時自查：舊資料的類別值不認得時不送（後端會拒絕整個比對，變成全部不比對直接存）
const save = readFileSync(resolve(__dirname, '..', 'src/services/patternSave.ts'), 'utf8');

describe('patternSave 只送四種類別', () => {
  it('不認得的類別值不送出', () => {
    expect(save).toMatch(/const KNOWN_CATEGORIES = \['structural', 'phrase', 'collocation', 'proverb'\]/);
    expect(save).toMatch(/isKnownCategory\(c\.category\) \? \{ category: c\.category \}/);
    expect(save).toMatch(/isKnownCategory\(p\.category\) \? \{ category: p\.category \}/);
  });
});
