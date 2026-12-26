import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// 規劃：docs/plans/lm-revamp.md 第 ④ 批（④a 舊功能連動；驗收 21）
const read = (f: string) => readFileSync(resolve(__dirname, '..', f), 'utf8');

vi.mock('../netlify/shared/auth', () => ({ verifyRealUser: async () => ({ uid: 'u1' }), verifyRealUserToken: async () => ({ uid: 'u1' }) }));
const ai = vi.hoisted(() => ({ text: '' }));
vi.mock('../netlify/shared/aiKeys', async (orig) => {
  const real = await orig<any>();
  return { ...real, callQualityText: async () => ai.text };
});
const post = (payload: any) => new Request('https://x', { method: 'POST', headers: { Authorization: 'Bearer t' }, body: JSON.stringify({ task: 'reviewRetell', payload }) });
const targets = [
  { id: 'ice', text: 'break the ice', meaningZh: '打破僵局', category: 'structural' },
  { id: 'salt', text: 'take sth with a grain of salt', meaningZh: '半信半疑', category: 'structural' },
  { id: 'bird', text: 'The early bird catches the worm.', meaningZh: '早起的鳥兒有蟲吃', category: 'proverb' },
];
const aiReply = (patternUsage: any[]) => JSON.stringify({ coverage: { covered: [], missed: [] }, corrections: [], patternUsage, modelAnswer: '', comment: '', contentScore: 50, languageScore: 50 });
async function run(transcript: string, patternUsage: any[]) {
  ai.text = aiReply(patternUsage);
  const { default: handler } = await import('../netlify/functions/ai-text');
  const res = await handler(post({ segmentText: 'text', transcript, targetPatterns: targets }));
  return res.json();
}

describe('驗收 21：複述判定契約與情境接話一致', () => {
  it('用對要有逐字稿裡的 evidence 且完整比對到；否則算沒用到', async () => {
    const d = await run('He broke the ice at the party', [
      { id: 'ice', status: 'correct', evidence: 'broke the ice' },
      { id: 'salt', status: 'correct', evidence: 'took it with a grain of salt' },
    ]);
    expect(d.contract).toBe(2);
    const by = Object.fromEntries(d.patternUsage.map((u: any) => [u.id, u.status]));
    expect(by.ice).toBe('correct');
    expect(by.salt).toBe('unused');
    expect(by.bird).toBe('unused');
  });
  it('用錯要有 wrongType；結構錯可以是 partial；缺 wrongType 降為用對（須完整比對）', async () => {
    const d = await run('take it with salt and I broke the ice', [
      { id: 'salt', status: 'incorrect', wrongType: 'structure', evidence: 'take it with salt', corrected: 'take it with a grain of salt' },
      { id: 'ice', status: 'incorrect', evidence: 'broke the ice' },
    ]);
    const by = Object.fromEntries(d.patternUsage.map((u: any) => [u.id, u]));
    expect(by.salt.status).toBe('incorrect');
    expect(by.salt.wrongType).toBe('structure');
    expect(by.ice.status).toBe('correct');
  });
  it('只差易混淆字（a／the）的用錯 → 不算用錯', async () => {
    const d = await run('he broke a ice', [
      { id: 'ice', status: 'incorrect', wrongType: 'structure', evidence: 'he broke a ice', corrected: 'he broke the ice' },
    ]);
    expect(d.patternUsage.find((u: any) => u.id === 'ice').status).not.toBe('incorrect');
  });
});

// ── saveRetell：寫入排程 ──
const rr = vi.hoisted(() => ({ calls: [] as any[] }));
vi.mock('../src/services/patternReviewWrites', () => ({ recordPatternResults: vi.fn(async (r: any, turnId: string, anchor: number) => { rr.calls.push({ r, turnId, anchor }); return r.map((x: any) => x.patternId); }) }));
vi.mock('../src/firebase', () => ({ auth: { currentUser: { uid: 'u1' } }, db: {}, appId: 'app' }));
vi.mock('firebase/firestore', () => ({
  collection: () => ({}), doc: () => ({}), query: () => ({}), where: () => ({}),
  addDoc: vi.fn(async () => ({ id: 'R1' })), updateDoc: vi.fn(async () => {}), increment: (n: number) => n,
  getDoc: vi.fn(), getDocs: vi.fn(), setDoc: vi.fn(),
}));

describe('驗收 21：複述用對＝情境接話用對；用錯（新契約）影響排程', () => {
  beforeEach(() => { rr.calls = []; });
  it('correct → correct、incorrect → wrong、unused 不寫；turnId 以複述紀錄 id 區分', async () => {
    const { saveRetell } = await import('../src/services/retell');
    const { REVAMP_START } = await import('../src/constants');
    await saveRetell({ materialId: 'm', segmentIndex: 0, segmentTitle: 't', transcript: 'x', targetPatterns: [], createdAt: 1,
      feedback: { contract: 2, coverage: { covered: [], missed: [] }, corrections: [], modelAnswer: '', comment: '', contentScore: 0, languageScore: 0,
        patternUsage: [{ id: 'a', status: 'correct', note: '' }, { id: 'b', status: 'incorrect', note: '' }, { id: 'c', status: 'unused', note: '' }] } as any });
    expect(rr.calls).toHaveLength(1);
    expect(rr.calls[0].turnId).toBe('retell:R1');
    expect(rr.calls[0].anchor).toBe(REVAMP_START);
    expect(rr.calls[0].r).toEqual([{ patternId: 'a', result: 'correct' }, { patternId: 'b', result: 'wrong' }]);
  });
  it('舊契約的回饋（沒有 contract）：用錯不影響排程', async () => {
    const { saveRetell } = await import('../src/services/retell');
    await saveRetell({ materialId: 'm', segmentIndex: 0, segmentTitle: 't', transcript: 'x', targetPatterns: [], createdAt: 1,
      feedback: { coverage: { covered: [], missed: [] }, corrections: [], modelAnswer: '', comment: '', contentScore: 0, languageScore: 0,
        patternUsage: [{ id: 'a', status: 'correct', note: '' }, { id: 'b', status: 'incorrect', note: '' }] } as any });
    expect(rr.calls[0].r).toEqual([{ patternId: 'a', result: 'correct' }]);
  });
  it('不再延後舊維持複習；重逢只記錄；挑提示句型看活用度', () => {
    expect(read('src/services/retell.ts')).not.toMatch(/postponeMaintenance/);
    expect(read('src/services/sightings.ts')).not.toMatch(/postponeMaintenance/);
    expect(read('src/services/retell.ts')).toMatch(/getUsageCount\(/);
    expect(read('src/services/retell.ts')).not.toMatch(/getMasteredCount/);
  });
});

describe('審查第 1 輪補充（Codex、子代理）', () => {
  it('疑似辨識錯誤 → 不判用錯（與情境接話相同）', async () => {
    ai.text = JSON.stringify({ coverage: { covered: [], missed: [] }, corrections: [], modelAnswer: '', comment: '', contentScore: 0, languageScore: 0, recognitionSuspect: true,
      patternUsage: [{ id: 'salt', status: 'incorrect', wrongType: 'structure', evidence: 'take it with salt' }] });
    const { default: handler } = await import('../netlify/functions/ai-text');
    const d = await (await handler(post({ segmentText: 'text', transcript: 'take it with salt', targetPatterns: targets }))).json();
    expect(d.patternUsage.find((u: any) => u.id === 'salt').status).toBe('unused');
  });
  it('判定被後端改掉時，不沿用 AI 原本的說明', async () => {
    const d = await run('nothing here', [{ id: 'ice', status: 'correct', evidence: 'broke the ice', note: '自然地用到了' }]);
    const u = d.patternUsage.find((x: any) => x.id === 'ice');
    expect(u.status).toBe('unused');
    expect(u.note).not.toContain('自然地用到了');
  });
  it('排程寫入失敗 → 回傳待重試資料（相同 turnId）', async () => {
    const mod = await import('../src/services/patternReviewWrites');
    (mod.recordPatternResults as any).mockRejectedValueOnce(new Error('offline'));
    const { saveRetell } = await import('../src/services/retell');
    const pending = await saveRetell({ materialId: 'm', segmentIndex: 0, segmentTitle: 't', transcript: 'x', targetPatterns: [], createdAt: 1,
      feedback: { contract: 2, coverage: { covered: [], missed: [] }, corrections: [], modelAnswer: '', comment: '', contentScore: 0, languageScore: 0,
        patternUsage: [{ id: 'a', status: 'correct', note: '' }] } as any });
    expect(pending).toEqual({ turnId: 'retell:R1', results: [{ patternId: 'a', result: 'correct' }] });
  });
});
