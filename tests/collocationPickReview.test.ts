import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// PR #55 審查第 1 輪（Codex）：沒選語組時 undefined 與 null 比較不相等，示範例句的檢查結果被清掉
const read = (f: string) => readFileSync(resolve(__dirname, '..', f), 'utf8');

describe('沒選語組一律用 null 比較', () => {
  it('collocationIdOf：沒選（null／undefined）都回 null', async () => {
    const { collocationIdOf } = (await import('../src/utils/collocationUse')) as any;
    expect(collocationIdOf(null)).toBeNull();
    expect(collocationIdOf(undefined)).toBeNull();
    expect(collocationIdOf({ id: 'c1', text: 'make a decision' })).toBe('c1');
    expect(collocationIdOf(null) === collocationIdOf(undefined)).toBe(true);
  });
  it('造句畫面不再直接用 ?.id 比較語組', () => {
    const s = read('src/components/LanguageModelPracticeView.tsx');
    expect(s).not.toMatch(/selectedCollocationRef\.current\?\.id/);
    expect(s).not.toMatch(/sel\?\.id/);
    expect((s.match(/collocationIdOf\(/g) || []).length).toBeGreaterThanOrEqual(6);
  });
});
