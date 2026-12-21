// 共用麥克風與「麥克風真的開始收音」的判斷
// 規劃：docs/plans/mic-warmup.md
// 背景：iPhone 開麥克風後有一段暖機時間，MediaRecorder 的 start 事件不代表已收到聲音，
// 暖機期間錄到的是數位零，使用者開頭的字會被吃掉

import { useEffect, useRef } from 'react';

/**
 * true：同一個練習頁只開一次麥克風，換句、重錄沿用，離開頁面才關（擁有者 2026-11-06 決定）
 * iPhone 實測若麥克風開著時播放變小聲／改從聽筒出聲，改成 false：每次錄完就關、下次重開（擁有者已同意的備案）
 */
export const KEEP_MIC_OPEN = true;

export interface MicHandle {
    stream: MediaStream;
    ctx: AudioContext;
    analyser: AnalyserNode;
}

export class MicReleasedError extends Error {
    constructor() {
        super('麥克風已釋放');
        this.name = 'MicReleasedError';
    }
}

export interface MicSessionDeps {
    getUserMedia: () => Promise<MediaStream>;
    createAudioContext: () => AudioContext;
}

const usable = (h: MicHandle | null): h is MicHandle =>
    !!h && h.ctx.state !== 'closed'
    && h.stream.getAudioTracks().some(t => t.readyState === 'live' && t.enabled && !t.muted);

/** 音軌還在、只是暫時 muted（iPhone 偶爾會短暫標成 muted）：先等 unmute，不立刻重開（docs/plans/auto-shadow-mic-stop.md C） */
const onlyMuted = (h: MicHandle | null): h is MicHandle =>
    !!h && h.ctx.state !== 'closed'
    && h.stream.getAudioTracks().some(t => t.readyState === 'live' && t.enabled && t.muted);

/** 等 muted 恢復的最長時間 */
export const UNMUTE_WAIT_MS = 1000;

// ── 「這支麥克風本場次已確認收音」（docs/plans/auto-shadow-mic-stop.md B）──
// 記在 MicHandle 上：重開麥克風＝新的 handle，自然未確認；清除時世代 +1，錄音開始前的人聲不能拿來重新確認
interface ConfirmState { confirmed: boolean; epoch: number; lastClearReason: string | null }
const confirmStates = new WeakMap<MicHandle, ConfirmState>();
const confirmState = (h: MicHandle): ConfirmState => {
    let st = confirmStates.get(h);
    if (!st) { st = { confirmed: false, epoch: 0, lastClearReason: null }; confirmStates.set(h, st); }
    return st;
};
export const markMicConfirmed = (h: MicHandle) => { confirmState(h).confirmed = true; };
export const isMicConfirmed = (h: MicHandle) => confirmStates.get(h)?.confirmed === true;
export const micConfirmEpoch = (h: MicHandle) => confirmState(h).epoch;
/** 只有世代沒變（中間沒被清除）才標記確認；回傳是否標記 */
export const markMicConfirmedIf = (h: MicHandle, epoch: number) => {
    const st = confirmState(h);
    if (st.epoch !== epoch) return false;
    st.confirmed = true;
    return true;
};
export const clearMicConfirmed = (h: MicHandle, reason: string) => {
    const st = confirmState(h);
    st.confirmed = false;
    st.epoch += 1;
    st.lastClearReason = reason;
};
export const micConfirmInfo = (h: MicHandle) => {
    const st = confirmState(h);
    return { confirmed: st.confirmed, epoch: st.epoch, lastClearReason: st.lastClearReason };
};

export interface MicAcquireInfo {
    /** reuse：直接沿用；reuse-after-unmute：等 muted 恢復後沿用；new：新開麥克風 */
    source: 'reuse' | 'reuse-after-unmute' | 'new';
    /** new 的原因：first（第一次）、muted-timeout、ended、closed */
    reason?: 'first' | 'muted-timeout' | 'ended' | 'closed';
}

const stopStream = (stream: MediaStream) => {
    stream.getTracks().forEach(t => { try { t.stop(); } catch { /* 忽略 */ } });
};

export function createMicSession(deps: MicSessionDeps) {
    let current: MicHandle | null = null;
    let pending: Promise<MicHandle> | null = null;
    let generation = 0;   // release() 時遞增，讓進行中的取得請求作廢
    let lastInfo: MicAcquireInfo = { source: 'new', reason: 'first' };
    const detachers = new WeakMap<MicHandle, () => void>();

    const dispose = (h: MicHandle) => {
        detachers.get(h)?.();
        detachers.delete(h);
        stopStream(h.stream);
        try { h.analyser.disconnect(); } catch { /* 忽略 */ }
        h.ctx.close().catch(() => { /* 忽略 */ });
    };

    /** 音軌 mute／unmute、AudioContext 離開 running → 清除「已確認」（可能重新暖機） */
    const watch = (h: MicHandle) => {
        const offs: Array<() => void> = [];
        for (const t of h.stream.getAudioTracks()) {
            if (typeof (t as any).addEventListener !== 'function') continue;
            const onMute = () => clearMicConfirmed(h, '音軌 mute');
            const onUnmute = () => clearMicConfirmed(h, '音軌 unmute');
            t.addEventListener('mute', onMute);
            t.addEventListener('unmute', onUnmute);
            offs.push(() => { t.removeEventListener('mute', onMute); t.removeEventListener('unmute', onUnmute); });
        }
        const ctx = h.ctx as any;
        if (typeof ctx.addEventListener === 'function') {
            const onState = () => { if (h.ctx.state !== 'running') clearMicConfirmed(h, `AudioContext ${h.ctx.state}`); };
            ctx.addEventListener('statechange', onState);
            offs.push(() => ctx.removeEventListener('statechange', onState));
        }
        detachers.set(h, () => offs.forEach(off => { try { off(); } catch { /* 忽略 */ } }));
    };

    /** 等 muted 的音軌恢復，最多 UNMUTE_WAIT_MS；先掛監聽再檢查，避免中間剛好 unmute 而白等 */
    const waitUnmute = (h: MicHandle) => new Promise<boolean>((resolveWait) => {
        const tracks = h.stream.getAudioTracks();
        let done = false;
        const offs: Array<() => void> = [];
        const finish = (ok: boolean) => {
            if (done) return;
            done = true;
            offs.forEach(off => off());
            resolveWait(ok);
        };
        const check = () => { if (usable(h)) finish(true); else if (!onlyMuted(h)) finish(false); };
        for (const t of tracks) {
            if (typeof (t as any).addEventListener !== 'function') continue;
            t.addEventListener('unmute', check);
            t.addEventListener('ended', check);
            offs.push(() => { t.removeEventListener('unmute', check); t.removeEventListener('ended', check); });
        }
        // 部分 WebKit 情況不送 unmute 事件：同時輪詢
        const poll = setInterval(check, 50);
        offs.push(() => clearInterval(poll));
        const timer = setTimeout(() => finish(false), UNMUTE_WAIT_MS);
        offs.push(() => clearTimeout(timer));
        check();
    });

    const openNew = async (mine: number): Promise<MicHandle> => {
        const stream = await deps.getUserMedia();
        if (mine !== generation) {
            stopStream(stream);
            throw new MicReleasedError();
        }
        let ctx: AudioContext | null = null;
        try {
            ctx = deps.createAudioContext();
            const source = ctx.createMediaStreamSource(stream);
            const analyser = ctx.createAnalyser();
            analyser.fftSize = 256;
            source.connect(analyser);   // 只接 Analyser，不接喇叭
            const h: MicHandle = { stream, ctx, analyser };
            watch(h);
            current = h;
            return h;
        } catch (err) {
            // 音訊分析初始化失敗：已取得的麥克風與 AudioContext 要釋放，否則離開頁面後麥克風仍開著（Codex）
            stopStream(stream);
            ctx?.close().catch(() => { /* 忽略 */ });
            throw err;
        }
    };

    const acquire = (): Promise<MicHandle> => {
        if (usable(current)) {
            lastInfo = { source: 'reuse' };
            return Promise.resolve(current);
        }
        if (pending) return pending;
        const mine = generation;
        const prev = current;
        pending = (async () => {
            try {
                if (onlyMuted(prev)) {
                    // 等待放在 pending 裡：等待中再呼叫 acquire 拿到同一個結果，不會重複開麥克風（盤點 P-2）
                    const ok = await waitUnmute(prev);
                    if (mine !== generation) throw new MicReleasedError();
                    if (ok && current === prev && usable(prev)) {
                        clearMicConfirmed(prev, '等 unmute 後沿用');
                        lastInfo = { source: 'reuse-after-unmute' };
                        return prev;
                    }
                }
                let reason: MicAcquireInfo['reason'] = 'first';
                const old = current as MicHandle | null;
                if (old) {
                    reason = old.ctx.state === 'closed' ? 'closed'
                        : old.stream.getAudioTracks().some(t => t.readyState === 'live') ? 'muted-timeout' : 'ended';
                    dispose(old);   // 軌道已結束（切到背景、被系統中斷）或一直 muted → 重新取得
                    current = null;
                }
                const h = await openNew(mine);
                lastInfo = { source: 'new', reason };
                return h;
            } finally {
                if (mine === generation) pending = null;
            }
        })();
        return pending;
    };

    const release = () => {
        generation++;
        pending = null;
        if (current) {
            dispose(current);
            current = null;
        }
    };

    /** 點擊當下（任何 await 之前）呼叫：iPhone 只在使用者手勢內允許喚醒 AudioContext */
    const resume = () => {
        if (current && current.ctx.state !== 'running' && current.ctx.state !== 'closed') {
            current.ctx.resume().catch(() => { /* 忽略 */ });
        }
    };

    return { acquire, release, resume, peek: () => current, lastAcquire: (): MicAcquireInfo => lastInfo };
}

export type MicSession = ReturnType<typeof createMicSession>;

export interface MicSample {
    /** RMS 音量（dBFS） */
    db: number;
    /** AudioContext 狀態：不是 running 時 Analyser 會一直回傳同一份舊資料 */
    state: string;
    /** AudioContext 的時間（秒）：沒有前進＝沒有新的音訊資料 */
    audioTime: number;
}

/** 讀取目前麥克風的音量（用 float 資料；byte 資料的解析度分不出 -80 dB） */
export function sampleMic(h: MicHandle, buf?: Float32Array): MicSample {
    const data = buf && buf.length === h.analyser.fftSize ? buf : new Float32Array(h.analyser.fftSize);
    h.analyser.getFloatTimeDomainData(data);
    let sum = 0;
    for (let i = 0; i < data.length; i++) sum += data[i] * data[i];
    const rms = Math.sqrt(sum / Math.max(1, data.length));
    return { db: 20 * Math.log10(rms + 1e-12), state: h.ctx.state, audioTime: h.ctx.currentTime };
}

export type MicLiveReason = 'quiet' | 'zero' | 'stalled';

/** 收音確認的結果與統計（診斷用，不含音訊內容；docs/plans/auto-shadow-mic-stop.md D） */
export interface MicLiveDetail {
    result: 'live' | 'timeout' | 'cancelled';
    /** 逾時原因（只有 timeout 才有） */
    reason?: MicLiveReason;
    elapsedMs: number;
    samples: number;
    freshSamples: number;
    /** 新樣本的最大／最小音量（dBFS）；沒有新樣本時為 null */
    maxDb: number | null;
    minDb: number | null;
    /** 完全零（≤ ZERO_DB）的新樣本數 */
    zeroSamples: number;
    /** 相鄰兩個新樣本之間的最大間隔（實際時間，毫秒） */
    maxGapMs: number;
    lastState: string;
}

/** 完全零：sampleMic 對全零資料回傳約 -240 dBFS */
export const ZERO_DB = -200;
/** 分類用：判斷「最近沒有新樣本」的視窗下限與上限、zero 看最近多久 */
const STALL_MIN_MS = 300;
const STALL_MAX_MS = 750;
const ZERO_WINDOW_MS = 500;

/**
 * 等麥克風真的開始收音：AudioContext 在 running、有新的資料、音量高於門檻，以音訊時間累積滿 stableMs 才算。
 * 舊樣本（currentTime 沒前進）略過、不歸零；新樣本低於門檻或不是 running 才歸零；
 * 累積中若實際時間比音訊時間多走超過 stallMs（中途凍住過），以這個新樣本重新起算。
 * 逾時回傳 'timeout'（手動模式照常開始，擁有者決定）；onDetail 回報原因與統計。
 */
export async function waitForMicLive(opts: {
    sample: () => MicSample;
    floorDb?: number;
    stableMs?: number;
    timeoutMs?: number;
    pollMs?: number;
    stallMs?: number;
    now?: () => number;
    sleep?: (ms: number) => Promise<void>;
    isCancelled: () => boolean;
    onDetail?: (d: MicLiveDetail) => void;
}): Promise<'live' | 'timeout' | 'cancelled'> {
    const {
        sample, floorDb = -80, stableMs = 60, timeoutMs = 1500, pollMs = 20, stallMs = 300, isCancelled, onDetail,
        now = () => performance.now(),
        sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms)),
    } = opts;
    const startedAt = now();
    let lastAudioTime: number | null = null;
    let since: { audio: number; wall: number } | null = null;   // 累積起點
    let samples = 0;
    let freshSamples = 0;
    let maxDb: number | null = null;
    let minDb: number | null = null;
    let zeroSamples = 0;
    let lastFreshWall: number | null = null;
    let maxGapMs = 0;
    let lastState = 'unknown';
    const recent: Array<{ wall: number; db: number }> = [];   // 最近 ZERO_WINDOW_MS 的新樣本

    const report = (result: MicLiveDetail['result'], reason?: MicLiveReason) => {
        onDetail?.({
            result, reason, elapsedMs: Math.round(now() - startedAt),
            samples, freshSamples, maxDb, minDb, zeroSamples, maxGapMs: Math.round(maxGapMs), lastState,
        });
        return result;
    };

    const classify = (): MicLiveReason => {
        const t = now();
        if (lastState !== 'running' || lastFreshWall === null) return 'stalled';
        const gapCount = freshSamples - 1;
        const windowMs = gapCount >= 1
            ? Math.min(STALL_MAX_MS, Math.max(STALL_MIN_MS, maxGapMs * 1.5))
            : STALL_MIN_MS;
        if (t - lastFreshWall > windowMs) return 'stalled';
        let inWindow = recent.filter(r => t - r.wall <= ZERO_WINDOW_MS);
        // 最近 500ms 剛好沒有新樣本（樣本一批一批來）：改看最後 3 筆新樣本（審查 🟡）
        if (inWindow.length === 0) inWindow = recent.slice(-3);
        if (inWindow.length > 0 && inWindow.every(r => r.db <= ZERO_DB)) return 'zero';
        return 'quiet';
    };

    for (;;) {
        if (isCancelled()) return report('cancelled');
        const s = sample();
        const wall = now();
        samples += 1;
        lastState = s.state;
        if (s.state !== 'running') {
            since = null;
            lastAudioTime = null;
            lastFreshWall = null;   // 暫停期間不算進相鄰新樣本的間隔（審查 🟡）
        } else if (lastAudioTime === null) {
            lastAudioTime = s.audioTime;   // 第一筆只當基準
        } else if (s.audioTime > lastAudioTime) {
            // 新樣本
            lastAudioTime = s.audioTime;
            freshSamples += 1;
            if (lastFreshWall !== null) maxGapMs = Math.max(maxGapMs, wall - lastFreshWall);
            lastFreshWall = wall;
            maxDb = maxDb === null ? s.db : Math.max(maxDb, s.db);
            minDb = minDb === null ? s.db : Math.min(minDb, s.db);
            if (s.db <= ZERO_DB) zeroSamples += 1;
            recent.push({ wall, db: s.db });
            while (recent.length > 3 && wall - recent[0].wall > ZERO_WINDOW_MS) recent.shift();
            if (s.db > floorDb) {
                if (since === null) {
                    since = { audio: s.audioTime, wall };
                } else {
                    const audioMs = (s.audioTime - since.audio) * 1000;
                    const wallMs = wall - since.wall;
                    if (wallMs - audioMs > stallMs) {
                        since = { audio: s.audioTime, wall };   // 中途凍住過：重新起算
                    } else if (audioMs >= stableMs) {
                        return report('live');
                    }
                }
            } else {
                since = null;
            }
        }
        // 舊樣本：略過，不歸零
        if (now() - startedAt >= timeoutMs) return report('timeout', classify());
        await sleep(pollMs);
    }
}

/** 診斷文字（寫進 trace） */
export function formatMicLiveDetail(d: MicLiveDetail): string {
    const db = (v: number | null) => (v === null ? '-' : v <= ZERO_DB ? '零' : `${Math.round(v)}`);
    return `${d.result}${d.reason ? `（${d.reason}）` : ''} ${d.elapsedMs}ms；樣本 ${d.freshSamples}/${d.samples} 新、`
        + `音量 ${db(d.minDb)}～${db(d.maxDb)} dB、完全零 ${d.zeroSamples}、最大間隔 ${d.maxGapMs}ms、狀態 ${d.lastState}`;
}

/** 練習畫面用：掛載時就預先打開麥克風暖機（擁有者決定），卸載時釋放 */
export function useMicSession(label: string): MicSession {
    const ref = useRef<MicSession | null>(null);
    if (!ref.current) {
        ref.current = createMicSession({
            getUserMedia: () => navigator.mediaDevices.getUserMedia({ audio: true, video: false }),
            createAudioContext: () => {
                const Ctx = window.AudioContext || (window as any).webkitAudioContext;
                return new Ctx();
            },
        });
    }
    useEffect(() => {
        const mic = ref.current as MicSession;
        mic.acquire().catch(err => {
            if (!(err instanceof MicReleasedError)) console.warn(`[${label}] 預先開啟麥克風失敗，按開始時再試:`, err);
        });
        return () => mic.release();
    }, [label]);
    return ref.current;
}

/** 取樣函式（重用同一個緩衝區） */
export function micSampler(h: MicHandle): () => MicSample {
    const buf = new Float32Array(h.analyser.fftSize);
    return () => sampleMic(h, buf);
}

/** 診斷：記錄「按下 → 收音確認」的毫秒數與結果（不記音訊內容） */
export function logMicLive(label: string, result: 'live' | 'timeout' | 'cancelled', startedAt: number) {
    if (result !== 'cancelled') console.log(`[${label}] 麥克風收音確認：${result} ${Math.round(performance.now() - startedAt)}ms`);
}
