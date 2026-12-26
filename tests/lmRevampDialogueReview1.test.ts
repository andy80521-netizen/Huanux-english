import { describe, it, expect, vi } from 'vitest';
import { createSceneGame, SPEECH_SLOW_MS, TEXT_ONLY_LEAD_MS, type SceneGameDeps, type ListenResult } from '../src/utils/sceneGame';
import { REVAMP_START } from '../src/constants';

// 第 ③b 批審查第 1 輪補充（三方審查實測的情境）
const sent = { id: 's', text: 'x', checked: true, groupIndex: 0, mastery: 0, attemptCount: 0 };
const pat = (id: string, text: string, extra: any = {}) => ({ id, text, category: 'structural', meaningZh: '意思', usageContext: '', exampleSentences: [sent], ...extra });
const scene = (id: string, img = true, lastUsedAt = 0) => ({ id, titleZh: id, category: '職場工作', settingZh: 's', settingEn: 'e', source: 'catalog', imageStatus: img ? 'done' : 'none', imageAttempts: 0, createdAt: 0, lastUsedAt, ...(img ? { imageUrl: `u-${id}` } : {}) });

function deferred<T>() { let resolve!: (v: T) => void, reject!: (e: any) => void; const promise = new Promise<T>((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; }
const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };

function setup(opts: { auto?: boolean; patterns?: any[]; scenes?: any[]; over?: Partial<SceneGameDeps> } = {}) {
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
    play: vi.fn((_url: string, onEnded: () => void) => { onEnded(); }),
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
  Object.assign(deps, opts.over || {});
  const game = createSceneGame(deps);
  const runTimers = () => { const fns = [...timers.values()]; timers.clear(); fns.forEach(f => f()); };
  return { game, deps, judges, listens, timers, runTimers, recorded, usages, views };
}
const judgeOk = (extra: any = {}) => ({ used: [{ code: 'P1', verdict: 'correct', evidence: 'broke the ice' }], replyFits: true, recognitionSuspect: false, noContent: false, nextPartnerEn: 'Nice one.', nextPartnerZh: '不錯', nextLineType: 'statement', nextSig: 's2', removedTargets: [], model: 'groq', ...extra });


const audioDone = async (s: ReturnType<typeof setup>) => { await s.game.start(true); await flush(); };

describe('開口時限與語音計時', () => {
  it('手動模式按「開始說」時，開口時限從按下時起算', async () => {
    let t = 1000;
    const s = setup({ over: { now: () => t } });
    await s.game.start(false);
    await flush();
    expect(s.game.getView().phase).toBe('ready');
    t = 20_000;                         // 想了 19 秒才按
    s.game.record();
    expect(s.listens[0].req.speechEndedAt).toBe(20_000);
    expect(s.listens[0].req.startedByTap).toBe(true);
  });
  it('語音準備好後就不再限時：播放超過 6 秒不會被切斷', async () => {
    let ended: (() => void) | null = null;
    const s = setup({ over: { play: vi.fn((_u: string, cb: () => void) => { ended = cb; }) } });
    await s.game.start(true);
    await flush();
    s.runTimers();                      // 6 秒過去（正在播）
    expect(s.deps.stopPlay).not.toHaveBeenCalled();
    expect(s.listens).toHaveLength(0);
    ended!();
    expect(s.listens).toHaveLength(1);
  });
  it('語音 6 秒還沒好 → 顯示文字、1 秒後開始錄音；之後播放失敗的回呼不會把錄音計時清掉', async () => {
    const pending = new Promise<string | null>(() => {});
    const delays: number[] = [];
    const s = setup({ over: { speechUrl: () => pending } });
    const origSet = s.deps.setTimer;
    s.deps.setTimer = (fn, ms) => { delays.push(ms); return origSet(fn, ms); };
    await s.game.start(true);
    await flush();
    s.runTimers();                      // 6 秒到
    expect(s.game.getView().showPartnerText).toBe(true);
    expect(delays).toContain(SPEECH_SLOW_MS);
    expect(delays).toContain(TEXT_ONLY_LEAD_MS);
    s.runTimers();                      // 1 秒後
    expect(s.listens).toHaveLength(1);
  });
});

describe('停止、繼續與晚到結果', () => {
  it('對方說產生失敗後按「繼續」：重新產生這張圖的開場句，不播舊句子', async () => {
    const opener = vi.fn()
      .mockResolvedValueOnce({ partnerEn: 'Old line', partnerZh: '', lineType: 'statement', sig: 'a', removedTargets: [] })
      .mockRejectedValueOnce(new Error('AI 忙碌'))
      .mockResolvedValue({ partnerEn: 'New line', partnerZh: '', lineType: 'statement', sig: 'b', removedTargets: [] });
    const s = setup({ over: { opener } });
    await s.game.start(true);
    await flush();
    s.listens[0].d.resolve({ kind: 'silent' });   // 第 1 張圖沒開口 → 換第 2 張（opener 失敗）
    await flush();
    s.runTimers();
    await flush();
    expect(s.game.getView().phase).toBe('paused');
    s.game.resume();
    await flush();
    expect(s.game.getView().partnerEn).toBe('New line');
  });
  it('停止後轉文字才完成：不再送判定', async () => {
    let release!: (t: string) => void;
    const s = setup({ over: { transcribe: vi.fn(() => new Promise<string>(r => { release = r; })) } });
    await audioDone(s);
    s.listens[0].d.resolve({ kind: 'audio', blob: new Blob(['x']) });
    await flush();
    s.game.stop();
    release('I broke the ice');
    await flush();
    expect(s.judges).toHaveLength(0);
  });
  it('晚到的判定寫回原本那一局，不碰新的一局；結束後不會把 finished 改回 false', async () => {
    const saved: any[] = [];
    const s = setup({ over: { saveSession: vi.fn(async (sid: string, d: any) => { saved.push({ sid, ...structuredClone(d) }); }), randomId: (() => { let n = 0; return () => `r${++n}`; })() } });
    await audioDone(s);
    s.listens[0].d.resolve({ kind: 'audio', blob: new Blob(['x']) });
    await flush();
    const firstSid = s.game.getView().turns[0].turnId.split(':')[0];
    s.game.stop();
    await s.game.start(true);           // 新的一局
    await flush();
    s.judges[0].d.resolve(judgeOk());
    await flush();
    expect(s.game.getView().turns).toHaveLength(0);                 // 新局畫面不動
    const last = saved.filter(x => x.sid === firstSid).at(-1);
    expect(last.finished).toBe(true);
    expect(last.turns[0].used).toHaveLength(1);
    expect(last.turns[0].pending).toBe(false);
  });
  it('暫停（切到背景）後可以繼續', async () => {
    const s = setup();
    await audioDone(s);
    s.game.pause();
    expect(s.game.getView().phase).toBe('paused');
    expect(s.deps.cancelListen).toHaveBeenCalled();
    s.game.resume();
    await flush();
    expect(s.listens).toHaveLength(2);
  });
});

describe('寫入、存句庫、再聽一次、結算', () => {
  it('判定寫入失敗 → 標示並可用相同 turnId 重試', async () => {
    const rr = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(['a']);
    const s = setup({ over: { recordResults: rr } });
    await audioDone(s);
    s.listens[0].d.resolve({ kind: 'audio', blob: new Blob(['x']) });
    await flush();
    s.judges[0].d.resolve(judgeOk());
    await flush();
    const t = s.game.getView().turns[0];
    expect(t.saveFailed).toBe(true);
    await s.game.retrySave(t.turnId);
    expect(rr).toHaveBeenCalledTimes(2);
    expect(rr.mock.calls[1][1]).toBe(t.turnId);
    expect(s.game.getView().turns[0].saveFailed).toBe(false);
  });
  it('一句用到兩個句型：只能存到一個', async () => {
    const s = setup();
    await audioDone(s);
    s.listens[0].d.resolve({ kind: 'audio', blob: new Blob(['x']) });
    await flush();
    const tid = s.game.getView().turns[0].turnId;
    await s.game.saveUsage(tid, 'a', 'x');
    await s.game.saveUsage(tid, 'b', 'x');
    expect(s.usages).toHaveLength(1);
  });
  it('再聽一次：錄音中不播；準備好時才播', async () => {
    const s = setup();
    await audioDone(s);
    const before = (s.deps.play as any).mock.calls.length;
    s.game.replay();                    // listening
    await flush();
    expect((s.deps.play as any).mock.calls.length).toBe(before);
  });
  it('到期但沒用到：用錯的句型不列進來', async () => {
    const s = setup({ patterns: [{ ...pat('a', 'break the ice'), review: { level: 0, dueAt: 0 } }] });
    await audioDone(s);
    s.listens[0].d.resolve({ kind: 'audio', blob: new Blob(['x']) });
    await flush();
    s.judges[0].d.resolve(judgeOk({ used: [{ code: 'P1', verdict: 'wrong', wrongType: 'structure', evidence: 'broke the ice' }] }));
    await flush();
    s.game.stop();
    expect(s.game.getView().dueNotUsed).toEqual([]);
  });
});

describe('審查第 2 輪補充（Codex）', () => {
  it('回饋階段暫停 → 繼續時走原本的下一步，不重答同一輪', async () => {
    const s = setup();
    await audioDone(s);
    s.listens[0].d.resolve({ kind: 'audio', blob: new Blob(['x']) });
    await flush();
    s.judges[0].d.resolve(judgeOk());
    await flush();
    expect(s.game.getView().phase).toBe('feedback');
    s.game.pause();
    s.game.resume();
    await flush();
    expect(s.game.getView().turnIndex).toBe(1);
    expect(s.listens[1].req.turnId).not.toBe(s.listens[0].req.turnId);
  });
  it('判定中暫停 → 判定照常完成並停在暫停，繼續時走下一步', async () => {
    const s = setup();
    await audioDone(s);
    s.listens[0].d.resolve({ kind: 'audio', blob: new Blob(['x']) });
    await flush();
    s.game.pause();
    s.judges[0].d.resolve(judgeOk());
    await flush();
    expect(s.game.getView().phase).toBe('paused');
    expect(s.game.getView().turns[0].used).toHaveLength(1);
    s.game.resume();
    await flush();
    expect(s.game.getView().turnIndex).toBe(1);
  });
  it('上一局的開場句晚到失敗：不影響新的一局', async () => {
    let rejectOld!: (e: any) => void;
    const opener = vi.fn()
      .mockImplementationOnce(() => new Promise((_, rej) => { rejectOld = rej; }))
      .mockResolvedValue({ partnerEn: 'Fresh', partnerZh: '', lineType: 'statement', sig: 'b', removedTargets: [] });
    const s = setup({ over: { opener } });
    void s.game.start(true);
    await flush();
    s.game.stop();
    await s.game.start(true);
    await flush();
    rejectOld(new Error('late'));
    await flush();
    expect(s.game.getView().partnerEn).toBe('Fresh');
    expect(s.game.getView().phase).not.toBe('paused');
  });
  it('載入下一張圖時暫停 → 繼續時載入這張圖，不播上一張的句子', async () => {
    let second!: (v: any) => void;
    const opener = vi.fn()
      .mockResolvedValueOnce({ partnerEn: 'First image line', partnerZh: '', lineType: 'statement', sig: 'a', removedTargets: [] })
      .mockImplementationOnce(() => new Promise(r => { second = r; }))
      .mockResolvedValue({ partnerEn: 'Second image line', partnerZh: '', lineType: 'statement', sig: 'c', removedTargets: [] });
    const s = setup({ over: { opener } });
    await audioDone(s);
    s.listens[0].d.resolve({ kind: 'silent' });
    await flush();
    s.runTimers();                      // 進第 2 張（載入中）
    await flush();
    expect(s.game.getView().phase).toBe('loading');
    s.game.pause();
    second({ partnerEn: 'Second image line', partnerZh: '', lineType: 'statement', sig: 'c', removedTargets: [] });
    s.game.resume();
    await flush();
    expect(s.game.getView().imageIndex).toBe(1);
    expect(s.game.getView().partnerEn).toBe('Second image line');
  });
});
