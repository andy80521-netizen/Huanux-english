import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// 集體萃取（docs/plans/batch-extract.md；擁有者 2026-12-13 核准）：共用元件
// firestoreRest 整份取代／分頁列出、只用免費金鑰的呼叫、withSeeds、審核與例句的共用整理（與 ai-text 輸出一致）

const read = (f: string) => readFileSync(resolve(__dirname, '..', f), 'utf8');

vi.mock('../netlify/shared/auth', () => ({
  verifyRealUser: async () => ({ uid: 'u1' }),
  verifyRealUserToken: async () => ({ uid: 'u1' }),
}));
const aiMock = vi.hoisted(() => ({ text: '' }));
vi.mock('../netlify/shared/aiKeys', async (importOriginal) => {
  const orig = await importOriginal<any>();
  return {
    ...orig,
    callQualityTextMeta: async () => ({ text: aiMock.text, model: 'groq', groqFailed: false, ms: 1 }),
    callQualityText: async () => aiMock.text,
  };
});

const okJson = (body: unknown, init: ResponseInit = {}) => new Response(JSON.stringify(body), { status: 200, ...init });

describe('firestoreRest：整份取代與分頁列出', () => {
  it('replace 不帶 updateMask（整份取代）；讀過的文件帶 updateTime 前置條件、讀到不存在帶 exists=false', async () => {
    const { runOptimistic } = (await import('../netlify/shared/firestoreRest')) as any;
    const calls: any[] = [];
    const fetchImpl = vi.fn(async (url: string, init?: any) => {
      calls.push({ url, init });
      if (url.endsWith('/a/doc1')) return okJson({ fields: { x: { stringValue: '1' } }, updateTime: 'T1' });
      if (url.endsWith('/a/doc2')) return new Response('', { status: 404 });
      return okJson({});
    });
    await runOptimistic('tok', async (t: any) => {
      await t.get('a/doc1');
      await t.get('a/doc2');
      t.replace('a/doc1', { y: 2 });
      t.replace('a/doc2', { z: 3 });
      t.replace('a/doc3', { w: 4 });
    }, { fetchImpl });
    const commit = calls.find(c => c.url.endsWith(':commit'));
    const writes = JSON.parse(commit.init.body).writes;
    expect(writes).toHaveLength(3);
    for (const w of writes) expect(w.updateMask).toBeUndefined();
    expect(writes[0].currentDocument).toEqual({ updateTime: 'T1' });
    expect(writes[1].currentDocument).toEqual({ exists: false });
    expect(writes[2].currentDocument).toBeUndefined();
  });
  it('runTransaction 也支援 replace（同一個 TxApi 介面）', () => {
    const src = read('netlify/shared/firestoreRest.ts');
    expect((src.match(/replace: \(path, data\) =>/g) || []).length).toBe(2);
  });
  it('listDocuments 分頁列出子集合（帶 pageToken 直到沒有下一頁）', async () => {
    const { listDocuments } = (await import('../netlify/shared/firestoreRest')) as any;
    const fetchImpl = vi.fn(async (url: string) => {
      if (!url.includes('pageToken')) return okJson({ documents: [{ name: 'p/x/r/s1', fields: { a: { integerValue: '1' } }, updateTime: 'U1' }], nextPageToken: 'N' });
      return okJson({ documents: [{ name: 'p/x/r/s2', fields: { a: { integerValue: '2' } }, updateTime: 'U2' }] });
    });
    const docs = await listDocuments('tok', 'x/r', { fetchImpl });
    expect(docs).toEqual([{ id: 's1', data: { a: 1 }, updateTime: 'U1' }, { id: 's2', data: { a: 2 }, updateTime: 'U2' }]);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
});

describe('只用免費金鑰的呼叫', () => {
  it('Groq 錯誤分類：TPD／RPD＝每日；TPM／RPM＝每分鐘；retry-after 秒數轉毫秒', async () => {
    const { classifyGroqError } = (await import('../netlify/shared/freeModels')) as any;
    expect(classifyGroqError(429, '12', 'Rate limit reached ... on tokens per minute (TPM): Limit 8000')).toMatchObject({ ok: false, kind: 'rateMinute', retryAfterMs: 12000 });
    expect(classifyGroqError(429, '3600', 'Rate limit reached ... on tokens per day (TPD): Limit 200000')).toMatchObject({ ok: false, kind: 'rateDay' });
    expect(classifyGroqError(429, null, 'requests per day (RPD)')).toMatchObject({ kind: 'rateDay' });
    expect(classifyGroqError(429, null, 'requests per minute (RPM)')).toMatchObject({ kind: 'rateMinute' });
    expect(classifyGroqError(500, null, 'oops')).toMatchObject({ kind: 'other' });
  });
  it('Gemini 錯誤分類：quotaId 含 PerDay＝每日、PerMinute＝每分鐘；retryDelay 轉毫秒', async () => {
    const { classifyGeminiError } = (await import('../netlify/shared/freeModels')) as any;
    const minute = { status: 429, message: JSON.stringify({ error: { code: 429, status: 'RESOURCE_EXHAUSTED', details: [
      { '@type': 'type.googleapis.com/google.rpc.QuotaFailure', violations: [{ quotaId: 'GenerateRequestsPerMinutePerProjectPerModel-FreeTier' }] },
      { '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '27s' }] } }) };
    const day = { status: 429, message: JSON.stringify({ error: { code: 429, details: [
      { '@type': 'type.googleapis.com/google.rpc.QuotaFailure', violations: [{ quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier' }] }] } }) };
    expect(classifyGeminiError(minute)).toMatchObject({ ok: false, kind: 'rateMinute', retryAfterMs: 27000 });
    expect(classifyGeminiError(day)).toMatchObject({ ok: false, kind: 'rateDay' });
    expect(classifyGeminiError({ status: 400, message: 'bad' })).toMatchObject({ kind: 'other' });
    expect(classifyGeminiError({ name: 'AbortError', message: 'aborted' })).toMatchObject({ kind: 'timeout' });
  });
  it('callFreeModel：Groq 用 GROQ_API_KEY；Gemini 只用 GEMINI_API_KEY（免費），不讀付費金鑰', async () => {
    const src = read('netlify/shared/freeModels.ts');
    expect(src).toContain('process.env.GROQ_API_KEY');
    expect(src).toContain('process.env.GEMINI_API_KEY');
    expect(src).not.toContain('GEMINI_PAID_API_KEY');
    expect(src).not.toMatch(/callGeminiFreeThenPaid|callQualityText/);
    const { FREE_MODEL_IDS } = (await import('../netlify/shared/freeModels')) as any;
    expect(FREE_MODEL_IDS).toEqual(['groq', 'gemini-3.6-flash', 'gemma-4-31b-it']);
  });
  it('callFreeModel 呼叫 Groq：成功回 text；429 依內容分類', async () => {
    const { callFreeModel } = (await import('../netlify/shared/freeModels')) as any;
    process.env.GROQ_API_KEY = 'g';
    const ok = await callFreeModel('groq', 'p', { temperature: 0.2, timeoutMs: 1000, reasoningEffort: 'medium',
      fetchImpl: async () => okJson({ choices: [{ message: { content: 'hi' } }] }) });
    expect(ok).toEqual({ ok: true, text: 'hi' });
    const lim = await callFreeModel('groq', 'p', { temperature: 0.2, timeoutMs: 1000,
      fetchImpl: async () => new Response('tokens per minute (TPM)', { status: 429, headers: { 'retry-after': '5' } }) });
    expect(lim).toMatchObject({ ok: false, kind: 'rateMinute', retryAfterMs: 5000 });
  });
  it('callFreeModel 呼叫 Gemini：用傳入的 SDK 工廠與免費金鑰', async () => {
    const { callFreeModel } = (await import('../netlify/shared/freeModels')) as any;
    process.env.GEMINI_API_KEY = 'free-key';
    const seen: any[] = [];
    const geminiFactory = (apiKey: string) => ({ models: { generateContent: async (req: any) => { seen.push({ apiKey, model: req.model }); return { text: 'ok' }; } } });
    expect(await callFreeModel('gemma-4-31b-it', 'p', { temperature: 0.1, timeoutMs: 1000, geminiFactory })).toEqual({ ok: true, text: 'ok' });
    expect(seen).toEqual([{ apiKey: 'free-key', model: 'gemma-4-31b-it' }]);
  });
});

describe('提示詞 withSeeds', () => {
  it('預設（true）與修改前完全相同；false 拿掉示範例句段落與欄位，其餘規則保留', async () => {
    const P = (await import('../netlify/shared/prompts')) as any;
    const a = P.buildExtractFromSentencePrompt('Lightning triggered a bushfire.', '閃電引發山火。', [], 'B1');
    const b = P.buildExtractFromSentencePrompt('Lightning triggered a bushfire.', '閃電引發山火。', [], 'B1', true);
    const c = P.buildExtractFromSentencePrompt('Lightning triggered a bushfire.', '閃電引發山火。', [], 'B1', false);
    expect(b).toBe(a);
    expect(a).toContain('seedExamples');
    expect(c).not.toContain('seedExamples');
    expect(c).not.toContain('■ 示範例句');
    for (const keep of ['■ 學習重點 learningPoint（必填）', '**最多 3 個**', '字面意思相加、一看就懂的普通組合', 'learningPoint']) expect(c).toContain(keep);
    expect(c.length).toBeLessThan(a.length);
  });
  it('整段萃取不受影響', async () => {
    const P = (await import('../netlify/shared/prompts')) as any;
    expect(P.buildExtractFromTextPrompt('Some text.', 'B1')).toContain('seedExamples');
  });
});

describe('審核結果整理：與 ai-text＋前端合併輸出一致', () => {
  const sentenceText = 'Lightning triggered a bushfire.';
  const candidates = [
    { category: 'collocation', text: 'trigger [something]', meaningZh: '引發', learningPoint: 'a' },
    { category: 'structural', text: 'It is [adjective] that [clause]', meaningZh: '…', learningPoint: 'b' },
    { category: 'phrase', text: 'spread across [somewhere]', meaningZh: '蔓延', learningPoint: 'c' },
  ];
  const cases = [
    { results: [{ index: 0, action: 'keep' }, { index: 1, action: 'fix', text: 'It is so hot today' }, { index: 2, action: 'drop', reason: '太簡單' }] },
    { results: [{ index: 0, action: 'fix', text: '  trigger [something]  ' }, { index: 2, action: 'fix', text: 'spread across [somewhere] quickly', reason: 'r' }] },
    { results: [] },
    { results: [{ index: 1, action: 'fix', text: 'x'.repeat(400) }] },
  ];
  beforeEach(() => { aiMock.text = ''; });

  for (const [i, c] of cases.entries()) {
    it(`案例 ${i + 1}`, async () => {
      aiMock.text = JSON.stringify(c);
      const handler = (await import('../netlify/functions/ai-text')).default as any;
      const res = await handler(new Request('https://x/.netlify/functions/ai-text', {
        method: 'POST', body: JSON.stringify({ task: 'reviewExtraction', payload: { sentenceText, candidates }, learnerLevel: 'B1' }),
      }));
      const body = await res.json();
      const { applyReviewResults, mergeReviewedPatterns } = (await import('../netlify/shared/extractReview')) as any;
      const mine = applyReviewResults(candidates, c);
      expect(mine).toEqual(body.results);
      // 前端 gemini.ts 的合併：drop 拿掉、fix 且有 text 才換字、其餘保留
      const frontend = candidates.flatMap((p, k) => {
        const r = body.results.find((x: any) => x.index === k);
        if (r?.action === 'drop') return [];
        if (r?.action === 'fix' && r.text) return [{ ...p, text: r.text }];
        return [p];
      });
      const merged = mergeReviewedPatterns(candidates, mine);
      expect(merged.patterns).toEqual(frontend);
      expect(merged.dropped).toBe(body.results.filter((x: any) => x.action === 'drop').length);
      expect(merged.fixed).toBe(body.results.filter((x: any) => x.action === 'fix').length);
    });
  }
});

describe('示範例句整理：與 ai-text regenerateSeeds 輸出一致', () => {
  const pattern = { text: 'trigger [something]', meaningZh: '引發', usageContext: '突發', category: 'collocation' };
  const good = [{ en: ' A b. ', zh: ' 甲 ' }, { en: 'C d.', zh: '乙' }, { en: '', zh: 'x' }, { en: 'E f.', zh: '丙' }, { foo: 1 }];
  it('有效例句相同', async () => {
    aiMock.text = JSON.stringify(good);
    const handler = (await import('../netlify/functions/ai-text')).default as any;
    const res = await handler(new Request('https://x/', { method: 'POST', body: JSON.stringify({ task: 'regenerateSeeds', payload: { pattern, avoidSentences: [] } }) }));
    const body = await res.json();
    const { filterSeedExamples } = (await import('../netlify/shared/extractReview')) as any;
    expect(filterSeedExamples(good)).toEqual(body.examples);
  });
  it('少於 3 句或不是陣列 → 丟錯（與 ai-text 相同）', async () => {
    const { filterSeedExamples } = (await import('../netlify/shared/extractReview')) as any;
    expect(() => filterSeedExamples([{ en: 'a', zh: 'b' }])).toThrow();
    expect(() => filterSeedExamples({})).toThrow();
  });
});

describe('ai-text 不變', () => {
  it('萃取、審核、例句分支仍用原本的呼叫（舊測試釘住的寫法）', () => {
    const s = read('netlify/functions/ai-text.ts');
    expect(s).not.toMatch(/extractReview|freeModels|extractBatch/);
  });
});
