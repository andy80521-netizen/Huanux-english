import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// 規劃：docs/plans/review-auto-and-proverb.md ①（擁有者 2026-11-28 核准）
const read = (f: string) => readFileSync(resolve(__dirname, '..', f), 'utf8');
const norm = async () => (await import('../netlify/shared/extractNormalize')) as any;
const prompts = async () => (await import('../netlify/shared/prompts')) as any;

const item = (category: string, text: string) => ({
  category, text, meaningZh: '意思', learningPoint: '重點', usageContext: '時機', primaryCategory: '社交人際', situationTags: [], seedExamples: [],
});

describe('類別：新增 proverb（諺語）', () => {
  it('PatternCategory 含 proverb', () => {
    expect(read('src/types.ts')).toMatch(/export type PatternCategory = 'structural' \| 'phrase' \| 'collocation' \| 'proverb'/);
  });

  it('所有類別標籤都有「諺語」', () => {
    for (const f of ['src/components/PatternQuickCard.tsx', 'src/components/LanguageModelDetailView.tsx', 'src/components/ExtractPreviewDialog.tsx', 'src/components/LanguageModelListView.tsx']) {
      expect(read(f), f).toMatch(/proverb'?:\s*'諺語'/);
    }
  });

  it('句型庫篩選與萃取預覽的類別順序含 proverb', () => {
    expect(read('src/components/LanguageModelListView.tsx')).toMatch(/\['all', 'structural', 'phrase', 'proverb', 'collocation'\] as const/);
    expect(read('src/components/ExtractPreviewDialog.tsx')).toMatch(/CATEGORY_ORDER = \['structural', 'phrase', 'proverb', 'collocation'\]/);
    expect(read('src/components/LanguageModelMode.tsx')).toMatch(/'proverb'/);
  });
});

describe('萃取整理：諺語不套用一般句型的字數與空格規則', () => {
  it('PATTERN_CATEGORIES 四類', async () => {
    expect((await norm()).PATTERN_CATEGORIES).toEqual(['structural', 'phrase', 'collocation', 'proverb']);
  });

  it('完整諺語可通過（含超過 6 個固定字的長諺語）', async () => {
    const { isAcceptablePatternText } = await norm();
    expect(isAcceptablePatternText('proverb', 'The early bird catches the worm')).toBe(true);
    expect(isAcceptablePatternText('proverb', "Don't count your chickens before they hatch")).toBe(true);
    expect(isAcceptablePatternText('proverb', "You can lead a horse to water, but you can't make it drink")).toBe(true);
  });

  it('諺語上限 25 個英文單字；太短（不到 3 個字）不收', async () => {
    const { isAcceptablePatternText } = await norm();
    expect(isAcceptablePatternText('proverb', Array(26).fill('word').join(' '))).toBe(false);
    expect(isAcceptablePatternText('proverb', Array(25).fill('word').join(' '))).toBe(true);
    expect(isAcceptablePatternText('proverb', 'early bird')).toBe(false);
  });

  it('其他三類規則不變（片語固定字超過 6 個仍擋）', async () => {
    const { isAcceptablePatternText } = await norm();
    expect(isAcceptablePatternText('phrase', "Don't count your chickens before they hatch")).toBe(false);
    expect(isAcceptablePatternText('structural', 'the [hottest] [day] since [year]')).toBe(true);
    expect(isAcceptablePatternText('collocation', 'trigger [something]')).toBe(true);
    expect(isAcceptablePatternText('structural', 'the [a] [b] [c] [d]')).toBe(false);
  });

  it('normalizeExtractedPatterns 收精確的 proverb；大小寫或中文類別丟掉', async () => {
    const { normalizeExtractedPatterns } = await norm();
    const out = normalizeExtractedPatterns([
      item('proverb', 'The early bird catches the worm'),
      item('Proverb', 'Actions speak louder than words'),
      item('諺語', 'Better late than never'),
      item('phrase', 'break the ice'),
    ], 12);
    expect(out.map((x: any) => [x.category, x.text])).toEqual([['proverb', 'The early bird catches the worm'], ['phrase', 'break the ice']]);
  });

  it('ai-text 改用共用模組（萃取整理與萃取複審都接受 proverb）', () => {
    const s = read('netlify/functions/ai-text.ts');
    expect(s).toMatch(/from '\.\.\/shared\/extractNormalize'/);
    expect(s).not.toMatch(/function isAcceptablePatternText/);
    expect(s).not.toMatch(/\['structural', 'phrase', 'collocation'\]\.includes/);
    expect(s).toMatch(/PATTERN_CATEGORIES\.includes\(c\.category\)/);
  });
});

describe('提示詞：諺語定義、保留公認完整說法、與片語的界線', () => {
  it('萃取規則定義 proverb，且諺語不改原形、不挖空、不當整句照抄', async () => {
    const { buildExtractFromSentencePrompt, buildExtractFromTextPrompt } = await prompts();
    for (const p of [buildExtractFromSentencePrompt('The early bird catches the worm, as they say.', '早起的鳥兒有蟲吃。'), buildExtractFromTextPrompt('Text.')]) {
      expect(p).toContain('"proverb"');
      expect(p).toMatch(/四選一/);
      expect(p).not.toMatch(/三選一/);
      expect(p).toMatch(/proverb（諺語）/);
      expect(p).toMatch(/公認的完整說法/);
      expect(p).toMatch(/諺語.*不改成原形|諺語不套用/);
      expect(p).toMatch(/break the ice/);   // 慣用語仍歸片語
    }
  });

  it('萃取複審：諺語不套用原形、整句照抄等檢核；不是公認諺語就刪除', async () => {
    const { buildReviewExtractionPrompt } = await prompts();
    const p = buildReviewExtractionPrompt('The early bird catches the worm.', [{ index: 0, category: 'proverb', text: 'The early bird catches the worm', meaningZh: 'x', learningPoint: 'y' }]);
    expect(p).toMatch(/\[proverb\]/);
    expect(p).toMatch(/諺語.*不適用|不適用.*諺語/);
    expect(p).toMatch(/公認/);
  });

  it('造句檢查：傳入 proverb 時允許整句引用與常見變體；不傳類別時與原本相同', async () => {
    const { buildCheckSentencePrompt } = await prompts();
    const base = buildCheckSentencePrompt('make a decision', 'I made a decision.');
    expect(buildCheckSentencePrompt('make a decision', 'I made a decision.', 'collocation')).toBe(base);
    const p = buildCheckSentencePrompt('The early bird catches the worm', 'As they say, the early bird gets the worm.', 'proverb');
    expect(p).toMatch(/諺語/);
    expect(p).toMatch(/常見變體/);
    expect(p).toMatch(/整句引用/);
  });

  it('示範例句：諺語不要求方括號，字數放寬', async () => {
    const { buildRegenerateSeedsPrompt } = await prompts();
    const p = buildRegenerateSeedsPrompt({ text: 'The early bird catches the worm', meaningZh: 'x', usageContext: 'y', category: 'proverb' }, []);
    expect(p).toMatch(/諺語/);
    expect(p).not.toMatch(/方括號 \[ \] 是可替換的部分/);
    const q = buildRegenerateSeedsPrompt({ text: 'trigger [something]', meaningZh: 'x', usageContext: 'y', category: 'collocation' }, []);
    expect(q).toMatch(/方括號 \[ \] 是可替換的部分/);
  });
});

describe('造句檢查把類別傳到後端', () => {
  it('checkSentenceQuality 多一個選填 category；LanguageModelPracticeView 兩處呼叫都傳 pattern.category', () => {
    const g = read('src/services/gemini.ts');
    const fn = g.slice(g.indexOf('export async function checkSentenceQuality'));
    expect(fn.slice(0, 600)).toMatch(/category\?: string/);
    expect(fn.slice(0, 900)).toMatch(/callAiText\('checkSentence', \{ patternText, userSentence, category \}\)/);
    const v = read('src/components/LanguageModelPracticeView.tsx');
    expect((v.match(/checkSentenceQuality\(pattern\.text, [a-zA-Z]+, pattern\.category\)/g) || []).length).toBe(2);
    const a = read('netlify/functions/ai-text.ts');
    expect(a).toMatch(/buildCheckSentencePrompt\(payload\.patternText, payload\.userSentence, category\)/);
  });
});
