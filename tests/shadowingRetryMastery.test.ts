import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// 擁有者 2026-12-12：跟讀完按「再念一次」，剛剛的分數要算進熟練度、不可消失
// 原因：新熟練度用畫面上的舊值計算，畫面還沒更新就再念一次 → 下一次存檔蓋掉上一次加的分數
// 修正：存檔交易內以資料庫最新的熟練度計算

describe('跟讀畫面：存檔交易內計算', () => {
  const src = readFileSync(resolve(__dirname, '../src/components/ShadowingPracticeView.tsx'), 'utf8');
  const start = src.indexOf('const runScoring = async');
  const body = src.slice(start, src.indexOf('setPracticeState(\'scored\')', start));
  it('交易內從 latest 找這一句、用它的熟練度呼叫 nextShadowingMastery；不再用畫面上的 sentence.mastery 計算', () => {
    const tx = body.slice(body.indexOf('runTransaction(db, async (tx) => {'));
    expect(tx).toMatch(/const current = latest\.find\(s => s\.id === sentence\.id\);\s*if \(!current\) return;/);
    expect(tx).toMatch(/nextShadowingMastery\(current\.mastery, scores\)/);
    expect(tx).toMatch(/s\.id === sentence\.id \? \{ \.\.\.s, mastery: newMastery, lastScores \} : s/);
    expect(body).not.toMatch(/nextShadowingMastery\(before, scores\)/);
    expect(body).not.toMatch(/sentence\.mastery/);
  });
  it('畫面顯示與自動跟讀摘要用交易實際寫入的結果', () => {
    expect(body).toMatch(/setMasteryResult\(committed\)/);
    expect(body).toMatch(/gained: committed\?\.gain \?\? 0/);
  });
});
