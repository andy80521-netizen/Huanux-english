import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// 擁有者 2026-12-06：影子跟讀熟練度——總分 > 50 就計算（加這次總分），滿分 1000 → 500；
// 擁有者 2026-12-12 再改為 300（並同意修改本測試）；超過 300 的舊資料不改寫，一律算畢業、畫面顯示 300
const read = (f: string) => readFileSync(resolve(__dirname, '..', f), 'utf8');

describe('規則常數', () => {
  it('滿分 300；通過門檻：總分超過 50', async () => {
    const mp = (await import('../src/utils/materialProgress')) as any;
    expect(mp.MASTERY_MAX).toBe(300);
    const sc = (await import('../src/utils/scoring')) as any;
    expect(sc.SHADOWING_PASS_ABOVE_TOTAL).toBe(50);
    expect(sc.SHADOWING_PASS_CONTENT).toBeUndefined();
  });
  it('自動跟讀：熟練度 ≥ 300 的句子略過', async () => {
    const { isAutoTarget } = (await import('../src/utils/autoShadowing')) as any;
    expect(isAutoTarget({ id: 'a', mastery: 299 })).toBe(true);
    expect(isAutoTarget({ id: 'a', mastery: 300 })).toBe(false);
    expect(isAutoTarget({ id: 'a', mastery: 800 })).toBe(false);
    expect(read('src/utils/autoShadowing.ts')).toMatch(/import \{ MASTERY_MAX \} from '\.\/materialProgress'/);
  });
});

describe('畫面顯示：超過 300 的舊資料顯示成 300', () => {
  it('displayShadowingMastery 封頂 300，缺值視為 0', async () => {
    const { displayShadowingMastery } = (await import('../src/utils/shadowingMastery')) as any;
    expect(displayShadowingMastery(800)).toBe(300);
    expect(displayShadowingMastery(220)).toBe(220);
    expect(displayShadowingMastery(undefined)).toBe(0);
  });
  it('跟讀畫面的熟練度數字都經過 displayShadowingMastery；沒通過的說明改成總分門檻', () => {
    const s = read('src/components/ShadowingPracticeView.tsx');
    expect(s).toMatch(/\{displayShadowingMastery\(mastery\)\}<span className="text-sm text-muted"> \/ \{MASTERY_MAX\}/);
    expect(s).toMatch(/displayShadowingMastery\(showGain \? masteryResult\.after : masteryResult\.before\)/);
    expect(s).toContain('總分要超過 ${SHADOWING_PASS_ABOVE_TOTAL} 分才會增加熟練度');
    expect(s).not.toContain('內容未達');
  });
});
