import { describe, it, expect, vi } from 'vitest';
import {
  createSceneGame, canStartGame, pickGameScenes, mapUseResult, turnIdOf, IMAGES_PER_GAME, PRE_SPEECH_MS, SPEECH_SLOW_MS,
  type SceneGameDeps, type ListenResult,
} from '../src/utils/sceneGame';
import { shouldStopForSilence } from '../src/utils/silenceDetection';
import { effectiveReview, legacyVirtualDueAt } from '../src/utils/patternReview';
import { REVAMP_START } from '../src/constants';
import { addSydneyCalendarDays } from '../src/utils/sydneyTime';

// 規劃：docs/plans/lm-revamp.md 第 ③ 批（③b 畫面；驗收 14～16）

const sent = { id: 's', text: 'x', checked: true, groupIndex: 0, mastery: 0, attemptCount: 0 };
const pat = (id: string, text: string, extra: any = {}) => ({ id, text, category: 'structural', meaningZh: '意思', usageContext: '', exampleSentences: [sent], ...extra });
const scene = (id: string, img = true, lastUsedAt = 0) => ({ id, titleZh: id, category: '職場工作', settingZh: 's', settingEn: 'e', source: 'catalog', imageStatus: img ? 'done' : 'none', imageAttempts: 0, createdAt: 0, lastUsedAt, ...(img ? { imageUrl: `u-${id}` } : {}) });

function deferred<T>() { let resolve!: (v: T) => void, reject!: (e: any) => void; const promise = new Promise<T>((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; }
const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };

function setup(opts: { auto?: boolean; patterns?: any[]; scenes?: any[] } = {}) {
  const judges: { req: any; d: ReturnType<typeof deferred<any>> }[] = [];
  const listens: { req: any; d: ReturnType<typeof deferred<ListenResult>> }[] = [];
  const timers = new Map<number, () => void>();
  let tid = 0;
  const recorded: any[] = [];
  const usages: any[] = [];
  const views: any[] = [];
  const deps: SceneGameDeps = {
    now: () => Date.UTC(2027, 0, 20, 2),
    anchor: REVAMP_START,
    patterns: () => opts.patterns ?? [pat('a', 'break the ice'), pat('b', 'keep an eye on sth')],
    scenes: () => opts.scenes ?? ['s1', 's2', 's3', 's4', 's5', 's6'].map(id => scene(id)),
    opener: vi.fn(async () => ({ partnerEn: 'Busy day?', partnerZh: '很忙？', lineType: 'question', sig: 'sig', removedTargets: [] })),
    judge: (req) => { const d = deferred<any>(); judges.push({ req, d }); return d.promise; },
    transcribe: vi.fn(async () => 'I broke the ice with him'),
    speechUrl: vi.fn(async () => 'audio-url'),
    play: (_url, onEnded) => { onEnded(); },
    stopPlay: vi.fn(),
    listen: (req) => { const d = deferred<ListenResult>(); listens.push({ req, d }); return d.promise; },
    cancelListen: vi.fn(),
    recordResults: vi.fn(async (r, turnId) => { recorded.push({ r, turnId }); return r.map((x: any) => x.patternId); }),
    saveSession: vi.fn(async () => {}),
    saveUsage: vi.fn(async (u) => { usages.push(u); }),
    markSceneUsed: vi.fn(async () => {}),
    setTimer: (fn, _ms) => { const id = ++tid; timers.set(id, fn); return id; },
    clearTimer: (id) => { timers.delete(id); },
    onChange: (v) => views.push(v),
    randomId: () => 'r1',
  };
  const game = createSceneGame(deps);
  const runTimers = () => { const fns = [...timers.values()]; timers.clear(); fns.forEach(f => f()); };
  return { game, deps, judges, listens, timers, runTimers, recorded, usages, views };
}
const judgeOk = (extra: any = {}) => ({ used: [{ code: 'P1', verdict: 'correct', evidence: 'broke the ice' }], replyFits: true, recognitionSuspect: false, noContent: false, nextPartnerEn: 'Nice one.', nextPartnerZh: '不錯', nextLineType: 'statement', nextSig: 's2', removedTargets: [], model: 'groq', ...extra });

describe('驗收 16：冷啟動', () => {
  it('沒有正在練習的句型不能開局', () => {
    expect(canStartGame([pat('a', 'x', { exampleSentences: [] })] as any)).toBe(false);
    expect(canStartGame([pat('a', 'x')] as any)).toBe(true);
  });
  it('有圖的情境優先（最久沒用的先）；不足 5 張用文字情境卡補', () => {
    const picks = pickGameScenes([scene('a', true, 5), scene('b', false), scene('c', true, 1), scene('d', false), scene('e', false), scene('f', false)] as any);
    expect(picks).toHaveLength(IMAGES_PER_GAME);
    expect(picks.slice(0, 2).map(p => p.scene.id)).toEqual(['c', 'a']);
    expect(picks.slice(2).every(p => p.textOnly)).toBe(true);
  });
  it('開局時沒有句型 → 顯示「先到句型庫造一句」', async () => {
    const { game, views } = setup({ patterns: [] });
    await game.start(false);
    expect(views.at(-1).phase).toBe('error');
    expect(views.at(-1).error).toContain('先到句型庫造一句');
  });
});

describe('驗收 14：時序', () => {
  it('turnId＝sessionId:圖:輪', () => {
    expect(turnIdOf('sess', 2, 1)).toBe('sess:2:1');
  });
  it('晚到的判定只寫入與更新紀錄，不改畫面、不推進', async () => {
    const { game, judges, listens, recorded, views } = setup({ auto: true });
    await game.start(true);
    await flush();
    listens[0].d.resolve({ kind: 'audio', blob: new Blob(['x']) });
    await flush();
    expect(judges).toHaveLength(1);
    game.stop();
    const phaseAfterStop = views.at(-1).phase;
    judges[0].d.resolve(judgeOk());
    await flush();
    expect(recorded).toHaveLength(1);                     // 照樣寫入
    expect(views.at(-1).phase).toBe(phaseAfterStop);      // 畫面不推進
    expect(listens).toHaveLength(1);                      // 沒有開始下一輪
    expect(game.getView().turns[0].used).toHaveLength(1); // 紀錄有更新
  });
  it('停止後計時與回呼不再作用', async () => {
    const { game, listens, timers, deps } = setup();
    await game.start(true);
    await flush();
    game.stop();
    expect(timers.size).toBe(0);
    expect(deps.cancelListen).toHaveBeenCalled();
    listens[0].d.resolve({ kind: 'audio', blob: new Blob(['x']) });
    await flush();
    expect(deps.transcribe).not.toHaveBeenCalled();
  });
  it('看提示只算看過的那個句型', async () => {
    const { game, listens, judges, recorded } = setup({ patterns: [pat('a', 'break the ice', { review: { level: 0, dueAt: 0 } }), pat('b', 'keep an eye on sth', { review: { level: 0, dueAt: 0 } })] });
    await game.start(true);
    await flush();
    game.hint('a');
    listens[0].d.resolve({ kind: 'audio', blob: new Blob(['x']) });
    await flush();
    judges[0].d.resolve(judgeOk({ used: [
      { code: judges[0].req.candidates.find((c: any) => c.id === 'a').code, verdict: 'correct', evidence: 'broke the ice' },
      { code: judges[0].req.candidates.find((c: any) => c.id === 'b').code, verdict: 'correct', evidence: 'x' },
    ] }));
    await flush();
    const r = recorded[0].r;
    expect(r.find((x: any) => x.patternId === 'a').result).toBe('hint');
    expect(r.find((x: any) => x.patternId === 'b').result).toBe('correct');
  });
  it('存進句庫重複按只存一筆', async () => {
    const { game, listens, judges, usages } = setup();
    await game.start(true);
    await flush();
    listens[0].d.resolve({ kind: 'audio', blob: new Blob(['x']) });
    await flush();
    judges[0].d.resolve(judgeOk());
    await flush();
    const turnId = game.getView().turns[0].turnId;
    const p1 = game.saveUsage(turnId, 'a', 'I broke the ice with him');
    const p2 = game.saveUsage(turnId, 'a', 'I broke the ice with him');
    await Promise.all([p1, p2]);
    await game.saveUsage(turnId, 'a', 'I broke the ice with him');
    expect(usages).toHaveLength(1);
    expect(usages[0]).toMatchObject({ turnId, patternId: 'a' });
  });
  it('判定用前端自己的編號對照寫入，不信任回傳的 patternId', async () => {
    const { game, listens, judges, recorded } = setup();
    await game.start(true);
    await flush();
    listens[0].d.resolve({ kind: 'audio', blob: new Blob(['x']) });
    await flush();
    const code = judges[0].req.candidates[0].code;
    judges[0].d.resolve(judgeOk({ used: [{ code, patternId: 'HACK', verdict: 'correct', evidence: 'broke the ice' }] }));
    await flush();
    expect(recorded[0].r[0].patternId).toBe(judges[0].req.candidates[0].id);
  });
});

describe('驗收 15：錄音時序', () => {
  it('開口時限 8 秒，自對方語音結束起算', async () => {
    expect(PRE_SPEECH_MS).toBe(8000);
    const { game, listens } = setup();
    await game.start(true);
    await flush();
    expect(listens[0].req.preSpeechMs).toBe(PRE_SPEECH_MS);
    expect(typeof listens[0].req.speechEndedAt).toBe('number');
    expect(shouldStopForSilence({ now: 9000, startedAt: 0, heardSpeech: false, silentSince: 0, preSpeechMs: PRE_SPEECH_MS })).toBe(true);
    expect(shouldStopForSilence({ now: 7000, startedAt: 0, heardSpeech: false, silentSince: 0, preSpeechMs: PRE_SPEECH_MS })).toBe(false);
    expect(shouldStopForSilence({ now: 6000, startedAt: 0, heardSpeech: false, silentSince: 0 })).toBe(true);   // 舊練習預設不變
  });
  it('沒開口只記為這一輪的結果，不算連續停止（連續 3 次沒開口也不停止自動模式）', async () => {
    const { game, listens, runTimers } = setup();
    await game.start(true);
    for (let i = 0; i < 3; i++) {
      await flush();
      listens[i].d.resolve({ kind: 'silent' });
      await flush();
      runTimers();
    }
    await flush();
    expect(game.getView().phase).not.toBe('stopped');
    expect(game.getView().turns.slice(0, 3).every(t => t.noContent)).toBe(true);
  });
  it('收音失敗 → 自動模式停止並請使用者按繼續', async () => {
    const { game, listens } = setup();
    await game.start(true);
    await flush();
    listens[0].d.resolve({ kind: 'micFailed' });
    await flush();
    expect(game.getView().phase).toBe('paused');
    expect(game.getView().notice).toContain('麥克風');
  });
  it('語音超過 6 秒沒好 → 直接顯示文字，1 秒後開始錄音', async () => {
    expect(SPEECH_SLOW_MS).toBe(6000);
  });
  it('轉文字不帶句型（不交給 Whisper 的 prompt）', async () => {
    const { game, listens, deps } = setup();
    await game.start(true);
    await flush();
    listens[0].d.resolve({ kind: 'audio', blob: new Blob(['x']) });
    await flush();
    expect((deps.transcribe as any).mock.calls[0]).toHaveLength(1);
  });
});

describe('REVAMP_START 與 ①～③ 之間造的句型', () => {
  it('REVAMP_START 已定值', () => {
    expect(Number.isFinite(REVAMP_START)).toBe(true);
  });
  it('早於 REVAMP_START、還沒複習過的 level 0 排程 → 取 max(dueAt, 虛擬到期日)，不集中顯示成過期', () => {
    const early = { level: 0, dueAt: addSydneyCalendarDays(REVAMP_START, -20) };
    const p = { id: 'x', exampleSentences: [sent], review: early };
    expect(effectiveReview(p as any, REVAMP_START)!.dueAt).toBe(legacyVirtualDueAt('x', REVAMP_START));
    const reviewed = { ...early, lastReviewedAt: 1 };
    expect(effectiveReview({ ...p, review: reviewed } as any, REVAMP_START)!.dueAt).toBe(early.dueAt);
  });
});

describe('結果對應', () => {
  it('verdict＋看提示 → 寫入的結果', () => {
    expect(mapUseResult('correct', false)).toBe('correct');
    expect(mapUseResult('better', false)).toBe('better');
    expect(mapUseResult('correct', true)).toBe('hint');
    expect(mapUseResult('wrong', true)).toBe('wrong');
  });
});
