import { describe, it, expect } from 'vitest';
import { nextShadowingMastery } from '../src/utils/shadowingMastery';
import { isShadowingPass } from '../src/utils/scoring';

// 跟讀評分後的熟練度（擁有者 2026-12-06 改規則，並同意修改本測試）：
//   總分 > 50 就通過、加這次的總分；上限 300（擁有者 2026-12-12 由 500 改 300，並同意修改本測試）；已超過 300 的舊資料不改寫（維持原值，算畢業）
//   （原本：內容 ≥ 70 且總分 ≥ 70；上限 1000）

const pass = { content: 92, fluency: 85, total: 89 };
const lowContentPass = { content: 30, fluency: 95, total: 55 };   // 內容低但總分 > 50：新規則照樣通過
const failTotal = { content: 80, fluency: 10, total: 50 };

describe('nextShadowingMastery', () => {
  it('前提：測試用分數的通過判斷與 isShadowingPass 一致', () => {
    expect(isShadowingPass(pass)).toBe(true);
    expect(isShadowingPass(lowContentPass)).toBe(true);
    expect(isShadowingPass(failTotal)).toBe(false);
  });

  it('通過：140 + 89 → 229，增加 89', () => {
    expect(nextShadowingMastery(140, pass)).toEqual({ mastery: 229, gain: 89 });
  });

  it('接近上限：280 + 90 → 300，實際只增加 20', () => {
    expect(nextShadowingMastery(280, { content: 95, fluency: 85, total: 90 })).toEqual({ mastery: 300, gain: 20 });
  });

  it('已經 300：維持 300，增加 0', () => {
    expect(nextShadowingMastery(300, pass)).toEqual({ mastery: 300, gain: 0 });
  });

  it('內容低但總分 > 50：照樣加總分', () => {
    expect(nextShadowingMastery(140, lowContentPass)).toEqual({ mastery: 195, gain: 55 });
  });

  it('總分 50（未超過 50）：不加分', () => {
    expect(nextShadowingMastery(340, failTotal)).toEqual({ mastery: 340, gain: 0 });
  });

  it('舊值超過 300（舊規則留下的，例如 800）且通過：不改寫，維持原值、增加 0', () => {
    expect(nextShadowingMastery(800, pass)).toEqual({ mastery: 800, gain: 0 });
  });

  it('舊值超過 300 但未通過：維持原值', () => {
    expect(nextShadowingMastery(1500, failTotal)).toEqual({ mastery: 1500, gain: 0 });
  });

  it('舊值缺少或不是數字 → 視為 0', () => {
    expect(nextShadowingMastery(undefined as unknown as number, pass)).toEqual({ mastery: 89, gain: 89 });
    expect(nextShadowingMastery(Number.NaN, pass)).toEqual({ mastery: 89, gain: 89 });
  });

  it('從 0 開始通過', () => {
    expect(nextShadowingMastery(0, { content: 70, fluency: 70, total: 70 })).toEqual({ mastery: 70, gain: 70 });
  });
});
