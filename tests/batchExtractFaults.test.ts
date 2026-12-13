import { describe, it, expect } from 'vitest';

// 集體萃取：故障注入的行為測試（審查第 3 輪，Codex：以行為而不是原始碼字串驗證）

class FakeStore {
  docs = new Map<string, { data: any; v: number }>();
  clock = 0;
  commits = 0;
  hook: ((store: FakeStore) => void) | null = null;   // 每次 commit 前呼叫（模擬別人改了文件）
  failCommits = 0;   // 接下來幾次 commit 直接丟錯（模擬網路／5xx）
  getFault: ((path: string) => Error | null) | null = null;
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
        get: async (path: string) => { const f = this.getFault?.(path); if (f) throw f; const d = this.docs.get(path); seen.set(path, d ? d.v : null); return d ? structuredClone(d.data) : null; },
        update: (path: string, data: any, del: string[] = []) => writes.push({ op: 'update', path, data, del, pre: pre(path, { exists: true }) }),
        set: (path: string, data: any) => writes.push({ op: 'set', path, data, pre: seen.has(path) ? pre(path, {}) : {} }),
        replace: (path: string, data: any) => writes.push({ op: 'replace', path, data, pre: seen.has(path) ? pre(path, {}) : {} }),
        create: (path: string, data: any) => writes.push({ op: 'create', path, data, pre: { exists: false } }),
        delete: (path: string) => writes.push({ op: 'delete', path, pre: seen.get(path) ? { v: seen.get(path) } : {} }),
      };
      const result = await fn(api);
      if (writes.length === 0) return result;
      this.hook?.(this);
      if (this.failCommits > 0) { this.failCommits--; throw new Error('HTTP 503'); }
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
const LIMITS = ['groq', 'gemini-3.6-flash', 'gemma-4-31b-it'].map(id => ({ id, rpm: 30, tpm: 1e9, rpd: 1e6, tpd: 1e12 }));

function setup(n: number, job: any = {}) {
  const store = new FakeStore();
  store.put(materialPath, { sentences: Array.from({ length: n }, (_, i) => ({ id: `s${i}`, text: `Sentence ${i} has words.`, translation: '', mastery: 300 })) });
  store.put(jobPath, { jobId: 'J1', status: 'running', phase: 'extract', runMode: 'resume', attempt: 1, level: 'B1', ...job });
  let t = 1_000_000;
  let calls = 0;
  const env = { store, now: () => t, onCall: (_n: number) => {}, prompts: [] as string[], callMs: 3000 };
  const deps = {
    tx: store.tx,
    listResults: async (p: string) => store.list(p),
    callModel: async (_m: string, prompt: string) => {
      calls++; env.prompts.push(prompt); t += env.callMs; env.onCall(calls);
      if (prompt.includes('檢核清單')) return { ok: true, text: JSON.stringify({ results: [] }) };
      if (prompt.includes('依下列句型產生 5 個全新的示範例句')) return { ok: true, text: JSON.stringify([{ en: 'A a.', zh: '一' }, { en: 'B b.', zh: '二' }, { en: 'C c.', zh: '三' }]) };
      return { ok: true, text: JSON.stringify([{ category: 'phrase', text: 'have words', meaningZh: '有', learningPoint: '重點' }]) };
    },
    dispatchNext: async () => true,
    now: env.now,
    sleep: async (ms: number) => { t += ms; },
    newId: (() => { let i = 0; return () => `lease${++i}`; })(),
  };
  const input = (o: any = {}) => ({ uid: UID, materialId: MID, attempt: 1, appId: APP, tokenExpiresAt: 1e13, allowAnySentence: false, limits: LIMITS, dailyShare: 0.7, concurrency: 3, ...o });
  return { env, deps, input };
}
const core = async () => (await import('../netlify/shared/extractBatch')) as any;

describe('最後一批寫入的故障注入', () => {
  it('最後一批寫入失敗一次 → 重試後全部寫入、才標成完成', async () => {
    const { env, deps, input } = setup(5);
    env.callMs = 100;   // 呼叫很快：中途不會寫入（每 2 秒一次），所有結果都在最後一批
    env.onCall = (n) => { if (n === 10) env.store.failCommits = 1; };   // 最後一批寫入失敗一次
    const { runExtractBatchLeg } = await core();
    expect(await runExtractBatchLeg(deps, input())).toBe('done');
    expect(env.store.list(resultsPath)).toHaveLength(5);
    expect(env.store.get(jobPath)).toMatchObject({ status: 'done', done: 5 });
  });
  it('連續 3 次寫入失敗 → error（不會標成完成），之後重試可以接著做', async () => {
    const { env, deps, input } = setup(5);
    env.callMs = 100;
    env.onCall = (n) => { if (n === 10) env.store.failCommits = 3; };
    const { runExtractBatchLeg } = await core();
    expect(await runExtractBatchLeg(deps, input())).toBe('error');
    const job = env.store.get(jobPath);
    expect(job.status).toBe('error');
    expect(job.status).not.toBe('done');
  });
  it('中途偶發一次寫入失敗 → 不影響整棒，全部完成', async () => {
    const { env, deps, input } = setup(30);
    env.onCall = (n) => { if (n === 7) env.store.failCommits = 1; };
    const { runExtractBatchLeg } = await core();
    expect(await runExtractBatchLeg(deps, input())).toBe('done');
    expect(env.store.list(resultsPath)).toHaveLength(30);
  });
});

describe('規則擋住每日用量文件', () => {
  it('認領時讀用量文件 403 → 工作照常完成、不寫用量', async () => {
    const { env, deps, input } = setup(3);
    const { FirestoreRestError } = await import('../netlify/shared/firestoreRest');
    env.store.getFault = (p) => (p.includes('/extractUsage/') ? new FirestoreRestError('denied', 403, 'PERMISSION_DENIED') : null);
    const { runExtractBatchLeg } = await core();
    expect(await runExtractBatchLeg(deps, input())).toBe('done');
    expect(env.store.list(resultsPath)).toHaveLength(3);
    expect(env.store.list(`${base}/extractUsage`)).toHaveLength(0);
  });
});

describe('每日用量：兩份工作同時跑不會互相覆蓋', () => {
  it('另一份工作在中途寫了用量 → 寫回的是兩者相加', async () => {
    const { env, deps, input } = setup(3);
    const { pacificDateKey } = await import('../netlify/shared/freeScheduler');
    const usagePath = `${base}/extractUsage/${pacificDateKey(env.now())}`;
    env.onCall = (n) => { if (n === 1) env.store.put(usagePath, { groq: { req: 50, tok: 0 } }); };   // 別的工作寫入
    const { runExtractBatchLeg } = await core();
    await runExtractBatchLeg(deps, input());
    const u = env.store.get(usagePath);
    const total = Object.values(u).reduce((a: number, x: any) => a + x.req, 0);
    expect(total).toBe(50 + 6);   // 別人的 50 次＋自己 3 句×2 次
  });
});

describe('重試失敗句跨續接（retryBase）', () => {
  it('續接後（attempt 變大）仍不重做這一輪已失敗的句子', async () => {
    const { env, deps, input } = setup(3, { runMode: 'retryFailed', attempt: 3, retryBase: 2 });
    env.store.put(`${resultsPath}/s0`, { jobId: 'J1', attempt: 2, state: 'failed', reason: 'parse' });   // 這一輪（從 attempt 2 開始）失敗的
    env.store.put(`${resultsPath}/s1`, { jobId: 'J1', attempt: 1, state: 'failed', reason: 'parse' });   // 上一輪失敗的
    const { runExtractBatchLeg } = await core();
    await runExtractBatchLeg(deps, input({ attempt: 3 }));
    const redone = new Set(env.prompts.filter(p => !p.includes('檢核清單')).map(p => p.match(/Sentence (\d+) has/)?.[1]));
    expect(redone).toEqual(new Set(['1', '2']));
  });
});

describe('例句階段並行寫入', () => {
  it('12 個句型同時完成 → 全部寫入、seedDone＝12、工作文件刪除（沒有衝突用完）', async () => {
    const ids = Array.from({ length: 12 }, (_, i) => `p${i}`);
    const { env, deps, input } = setup(0, { phase: 'seeds', seedQueue: ids, seedDoneIds: [], seedDone: 0 });
    for (const id of ids) env.store.put(`${base}/languagePatterns/${id}`, { text: id, meaningZh: '', usageContext: '', category: 'phrase', seedExamples: [] });
    const { runExtractBatchLeg } = await core();
    expect(await runExtractBatchLeg(deps, input({ concurrency: 12 }))).toBe('seedsDone');
    for (const id of ids) expect(env.store.get(`${base}/languagePatterns/${id}`).seedExamples).toHaveLength(3);
    expect(env.store.get(jobPath)).toBeNull();
  });
});
