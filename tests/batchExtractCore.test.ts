import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// 集體萃取（docs/plans/batch-extract.md）：後端核心
// 免費多模型排程、每日額度 70%、租約／attempt／leg、單一寫入者、接力、Token 到期、runMode、失敗規則、例句階段

const read = (f: string) => readFileSync(resolve(__dirname, '..', f), 'utf8');
const sched = async () => (await import('../netlify/shared/freeScheduler')) as any;
const core = async () => (await import('../netlify/shared/extractBatch')) as any;

// ── 假的 Firestore（樂觀並行：前置條件不符整筆失敗並重跑） ──
class FakeStore {
  docs = new Map<string, { data: any; v: number }>();
  clock = 0;
  commits = 0;
  hook: ((store: FakeStore) => void) | null = null;   // 每次 commit 前呼叫（模擬別人改了文件）
  get(path: string) { const d = this.docs.get(path); return d ? structuredClone(d.data) : null; }
  put(path: string, data: any) { this.docs.set(path, { data: structuredClone(data), v: ++this.clock }); }
  list(prefix: string) {
    return [...this.docs.entries()].filter(([k]) => k.startsWith(prefix + '/') && !k.slice(prefix.length + 1).includes('/'))
      .map(([k, d]) => ({ id: k.slice(prefix.length + 1), data: structuredClone(d.data) }));
  }
  tx = async <T>(fn: (t: any) => Promise<T>): Promise<T> => {
    for (let attempt = 0; attempt < 5; attempt++) {
      const seen = new Map<string, number | null>();
      const writes: any[] = [];
      const pre = (path: string, fallback: any) => (seen.has(path) ? (seen.get(path) === null ? { exists: false } : { v: seen.get(path) }) : fallback);
      const api = {
        get: async (path: string) => { const d = this.docs.get(path); seen.set(path, d ? d.v : null); return d ? structuredClone(d.data) : null; },
        update: (path: string, data: any, del: string[] = []) => writes.push({ op: 'update', path, data, del, pre: pre(path, { exists: true }) }),
        set: (path: string, data: any) => writes.push({ op: 'set', path, data, pre: seen.has(path) ? pre(path, {}) : {} }),
        replace: (path: string, data: any) => writes.push({ op: 'replace', path, data, pre: seen.has(path) ? pre(path, {}) : {} }),
        create: (path: string, data: any) => writes.push({ op: 'create', path, data, pre: { exists: false } }),
        delete: (path: string) => writes.push({ op: 'delete', path, pre: seen.get(path) ? { v: seen.get(path) } : {} }),
      };
      const result = await fn(api);
      if (writes.length === 0) return result;
      this.hook?.(this);
      const paths = writes.map(w => w.path);
      if (new Set(paths).size !== paths.length) throw new Error('同一筆 commit 寫同一文件兩次');
      if (writes.length > 500) throw new Error('commit 超過 500 筆');
      const ok = writes.every(w => {
        const d = this.docs.get(w.path);
        if (w.pre.exists === false) return !d;
        if (w.pre.exists === true) return !!d;
        if (typeof w.pre.v === 'number') return !!d && d.v === w.pre.v;
        return true;
      });
      if (!ok) continue;
      this.commits++;
      for (const w of writes) {
        if (w.op === 'delete') { this.docs.delete(w.path); continue; }
        const cur = this.docs.get(w.path)?.data;
        let next: any;
        if (w.op === 'replace' || w.op === 'create' || !cur) next = { ...w.data };
        else { next = { ...cur, ...w.data }; for (const f of w.del || []) delete next[f]; }
        for (const k of Object.keys(next)) if (next[k] === undefined) delete next[k];
        this.put(w.path, next);
      }
      return result;
    }
    throw new Error('寫入衝突重試次數已用完');
  };
}

const UID = 'u1', MID = 'm1', APP = 'app';
const base = `artifacts/${APP}/users/${UID}`;
const jobPath = `${base}/extractJobs/${MID}`;
const resultsPath = `${jobPath}/results`;
const materialPath = `${base}/materials/${MID}`;

const LIMITS = [
  { id: 'groq', rpm: 30, tpm: 1_000_000, rpd: 100000, tpd: 100_000_000 },
  { id: 'gemini-3.6-flash', rpm: 30, tpm: 1_000_000, rpd: 100000, tpd: 100_000_000 },
  { id: 'gemma-4-31b-it', rpm: 30, tpm: 1_000_000, rpd: 100000, tpd: 100_000_000 },
];

function setup(n: number, opts: { mastery?: number; job?: any; tokenMs?: number } = {}) {
  const store = new FakeStore();
  store.put(materialPath, { title: 'T', sentences: Array.from({ length: n }, (_, i) => ({ id: `s${i}`, text: `Sentence ${i} has words.`, translation: `句子 ${i}`, mastery: opts.mastery ?? 300 })) });
  store.put(jobPath, { jobId: 'J1', status: 'running', phase: 'extract', runMode: 'resume', attempt: 1, level: 'B1', done: 0, failed: 0, ...(opts.job || {}) });
  let t = 1_000_000;
  const calls: { model: string; prompt: string }[] = [];
  const dispatched: any[] = [];
  const env = {
    store, calls, dispatched,
    now: () => t,
    advance: (ms: number) => { t += ms; },
    callResult: (model: string, prompt: string): any => {
      if (prompt.includes('檢核清單')) return { ok: true, text: JSON.stringify({ results: [{ index: 0, action: 'keep' }] }) };
      if (prompt.includes('依下列句型產生 5 個全新的示範例句')) return { ok: true, text: JSON.stringify([{ en: 'A one.', zh: '一' }, { en: 'B two.', zh: '二' }, { en: 'C three.', zh: '三' }]) };
      return { ok: true, text: JSON.stringify({ patterns: [{ category: 'phrase', text: 'have words', meaningZh: '有字', learningPoint: '重點' }] }) };
    },
  };
  const deps = {
    tx: store.tx,
    listResults: async (p: string) => store.list(p),
    callModel: async (model: string, prompt: string) => { calls.push({ model, prompt }); env.advance(5_000); return env.callResult(model, prompt); },
    dispatchNext: async (body: any) => { dispatched.push(body); return true; },
    now: env.now,
    sleep: async (ms: number) => { env.advance(ms); },
    newId: (() => { let i = 0; return () => `lease${++i}`; })(),
  };
  const input = (o: any = {}) => ({ uid: UID, materialId: MID, attempt: 1, appId: APP, tokenExpiresAt: (opts.tokenMs ?? 1e12), allowAnySentence: false, limits: LIMITS, dailyShare: 0.7, concurrency: 6, ...o });
  return { env, deps, input };
}

const extractCalls = (calls: { prompt: string }[]) => calls.filter(c => !c.prompt.includes('檢核清單') && !c.prompt.includes('示範例句'));

describe('免費模型排程', () => {
  it('依每分鐘請求額度派給還有額度的模型；三個都滿 → 回等待時間', async () => {
    const { createFreeScheduler } = await sched();
    let t = 0;
    const s = createFreeScheduler({ limits: [{ id: 'groq', rpm: 2, tpm: 1e9, rpd: 1e6, tpd: 1e12 }, { id: 'gemini-3.6-flash', rpm: 1, tpm: 1e9, rpd: 1e6, tpd: 1e12 }], dailyShare: 0.7, usedToday: {}, now: () => t });
    const picks: string[] = [];
    for (let i = 0; i < 3; i++) { const p = s.pick(100); picks.push(p.model); s.record(p.model, 100); }
    expect(picks.sort()).toEqual(['gemini-3.6-flash', 'groq', 'groq']);
    const w = s.pick(100);
    expect(w.waitMs).toBeGreaterThan(0);
    t += 61_000;
    expect(s.pick(100).model).toBeTruthy();
  });
  it('每分鐘 token 額度也算', async () => {
    const { createFreeScheduler } = await sched();
    const s = createFreeScheduler({ limits: [{ id: 'groq', rpm: 100, tpm: 8000, rpd: 1e6, tpd: 1e12 }], dailyShare: 1, usedToday: {}, now: () => 0 });
    s.record(s.pick(5000).model, 5000);
    expect(s.pick(5000).waitMs).toBeGreaterThan(0);
  });
  it('每日最多用到 70%（擁有者 D11 保留 30%）：含今天已用的量', async () => {
    const { createFreeScheduler } = await sched();
    const s = createFreeScheduler({ limits: [{ id: 'groq', rpm: 1e6, tpm: 1e12, rpd: 10, tpd: 1e12 }], dailyShare: 0.7, usedToday: { groq: { req: 5, tok: 0 } }, now: () => 0 });
    s.record(s.pick(1).model, 1);
    s.record(s.pick(1).model, 1);
    expect(s.pick(1)).toEqual({ exhausted: true });
    expect(s.usage().groq.req).toBe(7);
  });
  it('每分鐘 429 → 那個模型暫停到 retry-after；每日 429 → 當天不再用；全部每日用完 → exhausted', async () => {
    const { createFreeScheduler } = await sched();
    let t = 0;
    const s = createFreeScheduler({ limits: LIMITS.slice(0, 2), dailyShare: 0.7, usedToday: {}, now: () => t });
    s.rateMinute('groq', 10_000);
    expect(s.pick(1).model).toBe('gemini-3.6-flash');
    s.rateDay('gemini-3.6-flash');
    expect(s.pick(1).waitMs).toBeGreaterThan(0);
    t += 10_001;
    expect(s.pick(1).model).toBe('groq');
    s.rateDay('groq');
    expect(s.pick(1)).toEqual({ exhausted: true });
  });
  it('額度設定由環境變數 JSON 讀取，格式錯誤時用保守的預設值', async () => {
    const { parseFreeLimits, DEFAULT_FREE_LIMITS } = await sched();
    expect(parseFreeLimits(JSON.stringify(LIMITS))).toEqual(LIMITS);
    expect(parseFreeLimits('not json')).toEqual(DEFAULT_FREE_LIMITS);
    expect(parseFreeLimits(undefined)).toEqual(DEFAULT_FREE_LIMITS);
    expect(DEFAULT_FREE_LIMITS.map((l: any) => l.id)).toEqual(['groq', 'gemini-3.6-flash', 'gemma-4-31b-it']);
  });
  it('太平洋時間午夜（每日額度重設）：依時區計算夏令／冬令', async () => {
    const { nextPacificMidnight } = await sched();
    // 2026-12-13 05:00 UTC = 太平洋 12-12 21:00（PST, UTC-8）→ 下一個午夜 = 12-13 08:00 UTC
    expect(nextPacificMidnight(Date.UTC(2026, 11, 13, 5, 0))).toBe(Date.UTC(2026, 11, 13, 8, 0));
    // 2026-07-01 10:00 UTC = 太平洋 03:00（PDT, UTC-7）→ 07-02 07:00 UTC
    expect(nextPacificMidnight(Date.UTC(2026, 6, 1, 10, 0))).toBe(Date.UTC(2026, 6, 2, 7, 0));
  });
});

describe('萃取階段：沒有上限、跨棒接力', () => {
  it('600 句跨多棒全部完成、每句一份結果、每句只萃取一次', async () => {
    const { env, deps, input } = setup(600);
    const { runExtractBatchLeg } = await core();
    let outcome = await runExtractBatchLeg(deps, input());
    let legs = 1;
    while (outcome === 'relayed' && legs < 50) {
      expect(env.dispatched.at(-1)).toEqual({ materialId: MID, attempt: 1 });
      outcome = await runExtractBatchLeg(deps, input());
      legs++;
    }
    expect(outcome).toBe('done');
    expect(legs).toBeGreaterThan(1);
    const results = env.store.list(resultsPath);
    expect(results).toHaveLength(600);
    expect(results.every((r: any) => r.data.state === 'ok' && r.data.jobId === 'J1')).toBe(true);
    const perSentence = new Map<string, number>();
    for (const c of extractCalls(env.calls)) { const m = c.prompt.match(/Sentence (\d+) has/); if (m) perSentence.set(m[1], (perSentence.get(m[1]) || 0) + 1); }
    expect(perSentence.size).toBe(600);
    expect([...perSentence.values()].every(v => v === 1)).toBe(true);
    const job = env.store.get(jobPath);
    expect(job.status).toBe('done');
    expect(job.done).toBe(600);
    expect(job.leaseId).toBeUndefined();
  });
  it('只用 extract-batch 的免費模型；三個模型都有派到', async () => {
    const { env, deps, input } = setup(60);
    const { runExtractBatchLeg } = await core();
    expect(await runExtractBatchLeg(deps, input())).toBe('done');
    expect(new Set(env.calls.map(c => c.model))).toEqual(new Set(['groq', 'gemini-3.6-flash', 'gemma-4-31b-it']));
  });
  it('萃取提示詞不要求示範例句（withSeeds: false）、使用工作文件的程度', async () => {
    const { env, deps, input } = setup(2, { job: { level: 'C1' } });
    const { runExtractBatchLeg } = await core();
    await runExtractBatchLeg(deps, input());
    const e = extractCalls(env.calls)[0].prompt;
    expect(e).not.toContain('seedExamples');
    expect(e).toContain('CEFR C1');
  });
  it('只挑熟練度 ≥ 300、未刪除、未萃取的句子；測試模式包含練習中的句子', async () => {
    const a = setup(4, { mastery: 100 });
    a.env.store.put(materialPath, { sentences: [
      { id: 's0', text: 'A a a.', translation: '', mastery: 300 },
      { id: 's1', text: 'B b b.', translation: '', mastery: 299 },
      { id: 's2', text: 'C c c.', translation: '', mastery: 300, deleted: true },
      { id: 's3', text: 'D d d.', translation: '', mastery: 500, extracted: true },
    ] });
    const { runExtractBatchLeg } = await core();
    await runExtractBatchLeg(a.deps, a.input());
    expect(a.env.store.list(resultsPath).map((r: any) => r.id)).toEqual(['s0']);
    const b = setup(3, { mastery: 0 });
    await runExtractBatchLeg(b.deps, b.input({ allowAnySentence: true }));
    expect(b.env.store.list(resultsPath)).toHaveLength(3);
  });
});

describe('所有權：租約、attempt、leg', () => {
  it('attempt 不符 → stale，不呼叫 AI', async () => {
    const { env, deps, input } = setup(3);
    const { runExtractBatchLeg } = await core();
    expect(await runExtractBatchLeg(deps, input({ attempt: 2 }))).toBe('stale');
    expect(env.calls).toHaveLength(0);
  });
  it('別人持有未過期的租約 → busy；過期 → 可以接手', async () => {
    const { env, deps, input } = setup(2, { job: { leaseId: 'other', leaseUntil: 1_000_000 + 60_000 } });
    const { runExtractBatchLeg } = await core();
    expect(await runExtractBatchLeg(deps, input())).toBe('busy');
    env.advance(120_000);
    expect(await runExtractBatchLeg(deps, input())).toBe('done');
  });
  it('執行中工作被取消／attempt 改變 → 寫入整筆失敗、停止、不再寫結果', async () => {
    const { env, deps, input } = setup(200);
    let n = 0;
    env.store.hook = (s) => { if (++n === 3) { const j = s.get(jobPath); s.put(jobPath, { ...j, attempt: 2, status: 'running' }); } };
    const { runExtractBatchLeg } = await core();
    expect(await runExtractBatchLeg(deps, input())).toBe('lost');
    const before = env.store.list(resultsPath).length;
    expect(before).toBeLessThan(200);
    env.store.hook = null;
    expect(env.store.list(resultsPath).length).toBe(before);
  });
  it('單一寫入者：每次 commit 最多 100 筆結果，且同一筆 commit 帶工作文件的前置條件', () => {
    const src = read('netlify/shared/extractBatch.ts');
    expect(src).toMatch(/MAX_COMMIT_WRITES = 100/);
    expect(src).toMatch(/LEASE_MS = 180_000/);
  });
  it('殘留的舊結果文件（別的 jobId、有 plan／saved）被整份取代，不留舊欄位', async () => {
    const { env, deps, input } = setup(1);
    env.store.put(`${resultsPath}/s0`, { jobId: 'OLD', state: 'ok', plan: { x: 1 }, saved: true, patterns: [] });
    const { runExtractBatchLeg } = await core();
    expect(await runExtractBatchLeg(deps, input())).toBe('done');
    const r = env.store.get(`${resultsPath}/s0`);
    expect(r.jobId).toBe('J1');
    expect(r.plan).toBeUndefined();
    expect(r.saved).toBeUndefined();
  });
});

describe('失敗規則（O-4、O-14、O-17）', () => {
  it('429 不算次數，改派其他模型後成功', async () => {
    const { env, deps, input } = setup(3);
    let first = true;
    const orig = env.callResult;
    env.callResult = (m: string, p: string) => { if (first && m === 'groq') { first = false; return { ok: false, kind: 'rateMinute', retryAfterMs: 30_000, message: '' }; } return orig(m, p); };
    const { runExtractBatchLeg } = await core();
    expect(await runExtractBatchLeg(deps, input())).toBe('done');
    expect(env.store.list(resultsPath).every((r: any) => r.data.state === 'ok')).toBe(true);
  });
  it('萃取解析失敗 2 次 → failed；逾時 3 次 → failed', async () => {
    const { env, deps, input } = setup(2);
    const orig = env.callResult;
    env.callResult = (m: string, p: string) => {
      if (p.includes('Sentence 0 has') && !p.includes('檢核清單')) return { ok: true, text: 'not json' };
      if (p.includes('Sentence 1 has') && !p.includes('檢核清單')) return { ok: false, kind: 'timeout', message: '' };
      return orig(m, p);
    };
    const { runExtractBatchLeg } = await core();
    expect(await runExtractBatchLeg(deps, input())).toBe('done');
    const r0 = env.store.get(`${resultsPath}/s0`), r1 = env.store.get(`${resultsPath}/s1`);
    expect(r0.state).toBe('failed');
    expect(r1.state).toBe('failed');
    expect(r1.reason).toBe('timeout');
    expect(extractCalls(env.calls).filter(c => c.prompt.includes('Sentence 0 has'))).toHaveLength(2);
    expect(extractCalls(env.calls).filter(c => c.prompt.includes('Sentence 1 has'))).toHaveLength(3);
  });
  it('審核失敗不重試、不計次：ok＋reviewed:false＋沿用萃取句型', async () => {
    const { env, deps, input } = setup(1);
    const orig = env.callResult;
    env.callResult = (m: string, p: string) => (p.includes('檢核清單') ? { ok: true, text: '{bad' } : orig(m, p));
    const { runExtractBatchLeg } = await core();
    await runExtractBatchLeg(deps, input());
    const r = env.store.get(`${resultsPath}/s0`);
    expect(r.state).toBe('ok');
    expect(r.review.reviewed).toBe(false);
    expect(r.patterns.map((p: any) => p.text)).toEqual(['have words']);
    expect(env.calls.filter(c => c.prompt.includes('檢核清單'))).toHaveLength(1);
  });
  it('句子超過 1000 字 → failed（太長），不呼叫 AI', async () => {
    const { env, deps, input } = setup(1);
    env.store.put(materialPath, { sentences: [{ id: 's0', text: 'a '.repeat(600), translation: '', mastery: 300 }] });
    const { runExtractBatchLeg } = await core();
    await runExtractBatchLeg(deps, input());
    expect(env.store.get(`${resultsPath}/s0`)).toMatchObject({ state: 'failed', reason: 'tooLong' });
    expect(env.calls).toHaveLength(0);
  });
  it('resume 跳過 ok 與 failed；retryFailed 只重做較早失敗與沒有結果的句子', async () => {
    const { env, deps, input } = setup(3, { job: { runMode: 'retryFailed', attempt: 2 } });
    env.store.put(`${resultsPath}/s0`, { jobId: 'J1', attempt: 1, state: 'ok', patterns: [] });
    env.store.put(`${resultsPath}/s1`, { jobId: 'J1', attempt: 1, state: 'failed', reason: 'parse' });
    const { runExtractBatchLeg } = await core();
    expect(await runExtractBatchLeg(deps, input({ attempt: 2 }))).toBe('done');
    const done = new Set(extractCalls(env.calls).map(c => c.prompt.match(/Sentence (\d+) has/)?.[1]));
    expect(done).toEqual(new Set(['1', '2']));
    const c = setup(3, { job: { runMode: 'resume' } });
    c.env.store.put(`${resultsPath}/s0`, { jobId: 'J1', attempt: 1, state: 'ok', patterns: [] });
    c.env.store.put(`${resultsPath}/s1`, { jobId: 'J1', attempt: 1, state: 'failed', reason: 'parse' });
    await runExtractBatchLeg(c.deps, c.input());
    expect(new Set(extractCalls(c.env.calls).map(x => x.prompt.match(/Sentence (\d+) has/)?.[1]))).toEqual(new Set(['2']));
  });
  it('retryFailed 跨棒：這次 attempt 才失敗的句子不再重做', async () => {
    const { env, deps, input } = setup(2, { job: { runMode: 'retryFailed', attempt: 3 } });
    env.store.put(`${resultsPath}/s0`, { jobId: 'J1', attempt: 3, state: 'failed', reason: 'parse' });
    env.store.put(`${resultsPath}/s1`, { jobId: 'J1', attempt: 2, state: 'failed', reason: 'parse' });
    const { runExtractBatchLeg } = await core();
    await runExtractBatchLeg(deps, input({ attempt: 3 }));
    expect(new Set(extractCalls(env.calls).map(c => c.prompt.match(/Sentence (\d+) has/)?.[1]))).toEqual(new Set(['1']));
  });
});

describe('暫停：Token 到期、每日額度、沒有進度', () => {
  it('Token 剩餘時間不夠跑下一棒 → 不派工、寫 paused（token）', async () => {
    const { env, deps, input } = setup(600, { tokenMs: 1_000_000 + 20 * 60_000 });
    const { runExtractBatchLeg } = await core();
    expect(await runExtractBatchLeg(deps, input())).toBe('paused');
    expect(env.dispatched).toHaveLength(0);
    expect(env.store.get(jobPath)).toMatchObject({ status: 'paused', pauseReason: 'token' });
  });
  it('三個模型都到每日上限 → paused（freeQuota）＋ resumeAfter＝下一個太平洋午夜；已完成的有寫入', async () => {
    const { env, deps, input } = setup(10);
    const orig = env.callResult;
    let n = 0;
    env.callResult = (m: string, p: string) => (++n > 6 ? { ok: false, kind: 'rateDay', message: '' } : orig(m, p));
    const { runExtractBatchLeg } = await core();
    const { nextPacificMidnight } = await sched();
    expect(await runExtractBatchLeg(deps, input({ concurrency: 1 }))).toBe('paused');
    const job = env.store.get(jobPath);
    expect(job.pauseReason).toBe('freeQuota');
    expect(job.resumeAfter).toBe(nextPacificMidnight(env.now()));
    expect(env.store.list(resultsPath).length).toBeGreaterThan(0);
  });
  it('集體萃取自己的每日用量記在 extractUsage/{太平洋日期}，到 70% 就暫停', async () => {
    const { env, deps, input } = setup(10);
    const small = LIMITS.map(l => ({ ...l, rpd: 4 }));   // 70% → 每個模型 2 次
    const { runExtractBatchLeg } = await core();
    expect(await runExtractBatchLeg(deps, input({ limits: small }))).toBe('paused');
    expect(env.calls.length).toBe(6);
    const usage = env.store.list(`${base}/extractUsage`);
    expect(usage).toHaveLength(1);
    expect(usage[0].data.groq.req).toBe(2);
  });
  it('一整棒沒有任何一句變成 ok 或 failed → error', async () => {
    const { env, deps, input } = setup(3);
    env.callResult = () => ({ ok: false, kind: 'rateMinute', retryAfterMs: 60_000, message: '' });
    const { runExtractBatchLeg } = await core();
    expect(await runExtractBatchLeg(deps, input())).toBe('error');
    expect(env.dispatched).toHaveLength(0);
    expect(env.store.get(jobPath).status).toBe('error');
  });
  it('教材不存在 → error', async () => {
    const { env, deps, input } = setup(1);
    env.store.docs.delete(materialPath);
    const { runExtractBatchLeg } = await core();
    expect(await runExtractBatchLeg(deps, input())).toBe('error');
    expect(env.calls).toHaveLength(0);
  });
});

describe('例句階段（第 7 節）', () => {
  const pp = (id: string) => `${base}/languagePatterns/${id}`;
  it('只補例句少於 5 句的句型、保留原有例句；已滿 5 句、被刪的略過；完成後刪工作文件與殘留結果', async () => {
    const { env, deps, input } = setup(0, { job: { phase: 'seeds', seedQueue: ['p1', 'p2', 'p3'], seedDoneIds: [], seedDone: 0 } });
    env.store.put(pp('p1'), { text: 'have words', meaningZh: '有', usageContext: '', category: 'phrase', seedExamples: [{ en: 'Old one.', zh: '舊' }] });
    env.store.put(pp('p2'), { text: 'x', meaningZh: '', usageContext: '', category: 'phrase', seedExamples: Array.from({ length: 5 }, (_, i) => ({ en: `E${i}.`, zh: 'z' })) });
    env.store.put(`${resultsPath}/s0`, { jobId: 'J1', state: 'ok' });
    const { runExtractBatchLeg } = await core();
    expect(await runExtractBatchLeg(deps, input())).toBe('seedsDone');
    expect(env.store.get(pp('p1')).seedExamples.map((e: any) => e.en)).toEqual(['Old one.', 'A one.', 'B two.', 'C three.']);
    expect(env.store.get(pp('p2')).seedExamples).toHaveLength(5);
    expect(env.calls.filter(c => c.prompt.includes('示範例句'))).toHaveLength(1);
    expect(env.calls[0].prompt).toContain('Old one.');   // 原有例句放進不可重複清單
    expect(env.store.get(jobPath)).toBeNull();
    expect(env.store.list(resultsPath)).toHaveLength(0);
  });
  it('同一句型產生失敗 2 次 → 略過並記在 seedSkipped；每日額度用完 → paused 且續接仍在例句階段', async () => {
    const a = setup(0, { job: { phase: 'seeds', seedQueue: ['p1'], seedDoneIds: [], seedDone: 0 } });
    a.env.store.put(pp('p1'), { text: 't', meaningZh: '', usageContext: '', category: 'phrase', seedExamples: [] });
    a.env.callResult = () => ({ ok: true, text: '[]' });
    const { runExtractBatchLeg } = await core();
    expect(await runExtractBatchLeg(a.deps, a.input())).toBe('seedsDone');
    expect(a.env.calls).toHaveLength(2);
    const b = setup(0, { job: { phase: 'seeds', seedQueue: ['p1', 'p2'], seedDoneIds: [], seedDone: 0 } });
    b.env.store.put(pp('p1'), { text: 't', meaningZh: '', usageContext: '', category: 'phrase', seedExamples: [] });
    b.env.store.put(pp('p2'), { text: 'u', meaningZh: '', usageContext: '', category: 'phrase', seedExamples: [] });
    b.env.callResult = () => ({ ok: false, kind: 'rateDay', message: '' });
    expect(await runExtractBatchLeg(b.deps, b.input())).toBe('paused');
    expect(b.env.store.get(jobPath)).toMatchObject({ status: 'paused', phase: 'seeds', pauseReason: 'freeQuota' });
  });
  it('寫回以讀到的版本為前置條件：使用者在背景寫入前已手動產生 5 句 → 略過不覆蓋', async () => {
    const { env, deps, input } = setup(0, { job: { phase: 'seeds', seedQueue: ['p1'], seedDoneIds: [], seedDone: 0 } });
    env.store.put(pp('p1'), { text: 't', meaningZh: '', usageContext: '', category: 'phrase', seedExamples: [] });
    const orig = env.callResult;
    env.callResult = (m: string, p: string) => {
      env.store.put(pp('p1'), { text: 't', meaningZh: '', usageContext: '', category: 'phrase', seedExamples: Array.from({ length: 5 }, (_, i) => ({ en: `U${i}.`, zh: 'u' })) });
      return orig(m, p);
    };
    const { runExtractBatchLeg } = await core();
    await runExtractBatchLeg(deps, input());
    expect(env.store.get(pp('p1')).seedExamples.map((e: any) => e.en)).toEqual(['U0.', 'U1.', 'U2.', 'U3.', 'U4.']);
  });
});

describe('背景函式外殼', () => {
  const s = () => read('netlify/functions/extract-batch.ts');
  it('Background Function；白名單 EXTRACT_BATCH_UIDS；一律回 200', () => {
    expect(s()).toContain('export const config = { background: true }');
    expect(s()).toContain('EXTRACT_BATCH_UIDS');
    expect(s()).not.toMatch(/status: (4|5)\d\d/);
  });
  // 擁有者 2026-12-13 改口並同意修改本測試：沒設定白名單時所有正式登入的帳號都能用
  it('白名單判斷：沒設定時都能用；設定後只限名單內', async () => {
    const { isBatchAllowed } = await core();
    expect(isBatchAllowed('u1', undefined)).toBe(true);
    expect(isBatchAllowed('u1', '')).toBe(true);
    expect(isBatchAllowed('u1', ' , ')).toBe(true);
    expect(isBatchAllowed('u1', 'u0, u1 ,u2')).toBe(true);
    expect(isBatchAllowed('u9', 'u0,u1')).toBe(false);
  });
  it('派工只送到請求本身且在允許清單的 origin；不退回 process.env.URL', () => {
    expect(s()).toMatch(/isAllowedOrigin/);
    expect(s()).not.toMatch(/process\.env\.URL\)\.origin : null/);
  });
  it('Token 到期時間由 JWT 的 exp 解析', async () => {
    const { tokenExpiresAt } = await core();
    const payload = Buffer.from(JSON.stringify({ exp: 2_000_000_000 })).toString('base64url');
    expect(tokenExpiresAt(`h.${payload}.s`)).toBe(2_000_000_000_000);
    expect(tokenExpiresAt('bad')).toBe(0);
  });
  it('日誌不記句子內容與 Token', () => {
    for (const f of ['netlify/functions/extract-batch.ts', 'netlify/shared/extractBatch.ts']) {
      const src = read(f);
      expect(src).not.toMatch(/console\.(log|warn|error)\([^)]*(idToken|sentence\.text|prompt)/);
      expect(src).not.toMatch(/log\(`[^`]*\$\{[^}]*(\.text|idToken|prompt)/);
    }
  });
});
