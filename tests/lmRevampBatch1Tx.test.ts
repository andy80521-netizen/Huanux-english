import { describe, it, expect, vi, beforeEach } from 'vitest';
import { getSydneyCalendarDaysDiff } from '../src/utils/sydneyTime';

// 第 ① 批審查補充：實際執行交易函式（以假的 Firestore 交易），不只比對原始碼
const store = new Map<string, any>();
const updates: { path: string; data: any }[] = [];
vi.mock('../src/firebase', () => ({ auth: { currentUser: { uid: 'u1' } }, db: {}, appId: 'app' }));
vi.mock('firebase/firestore', () => ({
  doc: (_db: unknown, path: string) => ({ path }),
  runTransaction: async (_db: unknown, fn: (tx: any) => Promise<unknown>) => fn({
    get: async (ref: { path: string }) => ({ exists: () => store.has(ref.path), data: () => structuredClone(store.get(ref.path)) }),
    update: (ref: { path: string }, data: any) => { updates.push({ path: ref.path, data }); store.set(ref.path, { ...store.get(ref.path), ...data }); },
    set: () => { throw new Error('不應呼叫 set'); },
  }),
}));

const P = (id: string) => `artifacts/app/users/u1/languagePatterns/${id}`;
const sent = (over: any = {}) => ({ id: 'p_0_0', text: 'x', checked: true, groupIndex: 0, mastery: 0, attemptCount: 0, ...over });
const NOW = Date.UTC(2026, 11, 27, 2, 0, 0);

beforeEach(() => { store.clear(); updates.length = 0; });

describe('updatePatternSentences（Codex P1：呼叫端原地修改陣列）', () => {
  it('用 push 原地加第一句 → 同一筆 update 寫入隔天到期的 review', async () => {
    const { updatePatternSentences } = await import('../src/services/sentenceWrites');
    store.set(P('a'), { exampleSentences: [] });
    await updatePatternSentences('a', (s) => { s.push(sent()); return s; });
    expect(updates).toHaveLength(1);
    const r = updates[0].data.review;
    expect(r.level).toBe(0);
    expect(getSydneyCalendarDaysDiff(Date.now(), r.dueAt)).toBe(1);
  });
  it('原本已有已檢查句子 → 不寫 review；已有 review → 不覆蓋', async () => {
    const { updatePatternSentences } = await import('../src/services/sentenceWrites');
    store.set(P('b'), { exampleSentences: [sent()] });
    await updatePatternSentences('b', (s) => { s.push(sent({ id: 'p_0_1' })); return s; });
    expect(updates[0].data).not.toHaveProperty('review');
    store.set(P('c'), { exampleSentences: [], review: { level: 3, dueAt: 5 } });
    await updatePatternSentences('c', (s) => { s.push(sent()); return s; });
    expect(updates[1].data).not.toHaveProperty('review');
  });
});

describe('recordPatternResults', () => {
  it('只寫 appliedCount、review；找不到的句型略過；同輪重複合併；同 turnId 重送不再套用', async () => {
    const { recordPatternResults } = await import('../src/services/patternReviewWrites');
    store.set(P('a'), { exampleSentences: [sent()], appliedCount: 1, review: { level: 1, dueAt: NOW }, mastery: 'keep' });
    const w1 = await recordPatternResults([
      { patternId: 'a', result: 'correct' }, { patternId: 'a', result: 'hint' }, { patternId: 'gone', result: 'correct' },
    ], 's:0:0', NOW, NOW);
    expect(w1).toEqual(['a']);
    expect(updates).toHaveLength(1);
    expect(Object.keys(updates[0].data).sort()).toEqual(['appliedCount', 'review']);
    expect(updates[0].data.appliedCount).toBe(2);
    expect(updates[0].data.review.level).toBe(1);          // hint 優先：不升級
    expect(updates[0].data.review.lastResult).toBe('hint');
    const w2 = await recordPatternResults([{ patternId: 'a', result: 'wrong' }], 's:0:0', NOW, NOW);
    expect(w2).toEqual([]);
    expect(updates).toHaveLength(1);
  });
});
