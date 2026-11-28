import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// 規劃：docs/plans/review-auto-and-proverb.md ② 語組改為造句時選用（擁有者 2026-11-28 核准）
const read = (f: string) => readFileSync(resolve(__dirname, '..', f), 'utf8');
const use = async () => (await import('../src/utils/collocationUse')) as any;
const backend = async () => (await import('../netlify/shared/collocationCheck')) as any;
const prompts = async () => (await import('../netlify/shared/prompts')) as any;
const count = (s: string, re: RegExp) => (s.match(new RegExp(re.source, 'g')) || []).length;

const ok = { natural: true, grammar: true, spelling: true };

describe('canSaveSentence：有選語組時只有確認用到才可存', () => {
  it('沒有檢查結果、或三項沒全過 → 不可存', async () => {
    const { canSaveSentence } = await use();
    expect(canSaveSentence(null, null)).toBe(false);
    expect(canSaveSentence({ ...ok, grammar: false, checkedCollocationId: null }, null)).toBe(false);
  });
  it('沒選語組：三項通過即可存（行為不變）', async () => {
    const { canSaveSentence } = await use();
    expect(canSaveSentence({ ...ok, checkedCollocationId: null }, null)).toBe(true);
  });
  it('選了語組：collocationUsed 必須是 true', async () => {
    const { canSaveSentence } = await use();
    expect(canSaveSentence({ ...ok, collocationUsed: true, checkedCollocationId: 'c1' }, 'c1')).toBe(true);
    expect(canSaveSentence({ ...ok, collocationUsed: false, checkedCollocationId: 'c1' }, 'c1')).toBe(false);
    expect(canSaveSentence({ ...ok, checkedCollocationId: 'c1' }, 'c1')).toBe(false);
    expect(canSaveSentence({ ...ok, collocationUsed: 'true', checkedCollocationId: 'c1' }, 'c1')).toBe(false);
  });
  it('換語組或取消選擇後，舊的檢查結果作廢', async () => {
    const { canSaveSentence } = await use();
    expect(canSaveSentence({ ...ok, collocationUsed: true, checkedCollocationId: 'c1' }, 'c2')).toBe(false);
    expect(canSaveSentence({ ...ok, collocationUsed: true, checkedCollocationId: 'c1' }, null)).toBe(false);
    expect(canSaveSentence({ ...ok, checkedCollocationId: null }, 'c1')).toBe(false);
  });
});

describe('語組不單獨造句、語組庫搜尋、被用在哪些句子', () => {
  const patterns = [
    { id: 'c1', category: 'collocation', text: 'make a decision', meaningZh: '做決定', exampleSentences: [] },
    { id: 'c2', category: 'collocation', text: 'heavy rain', meaningZh: '大雨' },
    { id: 'p1', category: 'phrase', text: 'on the verge of', meaningZh: '瀕臨', exampleSentences: [
      { id: 'p_0_0', text: 'We are on the verge of making a decision.', checked: true, groupIndex: 0, mastery: 0, attemptCount: 0, collocationId: 'c1', collocationText: 'make a decision' },
      { id: 'p_0_1', text: 'Old sentence without collocation.', checked: true, groupIndex: 0, mastery: 0, attemptCount: 0 },
    ] },
    { id: 's1', category: 'structural', text: 'It was [adj] enough to [verb]', meaningZh: '夠…', exampleSentences: [
      { id: 'p_0_0', text: 'It was clear enough to make a decision.', checked: true, groupIndex: 0, mastery: 0, attemptCount: 0, collocationId: 'c1', collocationText: 'make a decision' },
    ] },
    { id: 'v1', category: 'proverb', text: 'The early bird catches the worm' },
  ];
  it('只有語組不能造句；其他三類可以', async () => {
    const { canComposeSentences } = await use();
    expect(canComposeSentences('collocation')).toBe(false);
    for (const c of ['structural', 'phrase', 'proverb']) expect(canComposeSentences(c)).toBe(true);
  });
  it('filterCollocations 只列語組，英文或中文都能搜（不分大小寫）', async () => {
    const { filterCollocations } = await use();
    expect(filterCollocations(patterns, '').map((p: any) => p.id)).toEqual(['c1', 'c2']);
    expect(filterCollocations(patterns, 'DECISION').map((p: any) => p.id)).toEqual(['c1']);
    expect(filterCollocations(patterns, '大雨').map((p: any) => p.id)).toEqual(['c2']);
    expect(filterCollocations(patterns, 'verge')).toEqual([]);
  });
  it('findCollocationUsages 找出用到這個語組的句子（跨句型、舊資料沒有欄位也不會出錯）', async () => {
    const { findCollocationUsages } = await use();
    const r = findCollocationUsages(patterns, 'c1');
    expect(r).toEqual([
      { patternId: 'p1', patternText: 'on the verge of', sentenceId: 'p_0_0', sentenceText: 'We are on the verge of making a decision.' },
      { patternId: 's1', patternText: 'It was [adj] enough to [verb]', sentenceId: 'p_0_0', sentenceText: 'It was clear enough to make a decision.' },
    ]);
    expect(findCollocationUsages(patterns, 'c2')).toEqual([]);
  });
  it('sentenceCollocationFields：沒選語組不寫欄位；有選時寫 id 與文字快照', async () => {
    const { sentenceCollocationFields } = await use();
    expect(sentenceCollocationFields(null)).toEqual({});
    expect(sentenceCollocationFields({ id: 'c1', text: 'make a decision' })).toEqual({ collocationId: 'c1', collocationText: 'make a decision' });
  });
});

describe('後端：造句檢查多傳語組', () => {
  it('normalizeCollocationText：去頭尾空白，1～100 字元；其他一律當作沒傳', async () => {
    const { normalizeCollocationText } = await backend();
    expect(normalizeCollocationText('  make a decision ')).toBe('make a decision');
    expect(normalizeCollocationText('')).toBeUndefined();
    expect(normalizeCollocationText('   ')).toBeUndefined();
    expect(normalizeCollocationText('x'.repeat(101))).toBeUndefined();
    expect(normalizeCollocationText(123)).toBeUndefined();
    expect(normalizeCollocationText(undefined)).toBeUndefined();
  });
  it('normalizeCollocationResult：沒傳語組不回欄位；有傳時缺欄位或錯型別一律 false', async () => {
    const { normalizeCollocationResult } = await backend();
    expect(normalizeCollocationResult({ collocationUsed: true }, undefined)).toEqual({});
    expect(normalizeCollocationResult({ collocationUsed: true, collocationComment: ' 用得很好 ' }, 'make a decision')).toEqual({ collocationUsed: true, collocationComment: '用得很好' });
    expect(normalizeCollocationResult({}, 'make a decision')).toEqual({ collocationUsed: false });
    expect(normalizeCollocationResult({ collocationUsed: 'true' }, 'make a decision')).toEqual({ collocationUsed: false });
    expect(normalizeCollocationResult(null, 'make a decision')).toEqual({ collocationUsed: false });
  });
  it('提示詞：語組規則另外接在後面，原本的造句檢查提示詞不變', async () => {
    const { buildCollocationCheckAddon } = await backend();
    const p = buildCollocationCheckAddon('make a decision');
    expect(p).toContain('make a decision');
    expect(p).toContain('collocationUsed');
    expect(p).toMatch(/同時保留/);
    const { buildCheckSentencePrompt } = await prompts();
    expect(buildCheckSentencePrompt('on the verge of', 'We are on the verge of it.', 'phrase')).not.toContain('collocationUsed');
  });
  it('ai-text 驗證並傳遞語組；語組本身不帶語組', () => {
    const s = read('netlify/functions/ai-text.ts');
    expect(s).toContain("from '../shared/collocationCheck'");
    expect(s).toMatch(/normalizeCollocationText\(payload\.collocationText\)/);
    expect(s).toMatch(/category === 'collocation'/);
    expect(s).toMatch(/collocationText \? buildCollocationCheckAddon\(collocationText\) : ''/);
    expect(s).toMatch(/\.\.\.normalizeCollocationResult\(parsed, collocationText\)/);
  });
});

describe('前端接線', () => {
  it('句子型別有選填的 collocationId、collocationText', () => {
    const s = read('src/types.ts');
    expect(s).toMatch(/collocationId\?: string;/);
    expect(s).toMatch(/collocationText\?: string;/);
  });
  it('checkSentenceWithCollocation 多傳語組文字，回傳 collocationUsed', () => {
    const s = read('src/services/gemini.ts');
    const fn = s.slice(s.indexOf('export async function checkSentenceWithCollocation'));
    expect(fn.slice(0, 600)).toMatch(/collocationText: string/);
    expect(fn.slice(0, 600)).toMatch(/collocationUsed\?: boolean/);
    expect(fn.slice(0, 700)).toMatch(/callAiText\('checkSentence', \{ patternText, userSentence, category, collocationText \}\)/);
  });
  it('造句畫面：兩條存檔路徑都用 canSaveSentence，句子帶語組欄位', () => {
    const s = read('src/components/LanguageModelPracticeView.tsx');
    expect(s).toContain("from '../utils/collocationUse'");
    expect(count(s, /canSaveSentence\(/)).toBeGreaterThanOrEqual(3); // 送出、示範例句、按鈕顯示
    expect(count(s, /\.\.\.sentenceCollocationFields\(/)).toBe(2);
    expect(count(s, /checkSentenceWithCollocation\(pattern\.text, \w+, pattern\.category, sel\.text\)/)).toBe(2);
    expect(s).toMatch(/canComposeSentences\(pattern\.category\)/);
    expect(s).toContain('搭配語組');
  });
  it('句型詳情：語組顯示說明與「被用在哪些句子」', () => {
    const s = read('src/components/LanguageModelDetailView.tsx');
    expect(s).toMatch(/canComposeSentences\(pattern\.category\)/);
    expect(s).toContain('語組不單獨造句');
    expect(s).toContain('被用在哪些句子');
    expect(s).toMatch(/findCollocationUsages\(/);
  });
  it('組內句子列表顯示用到的語組', () => {
    expect(read('src/components/GroupDetailView.tsx')).toMatch(/sentence\.collocationText/);
  });
});
