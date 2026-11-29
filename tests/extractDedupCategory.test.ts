import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// 擁有者 2026-11-29（小級）：萃取存檔比對時考慮類別；諺語與它裡面的片語不可被判成重複
const read = (f: string) => readFileSync(resolve(__dirname, '..', f), 'utf8');
const rel = async () => (await import('../netlify/shared/patternRelation')) as any;
const prompts = async () => (await import('../netlify/shared/prompts')) as any;

describe('類別不同、文字不同 → 不可判成重複（後端強制）', () => {
  const existing = [
    { id: 'e1', text: 'an early bird', meaningZh: '早起的人', category: 'phrase' },
    { id: 'e2', text: 'make a decision', meaningZh: '做決定', category: 'collocation' },
    { id: 'e3', text: 'be about to + V', meaningZh: '即將', category: 'structural' },
  ];
  const candidates = [
    { text: 'The early bird catches the worm', meaningZh: '早起的鳥兒有蟲吃', category: 'proverb' },
    { text: 'Make a decision', meaningZh: '做決定', category: 'phrase' },
    { text: 'be about to do', meaningZh: '即將', category: 'structural' },
    { text: 'early bird', meaningZh: '早起的人', category: 'phrase' },
    { text: 'The early bird gets the worm', meaningZh: '早起的鳥兒有蟲吃', category: 'phrase' },
  ];
  it('既有句型：諺語對片語的 duplicate 改成 variant；同類別照 AI 判斷', async () => {
    const { enforceCategoryRelations } = await rel();
    const out = enforceCategoryRelations([
      { index: 0, relation: 'duplicate', matchId: 'e1' },
      { index: 2, relation: 'duplicate', matchId: 'e3' },
    ], candidates, existing);
    expect(out[0]).toEqual({ index: 0, relation: 'variant', matchId: 'e1' });
    expect(out[1]).toEqual({ index: 2, relation: 'duplicate', matchId: 'e3' });
  });
  it('文字相同（只差大小寫、標點）時，類別不同仍算重複', async () => {
    const { enforceCategoryRelations } = await rel();
    const out = enforceCategoryRelations([{ index: 1, relation: 'duplicate', matchId: 'e2' }], candidates, existing);
    expect(out[0]).toEqual({ index: 1, relation: 'duplicate', matchId: 'e2' });
  });
  it('候選之間：類別不同、文字不同的 duplicate 改成 new（variant 只能對既有句型）', async () => {
    const { enforceCategoryRelations } = await rel();
    const out = enforceCategoryRelations([
      { index: 4, relation: 'duplicate', matchCandidateIndex: 0 },
      { index: 3, relation: 'duplicate', matchCandidateIndex: 0 },
    ], candidates, existing);
    expect(out[0]).toEqual({ index: 4, relation: 'new' });
    expect(out[1]).toEqual({ index: 3, relation: 'new' });
  });
  it('沒有類別（舊資料）時不改 AI 的判斷；variant、synonym、new 也不改', async () => {
    const { enforceCategoryRelations } = await rel();
    const noCat = [{ id: 'x', text: 'an early bird', meaningZh: '' }];
    expect(enforceCategoryRelations([{ index: 0, relation: 'duplicate', matchId: 'x' }], candidates, noCat))
      .toEqual([{ index: 0, relation: 'duplicate', matchId: 'x' }]);
    const keep = [{ index: 0, relation: 'synonym', matchId: 'e1' }, { index: 1, relation: 'new' }];
    expect(enforceCategoryRelations(keep, candidates, existing)).toEqual(keep);
  });
  it('sameNormalizedText：只比英文字母與數字，不分大小寫與標點', async () => {
    const { sameNormalizedText } = await rel();
    expect(sameNormalizedText('Make a decision!', 'make  a decision')).toBe(true);
    expect(sameNormalizedText('an early bird', 'The early bird catches the worm')).toBe(false);
  });
});

describe('比對提示詞與接線', () => {
  it('提示詞列出類別，並寫明不同類別互相包含時不可判重複', async () => {
    const { buildClassifyPatternsPrompt } = await prompts();
    const p = buildClassifyPatternsPrompt(
      [{ text: 'The early bird catches the worm', meaningZh: '早起的鳥兒有蟲吃', category: 'proverb' }],
      [{ id: 'e1', text: 'an early bird', meaningZh: '早起的人', category: 'phrase' }]
    );
    expect(p).toContain('The early bird catches the worm（早起的鳥兒有蟲吃）〔諺語〕');
    expect(p).toContain('[e1] an early bird（早起的人）〔片語〕');
    expect(p).toMatch(/類別不同.*不可標 duplicate/);
  });
  it('沒有類別時，句型列表與原本相同', async () => {
    const { buildClassifyPatternsPrompt } = await prompts();
    const p = buildClassifyPatternsPrompt([{ text: 'a', meaningZh: 'b' }], [{ id: 'e', text: 'c', meaningZh: 'd' }]);
    expect(p).toContain('0. a（b）\n');
    expect(p).toContain('[e] c（d）\n');
  });
  it('ai-text：類別選填、只收四種；結果經 enforceCategoryRelations', () => {
    const s = read('netlify/functions/ai-text.ts');
    expect(s).toContain("from '../shared/patternRelation'");
    expect(s).toMatch(/enforceCategoryRelations\(results, candidates, existing\)/);
    expect(s).toMatch(/c\.category === undefined \|\| PATTERN_CATEGORIES\.includes\(c\.category\)/);
    expect(s).toMatch(/e\.category === undefined \|\| PATTERN_CATEGORIES\.includes\(e\.category\)/);
  });
  it('前端：存檔比對時把候選與既有句型的類別一起送出', () => {
    const save = read('src/services/patternSave.ts');
    expect(save).toMatch(/category: c\.category/);
    expect(save).toMatch(/category: p\.category/);
    const g = read('src/services/gemini.ts');
    const fn = g.slice(g.indexOf('export async function classifyPatterns'));
    expect(fn.slice(0, 300)).toMatch(/category\?: string/);
  });
  it('萃取審查：第 3 項（互相涵蓋）不刪「完整諺語＋它裡面的慣用語」', async () => {
    const { buildReviewExtractionPrompt } = await prompts();
    const p = buildReviewExtractionPrompt('The early bird catches the worm, so I left early.', []);
    expect(p).toMatch(/第 3 項.*諺語.*兩個都保留/);
  });
});
