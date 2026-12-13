import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

// 集體萃取（docs/plans/batch-extract.md）：前端
// 去重篩選、可恢復的存檔協定、工作狀態轉換、以 sentenceId 標記已萃取、畫面

const read = (f: string) => readFileSync(resolve(__dirname, '..', f), 'utf8');
const sel = async () => (await import('../src/utils/selectExistingForClassify')) as any;
const plan = async () => (await import('../src/utils/batchSavePlan')) as any;
const state = async () => (await import('../src/utils/extractJobState')) as any;

describe('去重篩選 selectExistingForClassify（O-12）', () => {
  const ex = (id: string, text: string, meaningZh = '', primaryCategory = '') => ({ id, text, meaningZh, primaryCategory });
  it('重複與變體一定收錄（正規化相同、內容字子集），不受名額限制', async () => {
    const { selectExistingForClassify } = await sel();
    const existing = [
      ex('dup', 'Be about to [verb]'),
      ex('var', 'What [someone] is about to [verb] is'),
      ...Array.from({ length: 500 }, (_, i) => ex(`n${i}`, `to be the ${'filler' + i} of it`)),
    ];
    const calls = selectExistingForClassify([{ text: 'be about to [verb]', meaningZh: '即將' }], existing, { maxCount: 50 });
    const ids = calls.flat().map((e: any) => e.id);
    expect(ids).toContain('dup');
    expect(ids).toContain('var');
    for (const c of calls) expect(c.length).toBeLessThanOrEqual(50);
  });
  it('停用詞不會把名額塞滿：共享內容字的排前面', async () => {
    const { selectExistingForClassify } = await sel();
    const existing = [
      ...Array.from({ length: 400 }, (_, i) => ex(`f${i}`, `to the ${'w' + i}`)),
      ex('hit', 'on the verge of [something]'),
    ];
    const calls = selectExistingForClassify([{ text: 'teeter on the verge', meaningZh: '' }], existing, { maxCount: 20 });
    expect(calls[0].map((e: any) => e.id)).toContain('hit');
    expect(calls[0].length).toBeLessThanOrEqual(20);
  });
  it('沒有內容字的結構句型比對功能字序列', async () => {
    const { selectExistingForClassify } = await sel();
    const existing = [ex('s1', "It's not that [clause], it's that [clause]"), ...Array.from({ length: 50 }, (_, i) => ex(`o${i}`, `other ${i}`))];
    const calls = selectExistingForClassify([{ text: "it's not that [clause], it's that [clause]", meaningZh: '' }], existing, { maxCount: 5 });
    expect(calls.flat().map((e: any) => e.id)).toContain('s1');
  });
  it('字數上限：每次呼叫的既有清單序列化後不超過 maxChars；必收裝不下就拆成多次', async () => {
    const { selectExistingForClassify } = await sel();
    const existing = Array.from({ length: 30 }, (_, i) => ex(`d${i}`, 'make a mistake', '犯錯'.repeat(50)));
    const calls = selectExistingForClassify([{ text: 'make a mistake', meaningZh: '' }], existing, { maxCount: 300, maxChars: 2000 });
    expect(calls.length).toBeGreaterThan(1);
    expect(calls.flat()).toHaveLength(30);
    for (const c of calls) expect(JSON.stringify(c.map((e: any) => ({ id: e.id, text: e.text, meaningZh: e.meaningZh }))).length).toBeLessThanOrEqual(2000);
  });
  it('既有句型為空 → 仍回傳一次空清單（同批候選之間也要去重）', async () => {
    const { selectExistingForClassify } = await sel();
    expect(selectExistingForClassify([{ text: 'a b', meaningZh: '' }], [])).toEqual([[]]);
  });
  it('分類每批約 10 句的候選', async () => {
    const { CLASSIFY_SENTENCES_PER_BATCH } = await sel();
    expect(CLASSIFY_SENTENCES_PER_BATCH).toBe(10);
  });
});

// ── 假的前端交易：記錄寫入、同一份文件一筆交易只能寫一次 ──
function fakeTx(docs: Record<string, any>) {
  const writes: { op: string; path: string; data: any }[] = [];
  const tx = {
    get: async (p: string) => (p in docs ? structuredClone(docs[p]) : null),
    create: (p: string, data: any) => writes.push({ op: 'create', path: p, data }),
    update: (p: string, data: any) => writes.push({ op: 'update', path: p, data }),
  };
  const commit = () => {
    const paths = writes.map(w => w.path);
    if (new Set(paths).size !== paths.length) throw new Error('同一份文件寫兩次');
    for (const w of writes) {
      if (w.op === 'create') { if (w.path in docs) throw new Error('已存在'); docs[w.path] = w.data; }
      else {
        const cur = docs[w.path];
        const next = { ...cur };
        for (const [k, v] of Object.entries(w.data)) {
          next[k] = v && (v as any).__union ? [...(cur[k] || []), ...(v as any).__union.filter((x: any) => !(cur[k] || []).some((y: any) => JSON.stringify(y) === JSON.stringify(x)))] : v;
        }
        docs[w.path] = next;
      }
    }
    writes.length = 0;
  };
  return { tx, writes, commit };
}

describe('可恢復的存檔協定（O-3、O-10）', () => {
  const P = (id: string) => `pat/${id}`;
  const paths = { pattern: P, material: 'mat', result: (sid: string) => `res/${sid}` };
  const arrayUnion = (...items: any[]) => ({ __union: items });
  const cand = (text: string) => ({ category: 'phrase', text, meaningZh: 'm', learningPoint: 'l', usageContext: '', primaryCategory: '', situationTags: [], seedExamples: [] });

  it('固定 id：bx_{jobId}_{sentenceId}_{候選原始 index}，不合法字元換成底線', async () => {
    const { batchPatternId } = await plan();
    expect(batchPatternId('J1', 's_3', 2)).toBe('bx_J1_s_3_2');
    expect(batchPatternId('J/1', 's.3', 0)).toBe('bx_J_1_s_3_0');
  });
  it('解析分類結果：同批互相指涉解析成固定 id；指向沒被建立的候選 → 當成新的', async () => {
    const { resolveBatchRelations } = await plan();
    const items = [
      { sentenceId: 's0', candidates: [cand('a'), cand('b')], selected: [0, 1] },
      { sentenceId: 's1', candidates: [cand('c'), cand('d')], selected: [1] },
    ];
    // 攤平後：0=s0#0、1=s0#1、2=s1#1
    const relations = [
      { index: 0, relation: 'new' },
      { index: 1, relation: 'variant', matchId: 'E1' },
      { index: 2, relation: 'duplicate', matchCandidateIndex: 0 },
    ];
    const plans = resolveBatchRelations({ jobId: 'J', items, relations });
    expect(plans).toEqual([
      { sentenceId: 's0', entries: [{ candidateIndex: 0, relation: 'new' }, { candidateIndex: 1, relation: 'variant', targetId: 'E1' }] },
      { sentenceId: 's1', entries: [{ candidateIndex: 1, relation: 'duplicate', targetId: 'bx_J_s0_0' }] },
    ]);
    const plans2 = resolveBatchRelations({ jobId: 'J', items, relations: [{ index: 0, relation: 'duplicate', matchId: 'E0' }, { index: 1, relation: 'new' }, { index: 2, relation: 'synonym', matchCandidateIndex: 0 }] });
    expect(plans2[1].entries).toEqual([{ candidateIndex: 1, relation: 'new' }]);
  });
  it('一句一筆交易：建立新句型（固定 id）、既有句型合併成一次 arrayUnion、標 saved＋extracted', async () => {
    const { executeSentencePlan } = await plan();
    const docs: Record<string, any> = {
      mat: { sentences: [{ id: 's0', text: 'S0', translation: 'Z0' }, { id: 's1', text: 'S1' }] },
      'res/s0': { jobId: 'J', state: 'ok' },
      'pat/E1': { text: 'e1', seedExamples: [], related: [] },
    };
    const { tx, commit } = fakeTx(docs);
    const r = await executeSentencePlan(tx, {
      jobId: 'J', sentenceId: 's0', sourceMaterialId: 'M', sourceLabel: 'S0',
      plan: { sentenceId: 's0', entries: [{ candidateIndex: 0, relation: 'new' }, { candidateIndex: 1, relation: 'variant', targetId: 'E1' }, { candidateIndex: 2, relation: 'duplicate', targetId: 'E1' }] },
      candidates: [cand('a'), cand('b'), cand('c')], paths, arrayUnion,
    });
    commit();
    expect(r.status).toBe('saved');
    expect(docs['pat/bx_J_s0_0']).toMatchObject({ id: 'bx_J_s0_0', text: 'a', sourceMaterialId: 'M', sourceSentenceId: 's0', exampleSentences: [], unlockedGroups: 0 });
    expect(docs['pat/bx_J_s0_1']).toMatchObject({ text: 'b', related: [{ id: 'E1', type: 'variant' }] });
    expect(docs['pat/E1'].related).toEqual([{ id: 'bx_J_s0_1', type: 'variant' }]);
    expect(docs['pat/E1'].seedExamples).toEqual([{ en: 'S0', zh: 'Z0' }]);
    expect(docs['res/s0'].saved).toBe(true);
    expect(docs.mat.sentences[0].extracted).toBe(true);
    expect(docs.mat.sentences[1].extracted).toBeUndefined();
  });
  it('重跑：已 saved → 不寫任何東西；固定 id 已存在且內容相同 → 視為已寫入；內容不同 → 失敗', async () => {
    const { executeSentencePlan, BatchSaveError } = await plan();
    const base = (extra: Record<string, any>): Record<string, any> => ({
      mat: { sentences: [{ id: 's0', text: 'S0' }] }, 'res/s0': { jobId: 'J', state: 'ok' }, ...extra,
    });
    const ctx = { jobId: 'J', sentenceId: 's0', sourceMaterialId: 'M', sourceLabel: 'S0', plan: { sentenceId: 's0', entries: [{ candidateIndex: 0, relation: 'new' }] }, candidates: [cand('a')], paths, arrayUnion };
    const d1 = base({ 'res/s0': { jobId: 'J', state: 'ok', saved: true } });
    const f1 = fakeTx(d1);
    expect((await executeSentencePlan(f1.tx, ctx)).status).toBe('already');
    expect(f1.writes).toHaveLength(0);
    const d2 = base({ 'pat/bx_J_s0_0': { text: 'a', sourceSentenceId: 's0', unlockedGroups: 3 } });
    const f2 = fakeTx(d2);
    await executeSentencePlan(f2.tx, ctx);
    f2.commit();
    expect(d2['pat/bx_J_s0_0'].unlockedGroups).toBe(3);   // 不覆寫
    expect(d2['res/s0'].saved).toBe(true);
    const d3 = base({ 'pat/bx_J_s0_0': { text: 'zzz', sourceSentenceId: 's9' } });
    await expect(executeSentencePlan(fakeTx(d3).tx, ctx)).rejects.toBeInstanceOf(BatchSaveError);
  });
  it('目標既有句型已被刪 → 這句存檔失敗（不改當新句型）', async () => {
    const { executeSentencePlan, BatchSaveError } = await plan();
    const docs = { mat: { sentences: [{ id: 's0', text: 'S0' }] }, 'res/s0': { jobId: 'J', state: 'ok' } };
    await expect(executeSentencePlan(fakeTx(docs).tx, {
      jobId: 'J', sentenceId: 's0', sourceMaterialId: 'M', sourceLabel: 'S0',
      plan: { sentenceId: 's0', entries: [{ candidateIndex: 0, relation: 'variant', targetId: 'GONE' }] },
      candidates: [cand('a')], paths, arrayUnion,
    })).rejects.toBeInstanceOf(BatchSaveError);
  });
  it('沒勾任何句型的成功句子也標記已萃取（D7）', async () => {
    const { executeSentencePlan } = await plan();
    const docs: Record<string, any> = { mat: { sentences: [{ id: 's0', text: 'S0' }] }, 'res/s0': { jobId: 'J', state: 'ok' } };
    const f = fakeTx(docs);
    await executeSentencePlan(f.tx, { jobId: 'J', sentenceId: 's0', sourceMaterialId: 'M', sourceLabel: 'S0', plan: { sentenceId: 's0', entries: [] }, candidates: [cand('a')], paths, arrayUnion });
    f.commit();
    expect(docs.mat.sentences[0].extracted).toBe(true);
  });
  it('markSentencesExtracted 以 sentenceId 只改指定句子', async () => {
    const { markSentencesExtracted } = await plan();
    const s = [{ id: 'a', text: 'A', mastery: 3 }, { id: 'b', text: 'B' }];
    expect(markSentencesExtracted(s, ['b'])).toEqual([{ id: 'a', text: 'A', mastery: 3 }, { id: 'b', text: 'B', extracted: true }]);
  });
});

describe('工作狀態轉換（O-9、O-18、O-20、O-D）', () => {
  const now = 10_000_000;
  it('開新一批只在沒有工作文件時；新的 jobId、attempt 1、runMode resume、phase extract', async () => {
    const { canStartNew, newJobData } = await state();
    expect(canStartNew(null)).toBe(true);
    expect(canStartNew({ status: 'done' })).toBe(false);
    expect(canStartNew({ status: 'abandoning' })).toBe(false);
    const j = newJobData({ jobId: 'J1', level: 'B1', materialTitle: 'T', now });
    expect(j).toMatchObject({ jobId: 'J1', attempt: 1, status: 'running', phase: 'extract', runMode: 'resume', level: 'B1', done: 0, failed: 0 });
  });
  it('續接：paused；心跳逾時且租約過期的 running；freeQuota 要到 resumeAfter 之後；保留 jobId、phase、runMode', async () => {
    const { resumeUpdate, HEARTBEAT_STALE_MS } = await state();
    expect(HEARTBEAT_STALE_MS).toBe(180_000);
    const r = resumeUpdate({ jobId: 'J', status: 'paused', attempt: 2, phase: 'seeds', runMode: 'retryFailed' }, now);
    expect(r.update).toEqual({ attempt: 3, status: 'running', requestedAt: now });
    expect(r.deleteFields).toEqual(expect.arrayContaining(['leaseId', 'leaseUntil', 'pauseReason', 'resumeAfter']));
    expect(resumeUpdate({ status: 'paused', pauseReason: 'freeQuota', resumeAfter: now + 1, attempt: 1 }, now)).toBeNull();
    expect(resumeUpdate({ status: 'paused', pauseReason: 'freeQuota', resumeAfter: now - 1, attempt: 1 }, now)).not.toBeNull();
    expect(resumeUpdate({ status: 'running', heartbeatAt: now - 200_000, leaseUntil: now - 1, attempt: 1 }, now)).not.toBeNull();
    expect(resumeUpdate({ status: 'running', heartbeatAt: now - 200_000, leaseUntil: now + 10_000, attempt: 1 }, now)).toBeNull();
    expect(resumeUpdate({ status: 'running', heartbeatAt: now - 10_000, attempt: 1 }, now)).toBeNull();
    expect(resumeUpdate({ status: 'done', attempt: 1 }, now)).toBeNull();
  });
  it('重試失敗句：done／error／cancelled；萃取階段 runMode 改 retryFailed；不改 jobId', async () => {
    const { retryFailedUpdate } = await state();
    const r = retryFailedUpdate({ jobId: 'J', status: 'done', phase: 'extract', attempt: 4 }, now);
    expect(r.update).toEqual({ attempt: 5, status: 'running', runMode: 'retryFailed', requestedAt: now });
    expect(r.update.jobId).toBeUndefined();
    expect(retryFailedUpdate({ status: 'running', phase: 'extract', attempt: 1 }, now)).toBeNull();
    const seeds = retryFailedUpdate({ status: 'error', phase: 'seeds', attempt: 2, runMode: 'resume' }, now);
    expect(seeds.update).toEqual({ attempt: 3, status: 'running', requestedAt: now });
  });
  it('進入例句階段：先寫 seedQueue 並切換階段，attempt + 1、清租約', async () => {
    const { seedsPhaseUpdate } = await state();
    const r = seedsPhaseUpdate({ attempt: 6, status: 'done', phase: 'extract' }, ['p1', 'p2'], now);
    expect(r.update).toEqual({ phase: 'seeds', status: 'running', attempt: 7, seedQueue: ['p1', 'p2'], seedDoneIds: [], seedDone: 0, requestedAt: now });
    expect(r.deleteFields).toEqual(expect.arrayContaining(['leaseId', 'leaseUntil']));
  });
  it('放棄先改 abandoning；停止＝cancelled', async () => {
    const { abandonUpdate, cancelUpdate } = await state();
    expect(abandonUpdate({ status: 'done' }).update).toEqual({ status: 'abandoning' });
    expect(cancelUpdate({ status: 'running', attempt: 1 }).update).toEqual({ status: 'cancelled' });
    expect(cancelUpdate({ status: 'done', attempt: 1 })).toBeNull();
  });
  it('橫幅文字', async () => {
    const { jobBannerText } = await state();
    expect(jobBannerText({ status: 'running', phase: 'extract', materialTitle: 'T', done: 12, failed: 0, total: 40 }, now)).toContain('集體萃取中：〈T〉12/40');
    expect(jobBannerText({ status: 'done', phase: 'extract', materialTitle: 'T', elapsedMs: 72_000 }, now)).toContain('集體萃取完成（1 分 12 秒）');
    expect(jobBannerText({ status: 'running', phase: 'seeds', materialTitle: 'T', seedDone: 3, seedQueue: ['a', 'b', 'c', 'd'] }, now)).toContain('示範例句產生中 3/4');
    expect(jobBannerText({ status: 'paused', pauseReason: 'freeQuota', resumeAfter: Date.UTC(2026, 11, 13, 8, 0), materialTitle: 'T' }, now)).toContain('免費額度用完');
  });
});

describe('前端服務與畫面', () => {
  it('開始／續接：getIdToken(true) 後呼叫背景函式，最多等 10 秒的 202', () => {
    const s = read('src/services/extractBatch.ts');
    expect(s).toContain('getIdToken(true)');
    expect(s).toContain('/.netlify/functions/extract-batch');
    expect(s).toMatch(/10_000|10000/);
    expect(s).toMatch(/runTransaction\(db/);
  });
  it('存檔逐句執行（不平行）、每句一筆交易；分類失敗停止存檔', () => {
    const s = read('src/services/batchSave.ts');
    expect(s).toMatch(/for \(const [^)]+ of [^)]+\) \{[\s\S]*await runTransaction\(db/);
    expect(s).toContain('executeSentencePlan');
    expect(s).toContain('selectExistingForClassify');
    expect(s).not.toMatch(/Promise\.all\([^)]*executeSentencePlan/);
  });
  it('已完成分頁有「萃取全部未萃取（N 句）」；開始前先確認只用免費模型', () => {
    const s = read('src/components/MaterialDetailView.tsx');
    expect(s).toMatch(/萃取全部未萃取（\$\{[^}]+\} 句）/);
    expect(s).toContain('只用免費模型');
    expect(s).toContain('VITE_EXTRACT_BATCH_TEST_ANY_SENTENCE');
  });
  it('單句萃取的 markExtracted 改成交易內以 sentenceId 只改這一句', () => {
    const s = read('src/components/MaterialDetailView.tsx');
    const m = s.slice(s.indexOf('const markExtracted'), s.indexOf('const showExtractMessage'));
    expect(m).toMatch(/runTransaction\(db/);
    expect(m).toContain('markSentencesExtracted');
    expect(m).not.toMatch(/\[\.\.\.material\.sentences\]/);
  });
  it('全域橫幅與結果畫面', () => {
    expect(read('src/App.tsx')).toMatch(/<ExtractStatusBanner/);
    expect(existsSync(resolve(__dirname, '../src/components/BatchExtractResultView.tsx'))).toBe(true);
    const r = read('src/components/BatchExtractResultView.tsx');
    for (const t of ['全選', '全不選', '重試失敗的句子', '放棄', '存入']) expect(r).toContain(t);
    const b = read('src/components/ExtractStatusBanner.tsx');
    expect(b).toContain('jobBannerText');
    expect(b).toContain('resumeUpdate');
  });
  it('刪除教材時一併放棄集體萃取', () => {
    expect(read('src/components/MaterialListView.tsx')).toMatch(/abandonBatchExtract\(/);
  });
  it('句型詳情與練習畫面：在佇列裡且例句少於 5 句時顯示「示範例句產生中」', () => {
    expect(read('src/components/LanguageModelDetailView.tsx')).toContain('示範例句產生中');
    expect(read('src/components/LanguageModelPracticeView.tsx')).toContain('示範例句產生中');
  });
});
