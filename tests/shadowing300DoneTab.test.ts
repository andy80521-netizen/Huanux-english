import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// 擁有者 2026-12-12：影子跟讀 300 分就是滿分；達 300 的句子移到該單元的「已完成」分頁
// 決定：練習畫面「下一句」跳過已完成；已完成的句子仍可跟讀（分數維持 300）；超過 300 的舊資料不改寫、算完成、顯示 300

const read = (f: string) => readFileSync(resolve(__dirname, '..', f), 'utf8');
const s = (mastery: number | undefined, deleted = false) => ({ mastery, deleted });

describe('完成判斷與下一句', () => {
  it('滿分 300；≥ 300 算完成，缺值當 0', async () => {
    const mp = (await import('../src/utils/materialProgress')) as any;
    expect(mp.MASTERY_MAX).toBe(300);
    expect(mp.isSentenceCompleted(s(299))).toBe(false);
    expect(mp.isSentenceCompleted(s(300))).toBe(true);
    expect(mp.isSentenceCompleted(s(1000))).toBe(true);
    expect(mp.isSentenceCompleted(s(undefined))).toBe(false);
    expect(mp.isSentenceCompleted({ mastery: NaN })).toBe(false);
  });

  it('下一句：往後找第一句「沒刪除、沒完成」；沒有就回傳 -1', async () => {
    const { nextPracticeIndex } = (await import('../src/utils/materialProgress')) as any;
    const list = [s(0), s(300), s(0, true), s(120), s(500), s(10)];
    expect(nextPracticeIndex(list, 0)).toBe(3);
    expect(nextPracticeIndex(list, 3)).toBe(5);
    expect(nextPracticeIndex(list, 5)).toBe(-1);
    // 從已完成的句子（已完成分頁）出發：也跳到後面第一句未完成
    expect(nextPracticeIndex(list, 1)).toBe(3);
    expect(nextPracticeIndex([s(300), s(300)], 0)).toBe(-1);
  });
});

describe('教材詳情：練習中／已完成分頁', () => {
  const src = read('src/components/MaterialDetailView.tsx');
  it('句子上方有兩個分頁，已完成顯示句數', () => {
    expect(src).toMatch(/SegmentedControl<SentenceTab>/);
    expect(src).toContain("{ value: 'active', label: '練習中' }");
    expect(src).toMatch(/\{ value: 'done', label: `已完成（\$\{doneIndices\.length\}）` \}/);
    expect(src).toMatch(/useState<SentenceTab>\('active'\)/);
  });
  it('列表依分頁篩選（用 isSentenceCompleted）', () => {
    expect(src).toMatch(/const doneIndices = activeIndices\.filter\(i => isSentenceCompleted\(material\.sentences\[i\]\)\)/);
    expect(src).toMatch(/const practicingIndices = activeIndices\.filter\(i => !isSentenceCompleted\(material\.sentences\[i\]\)\)/);
    expect(src).toMatch(/\(sentenceTab === 'done' \? doneIndices : practicingIndices\)\.map\(/);
  });
  it('分頁空的時候有說明', () => {
    expect(src).toContain('這個單元的句子都完成了');
    expect(src).toContain('熟練度達 300 的句子會移到這裡');
  });
  it('句號維持原本的編號；已完成的句子仍有「跟讀」；熟練度顯示封頂 300', () => {
    expect(src).toContain('activeIndices.indexOf(i) + 1');
    expect(src).toMatch(/\{displayShadowingMastery\(mastery\)\}/);
    expect(src).not.toMatch(/\{isCompleted \? null : <Button[^>]*跟讀/);
  });
  it('練習畫面的下一句跳過已完成；沒有下一句時當作最後一句', () => {
    expect(src).toMatch(/const next = nextPracticeIndex\(material\.sentences, prev\);/);
    expect(src).toMatch(/return next !== -1 \? next : prev;/);
    expect(src).toMatch(/isLastSentence=\{nextPracticeIndex\(material\.sentences, practiceIndex\) === -1\}/);
  });
});

describe('畫面文字', () => {
  it('練習畫面顯示 / 300（沿用 MASTERY_MAX）', () => {
    expect(read('src/components/ShadowingPracticeView.tsx')).toMatch(/\{displayShadowingMastery\(mastery\)\}<span className="text-sm text-muted"> \/ \{MASTERY_MAX\}/);
  });
});
