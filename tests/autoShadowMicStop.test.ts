import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  createMicSession, waitForMicLive, MicReleasedError, type MicSample, type MicLiveDetail, type MicHandle,
  markMicConfirmed, isMicConfirmed, clearMicConfirmed, micConfirmEpoch, markMicConfirmedIf, micConfirmInfo,
} from '../src/utils/micSession';
import { createAutoSession, shouldContinueOnMicTimeout } from '../src/utils/autoShadowing';

// 規劃：docs/plans/auto-shadow-mic-stop.md（擁有者 2026-12-22 核准）
const read = (f: string) => readFileSync(resolve(__dirname, '..', f), 'utf8');

// ── 假時鐘：sample(t) 依時間回傳取樣；sleep 推進時間 ──
const clock = (sampleAt: (t: number) => MicSample) => {
  let t = 0;
  return { now: () => t, sleep: async (ms: number) => { t += ms; }, sample: () => sampleAt(t) };
};
/** currentTime 每 gapMs 才跳一次 */
const stepped = (gapMs: number, db: number) => (t: number): MicSample =>
  ({ db, state: 'running', audioTime: (Math.floor(t / gapMs) * gapMs) / 1000 });

const run = async (sampleAt: (t: number) => MicSample) => {
  const c = clock(sampleAt);
  let detail: MicLiveDetail | null = null;
  const r = await waitForMicLive({ sample: c.sample, now: c.now, sleep: c.sleep, isCancelled: () => false, onDetail: (d) => { detail = d; } });
  return { r, t: c.now(), detail: detail as MicLiveDetail | null };
};

describe('A：時間沒前進的樣本不歸零（驗收 1、1b、2）', () => {
  for (const gap of [40, 100, 500]) {
    it(`currentTime 每 ${gap}ms 才跳一次、-40 dBFS → live`, async () => {
      const { r } = await run(stepped(gap, -40));
      expect(r).toBe('live');
    });
  }
  it('累積途中凍住 400ms 再恢復 → 不可在恢復當下判定 live，需重新累積', async () => {
    const at = (t: number): MicSample => ({
      db: -40, state: 'running',
      audioTime: t < 40 ? t / 1000 : t < 440 ? 0.04 : (t - 400) / 1000,
    });
    const { r, t } = await run(at);
    expect(r).toBe('live');
    expect(t).toBeGreaterThanOrEqual(500);
  });
  it('currentTime 完全不動、音量很高 → timeout，原因 stalled', async () => {
    const { r, detail } = await run(() => ({ db: -20, state: 'running', audioTime: 1 }));
    expect(r).toBe('timeout');
    expect(detail?.reason).toBe('stalled');
  });
});

describe('B：逾時原因 quiet／zero／stalled（驗收 3、3b、3c）', () => {
  it('時間正常前進、-95 dBFS → quiet，含統計', async () => {
    const { r, detail } = await run(stepped(20, -95));
    expect(r).toBe('timeout');
    expect(detail?.result).toBe('timeout');
    expect(detail?.reason).toBe('quiet');
    expect(detail?.samples).toBeGreaterThan(50);
    expect(detail?.freshSamples).toBeGreaterThan(50);
    expect(detail?.maxDb).toBeCloseTo(-95, 0);
    expect(detail?.minDb).toBeCloseTo(-95, 0);
    expect(detail?.zeroSamples).toBe(0);
    expect(detail?.maxGapMs).toBeGreaterThan(0);
    expect(detail?.lastState).toBe('running');
  });
  it('全是完全零 → zero', async () => {
    const { r, detail } = await run(stepped(20, -240));
    expect(r).toBe('timeout');
    expect(detail?.reason).toBe('zero');
    expect(detail?.zeroSamples).toBeGreaterThan(0);
  });
  it('不是 running → stalled', async () => {
    const { detail } = await run(() => ({ db: -95, state: 'suspended', audioTime: 0 }));
    expect(detail?.reason).toBe('stalled');
  });
  it('前 100ms -95 dBFS、之後凍住到逾時 → stalled', async () => {
    const { detail } = await run((t) => ({ db: -95, state: 'running', audioTime: Math.min(t, 100) / 1000 }));
    expect(detail?.reason).toBe('stalled');
  });
  it('前段 -95 dBFS、最後 500ms 全是完全零 → zero', async () => {
    const { detail } = await run((t) => ({ db: t < 1000 ? -95 : -240, state: 'running', audioTime: t / 1000 }));
    expect(detail?.reason).toBe('zero');
  });
  it('每 500ms 更新（新樣本在 100、600、1100ms），逾時時距上次更新 400ms、-95 dBFS → quiet', async () => {
    const at = (t: number): MicSample => ({
      db: -95, state: 'running', audioTime: t < 100 ? 0 : t < 600 ? 0.1 : t < 1100 ? 0.6 : 1.1,
    });
    const { detail } = await run(at);
    expect(detail?.reason).toBe('quiet');
    expect(shouldContinueOnMicTimeout({ reason: 'quiet', handleConfirmed: true, startedByTap: false })).toBe(true);
  });
  it('只有 1 個新樣本、之後 400ms 沒有新樣本 → stalled', async () => {
    const { detail } = await run((t) => ({ db: -95, state: 'running', audioTime: t >= 1100 ? 1.1 : 0 }));
    expect(detail?.reason).toBe('stalled');
  });
  it('中途凍住拉長間隔後，最後凍住 800ms → stalled（視窗上限 750ms）', async () => {
    const at = (t: number): MicSample => ({
      db: -95, state: 'running',
      audioTime: t <= 100 ? t / 1000 : t < 600 ? 0.1 : t <= 700 ? (t - 500) / 1000 : 0.2,
    });
    const { detail } = await run(at);
    expect(detail?.reason).toBe('stalled');
  });
  it('live 也回報 detail（毫秒數）', async () => {
    const { r, detail } = await run(stepped(20, -40));
    expect(r).toBe('live');
    expect(detail?.result).toBe('live');
    expect(detail?.reason).toBeUndefined();
    expect(detail?.elapsedMs).toBeGreaterThan(0);
  });
});

describe('B：自動跟讀逾時決策（驗收 5）', () => {
  it('quiet＋已確認 → 繼續；quiet＋點擊開始 → 繼續；兩者皆否 → 停止', () => {
    expect(shouldContinueOnMicTimeout({ reason: 'quiet', handleConfirmed: true, startedByTap: false })).toBe(true);
    expect(shouldContinueOnMicTimeout({ reason: 'quiet', handleConfirmed: false, startedByTap: true })).toBe(true);
    expect(shouldContinueOnMicTimeout({ reason: 'quiet', handleConfirmed: false, startedByTap: false })).toBe(false);
  });
  it('zero、stalled、沒有原因 → 停止', () => {
    for (const reason of ['zero', 'stalled', undefined] as const) {
      expect(shouldContinueOnMicTimeout({ reason, handleConfirmed: true, startedByTap: true })).toBe(false);
    }
  });
  it('影子跟讀的收音逾時分支用這個決策，並以場次第 1 個作答判定點擊開始', () => {
    const src = read('src/components/ShadowingPracticeView.tsx');
    expect(src).toMatch(/shouldContinueOnMicTimeout\(/);
    expect(src).toMatch(/isFirstAttempt\(/);
    expect(src).toMatch(/onDetail:/);
    expect(src).toMatch(/waitForMicLive\(/);   // 介面不變（R-1）
  });
});

// ── 假的麥克風（可送 mute／unmute 事件） ──
const evTrack = () => {
  const listeners: Record<string, Array<() => void>> = {};
  const t: any = {
    readyState: 'live', enabled: true, muted: false,
    stop: vi.fn(function (this: any) { this.readyState = 'ended'; }),
    addEventListener: (type: string, fn: () => void) => { (listeners[type] ||= []).push(fn); },
    removeEventListener: (type: string, fn: () => void) => { listeners[type] = (listeners[type] || []).filter(f => f !== fn); },
    fire: (type: string) => { (listeners[type] || []).slice().forEach(f => f()); },
    count: (type: string) => (listeners[type] || []).length,
  };
  return t;
};
const evStream = () => {
  const track = evTrack();
  return { track, stream: { getAudioTracks: () => [track], getTracks: () => [track] } as unknown as MediaStream };
};
const fakeCtx = () => {
  const listeners: Array<() => void> = [];
  const ctx: any = {
    state: 'running', currentTime: 0,
    resume: vi.fn(async () => { ctx.state = 'running'; }),
    close: vi.fn(async () => { ctx.state = 'closed'; }),
    createMediaStreamSource: vi.fn(() => ({ connect: vi.fn(), disconnect: vi.fn() })),
    createAnalyser: vi.fn(() => ({ fftSize: 0, getFloatTimeDomainData: vi.fn(), disconnect: vi.fn() })),
    addEventListener: (_t: string, fn: () => void) => { listeners.push(fn); },
    removeEventListener: (_t: string, fn: () => void) => { const i = listeners.indexOf(fn); if (i >= 0) listeners.splice(i, 1); },
    setState: (s: string) => { ctx.state = s; listeners.slice().forEach(f => f()); },
  };
  return ctx;
};

describe('C：麥克風短暫 muted 時先等 unmute（驗收 6）', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('6a：muted、1 秒內 unmute → 沿用同一個 handle，不呼叫 getUserMedia', async () => {
    vi.useFakeTimers();
    const s = evStream();
    const getUserMedia = vi.fn(async () => s.stream);
    const mic = createMicSession({ getUserMedia, createAudioContext: () => fakeCtx() });
    const a = await mic.acquire();
    s.track.muted = true;
    const p = mic.acquire();
    await vi.advanceTimersByTimeAsync(300);
    s.track.muted = false;
    s.track.fire('unmute');
    const b = await p;
    expect(b).toBe(a);
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    expect(s.track.stop).not.toHaveBeenCalled();
    expect(mic.lastAcquire().source).toBe('reuse-after-unmute');
  });

  it('6b：muted 時同時呼叫兩次、期限內 unmute → 兩次都拿到原本的 handle，舊音軌與 context 沒被關閉', async () => {
    vi.useFakeTimers();
    const s = evStream();
    const ctx = fakeCtx();
    const getUserMedia = vi.fn(async () => s.stream);
    const mic = createMicSession({ getUserMedia, createAudioContext: () => ctx });
    const a = await mic.acquire();
    s.track.muted = true;
    const p1 = mic.acquire();
    const p2 = mic.acquire();
    await vi.advanceTimersByTimeAsync(200);
    s.track.muted = false;
    s.track.fire('unmute');
    const [b, c] = await Promise.all([p1, p2]);
    expect(b).toBe(a);
    expect(c).toBe(a);
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    expect(s.track.stop).not.toHaveBeenCalled();
    expect(ctx.close).not.toHaveBeenCalled();
  });

  it("6b'：muted 時同時呼叫兩次、等待逾時 → 只重開一次，兩次拿到同一個新的 handle", async () => {
    vi.useFakeTimers();
    const first = evStream();
    const second = evStream();
    const getUserMedia = vi.fn().mockResolvedValueOnce(first.stream).mockResolvedValueOnce(second.stream);
    const mic = createMicSession({ getUserMedia, createAudioContext: () => fakeCtx() });
    const a = await mic.acquire();
    first.track.muted = true;
    const p1 = mic.acquire();
    const p2 = mic.acquire();
    await vi.advanceTimersByTimeAsync(1100);
    const [b, c] = await Promise.all([p1, p2]);
    expect(b).not.toBe(a);
    expect(c).toBe(b);
    expect(getUserMedia).toHaveBeenCalledTimes(2);
    expect(first.track.stop).toHaveBeenCalled();
    expect(mic.lastAcquire().source).toBe('new');
  });

  it('6c：等待中 release → 拋 MicReleasedError，不呼叫 getUserMedia', async () => {
    vi.useFakeTimers();
    const s = evStream();
    const getUserMedia = vi.fn(async () => s.stream);
    const mic = createMicSession({ getUserMedia, createAudioContext: () => fakeCtx() });
    await mic.acquire();
    s.track.muted = true;
    const p = mic.acquire();
    const settled = expect(p).rejects.toBeInstanceOf(MicReleasedError);
    mic.release();
    await vi.advanceTimersByTimeAsync(1100);
    await settled;
    expect(getUserMedia).toHaveBeenCalledTimes(1);
  });

  it('6c：掛監聽前剛好 unmute（重新檢查 muted）→ 不白等 1 秒', async () => {
    vi.useFakeTimers();
    const s = evStream();
    const getUserMedia = vi.fn(async () => s.stream);
    const mic = createMicSession({ getUserMedia, createAudioContext: () => fakeCtx() });
    const a = await mic.acquire();
    s.track.muted = true;
    const p = mic.acquire();
    s.track.muted = false;   // 沒送事件
    await vi.advanceTimersByTimeAsync(50);
    let done = false;
    p.then(() => { done = true; });
    await vi.advanceTimersByTimeAsync(100);
    expect(done).toBe(true);
    expect(await p).toBe(a);
  });

  it('6d：ended → 立刻重開（不等 1 秒）', async () => {
    const first = evStream();
    const getUserMedia = vi.fn().mockResolvedValueOnce(first.stream).mockResolvedValueOnce(evStream().stream);
    const mic = createMicSession({ getUserMedia, createAudioContext: () => fakeCtx() });
    await mic.acquire();
    first.track.readyState = 'ended';
    await mic.acquire();
    expect(getUserMedia).toHaveBeenCalledTimes(2);
    expect(mic.lastAcquire().source).toBe('new');
    expect(mic.lastAcquire().reason).toBe('ended');
  });

  it('直接沿用 → lastAcquire 是 reuse', async () => {
    const mic = createMicSession({ getUserMedia: async () => evStream().stream, createAudioContext: () => fakeCtx() });
    await mic.acquire();
    await mic.acquire();
    expect(mic.lastAcquire().source).toBe('reuse');
  });
});

describe('B：已確認收音記在麥克風上（驗收 5b）', () => {
  const handle = (): MicHandle => {
    const s = evStream();
    return { stream: s.stream, ctx: fakeCtx(), analyser: {} as AnalyserNode };
  };
  it('確認後換成新的 handle → 新的是未確認；清除後是未確認', () => {
    const a = handle();
    const b = handle();
    markMicConfirmed(a);
    expect(isMicConfirmed(a)).toBe(true);
    expect(isMicConfirmed(b)).toBe(false);
    clearMicConfirmed(a, '測試');
    expect(isMicConfirmed(a)).toBe(false);
    expect(micConfirmInfo(a).lastClearReason).toBe('測試');
  });
  it('開始錄音 → 錄到人聲 → 清除確認 → onstop（世代已變）不會被重新確認', () => {
    const a = handle();
    const epochAtStart = micConfirmEpoch(a);
    clearMicConfirmed(a, 'mute');
    expect(markMicConfirmedIf(a, epochAtStart)).toBe(false);
    expect(isMicConfirmed(a)).toBe(false);
    const epochNow = micConfirmEpoch(a);
    expect(markMicConfirmedIf(a, epochNow)).toBe(true);
    expect(isMicConfirmed(a)).toBe(true);
  });
  it('音軌 mute、unmute 與 AudioContext 離開 running 都會清除確認', async () => {
    vi.useFakeTimers();
    try {
      const s = evStream();
      const ctx = fakeCtx();
      const mic = createMicSession({ getUserMedia: async () => s.stream, createAudioContext: () => ctx });
      const h = await mic.acquire();
      markMicConfirmed(h);
      s.track.fire('mute');
      expect(isMicConfirmed(h)).toBe(false);
      markMicConfirmed(h);
      s.track.fire('unmute');
      expect(isMicConfirmed(h)).toBe(false);
      markMicConfirmed(h);
      ctx.setState('interrupted');
      expect(isMicConfirmed(h)).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
  it('release 後監聽移除', async () => {
    const s = evStream();
    const mic = createMicSession({ getUserMedia: async () => s.stream, createAudioContext: () => fakeCtx() });
    await mic.acquire();
    expect(s.track.count('mute')).toBeGreaterThan(0);
    mic.release();
    expect(s.track.count('mute')).toBe(0);
    expect(s.track.count('unmute')).toBe(0);
  });
  it('onstop 錄到人聲時以錄音開始時的世代標記確認', () => {
    const src = read('src/components/ShadowingPracticeView.tsx');
    expect(src).toMatch(/micConfirmEpoch\(/);
    expect(src).toMatch(/markMicConfirmedIf\(/);
  });
});

describe('B：點擊開始＝場次第 1 個作答（驗收 5c）', () => {
  const mk = (sentences: Array<{ id: string; mastery?: number }>) => {
    const started: string[] = [];
    const goTo = vi.fn();
    const session = createAutoSession({ getSentences: () => sentences, goTo, start: (id) => started.push(id), onChange: () => {} });
    return { session, goTo, started };
  };
  it('場次第 1 個作答 → 是；之後的作答 → 否', () => {
    const { session } = mk([{ id: 'a' }, { id: 'b' }]);
    expect(session.begin(0).startNow).toBe(true);
    session.sentenceReady('a');
    const k1 = session.currentAttempt()!;
    expect(session.isFirstAttempt(k1)).toBe(true);
    session.attemptSubmitted(k1);
    session.attemptScored(k1, { total: 90, passed: true, gained: 0 });
    session.playbackDone(k1);
    session.skipNow();
    session.sentenceReady('b');
    const k2 = session.currentAttempt();
    expect(k2).toBeTruthy();
    expect(k2).not.toBe(k1);
    expect(session.isFirstAttempt(k2!)).toBe(false);
  });
  it('從已精熟句開始（先 goTo 再 sentenceReady）的第 1 個作答 → 是', () => {
    const { session, goTo } = mk([{ id: 'a', mastery: 300 }, { id: 'b' }]);
    expect(session.begin(0).startNow).toBe(false);
    expect(goTo).toHaveBeenCalledWith(1);
    session.sentenceReady('b');
    const k = session.currentAttempt()!;
    expect(k).toBeTruthy();
    expect(session.isFirstAttempt(k)).toBe(true);
  });
  it('新場次（點一下繼續）的第 1 個作答 → 是；舊場次的編號 → 否', () => {
    const { session } = mk([{ id: 'a' }]);
    session.begin(0);
    session.sentenceReady('a');
    const old = session.currentAttempt()!;
    session.stop('mic');
    session.begin(0);
    session.sentenceReady('a');
    const fresh = session.currentAttempt()!;
    expect(session.isFirstAttempt(fresh)).toBe(true);
    expect(session.isFirstAttempt(old)).toBe(false);
  });
});

describe('D：診斷紀錄（驗收 8）', () => {
  it('影子跟讀寫入收音統計、決策、麥克風來源、確認清除原因、M1／M2 細節', () => {
    const src = read('src/components/ShadowingPracticeView.tsx');
    expect(src).toMatch(/formatMicLiveDetail\(/);
    expect(src).toMatch(/mic\.lastAcquire\(\)/);
    expect(src).toMatch(/micConfirmInfo\(/);
    expect(src).toContain('麥克風來源');
    expect(src).toContain('麥克風音軌中斷（來源：');
    expect(src).toContain('恢復後');
  });
});

describe('審查第 1 輪（子代理 🟡）', () => {
  it('暫停期間不算進新樣本間隔：0～200ms 正常、200～900ms suspended、恢復後一個新樣本就凍住 → stalled', async () => {
    const at = (t: number): MicSample => {
      if (t < 200) return { db: -95, state: 'running', audioTime: t / 1000 };
      if (t < 900) return { db: -95, state: 'suspended', audioTime: 0.2 };
      return { db: -95, state: 'running', audioTime: t < 940 ? 0.2 : 0.24 };
    };
    const { detail } = await run(at);
    expect(detail?.reason).toBe('stalled');
  });
  it('新樣本一批一批來、最近 500ms 剛好沒有新樣本、全是完全零 → zero（不是 quiet）', async () => {
    const at = (t: number): MicSample => ({ db: -240, state: 'running', audioTime: t < 550 ? 0 : t < 950 ? 0.55 : 0.95 });
    const { detail } = await run(at);
    expect(detail?.reason).toBe('zero');
  });
  it('診斷紀錄單筆有字數上限', () => {
    const src = read('src/components/ShadowingPracticeView.tsx');
    expect(src).toMatch(/TRACE_MSG_MAX/);
  });
});
