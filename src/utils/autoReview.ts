// 語言模型今日複習「自動練習」的流程控制：純邏輯，元件只負責把事件送進來、執行畫面
// 規劃：docs/plans/review-auto-and-proverb.md A 段（③；擁有者 2026-11-28 核准）
// 重點：句子一律用 patternId::sentenceId（跨句型 id 會撞）；每次作答都有自己的編號（token），
// 每個編號最多前進一次；停止後晚到的評分結果仍計入摘要與維持複習結算，但不再前進。
// 不可直接用 autoShadowing 的 createAutoSession：它會略過已精熟句子，維持複習的句子全是 1000。

export const AUTO_REVIEW_COUNTDOWN_SEC = 5;
/** 連續幾句沒有聲音就停止 */
export const AUTO_REVIEW_SILENT_STOP = 2;
/** 題目還沒產生時最多等多久（毫秒），超過算「題目產生失敗」 */
export const AUTO_REVIEW_CUE_TIMEOUT_MS = 30000;
/** 自動模式最長錄音（毫秒）：環境一直有聲音時也會送出（docs/plans/auto-review-fixes.md #5） */
export const AUTO_REVIEW_MAX_RECORD_MS = 20000;
/** 自動模式轉文字逾時（毫秒）：算評分失敗，照規則重試 1 次（#11） */
export const AUTO_REVIEW_SCORE_TIMEOUT_MS = 60000;

export type AutoReviewOrder = 'sequential' | 'random';

export interface AutoReviewItem {
    /** patternId::sentenceId */
    key: string;
    patternId: string;
    sentenceId: string;
    /** 屬於哪張維持複習卡（句型 id）；一般複習為 null */
    maintenanceOf: string | null;
}

export interface AutoReviewInput {
    maintenance: Array<{ patternId: string; sentenceIds: string[] }>;
    groups: Array<{ patternId: string; sentenceIds: string[] }>;
}

export const reviewKey = (patternId: string, sentenceId: string) => `${patternId}::${sentenceId}`;

/** Fisher–Yates 洗牌（回傳新陣列，不改動傳入的陣列；random 可注入供測試） */
export function shuffled<T>(list: T[], random: () => number = Math.random): T[] {
    const a = [...list];
    for (let i = a.length - 1; i > 0; i--) {
        const j = Math.min(i, Math.floor(random() * (i + 1)));
        [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
}

/**
 * 建立這次的佇列（開始時固定成快照，之後資料更新不改變）。
 * 順序：維持複習卡在前、一般複習卡在後，卡片內依原本順序。
 * 隨機（擁有者 2026-12-05 改）：維持卡的 3 句連在一起（卡內也打亂），只打亂「維持卡」與「一般句」之間的順序；
 * 原本全部打散，中途停止時維持卡幾乎一定作廢。
 */
export function buildAutoReviewQueue(input: AutoReviewInput, order: AutoReviewOrder, random: () => number = Math.random): AutoReviewItem[] {
    const seen = new Set<string>();
    const out: AutoReviewItem[] = [];
    const add = (patternId: string, sentenceId: string, maintenanceOf: string | null) => {
        const key = reviewKey(patternId, sentenceId);
        if (seen.has(key)) return;
        seen.add(key);
        out.push({ key, patternId, sentenceId, maintenanceOf });
    };
    for (const m of input.maintenance) for (const id of m.sentenceIds) add(m.patternId, id, m.patternId);
    for (const g of input.groups) for (const id of g.sentenceIds) add(g.patternId, id, null);
    if (order !== 'random') return out;
    // 單位：每張維持卡一個（卡內先打亂）、每個一般句一個；再打亂單位
    const units: AutoReviewItem[][] = [];
    for (const m of input.maintenance) {
        const block = out.filter(it => it.maintenanceOf === m.patternId);
        if (block.length > 0 && !units.some(u => u[0]?.maintenanceOf === m.patternId)) units.push(shuffled(block, random));
    }
    for (const it of out) if (it.maintenanceOf === null) units.push([it]);
    return shuffled(units, random).flat();
}

export type AutoResultStatus = 'passed' | 'failed' | 'silent' | 'cueError' | 'scoreError' | 'missing';
export interface AutoItemResult { status: AutoResultStatus; total?: number; gained?: number }

/** 有評分結果（通過或沒通過）＝可以用來結算維持複習 */
const isScoredStatus = (s: AutoResultStatus) => s === 'passed' || s === 'failed';

/**
 * 某張維持複習卡可不可以結算：3 句都有評分結果才可以；
 * 任一句沒有聲音、題目失敗、評分失敗、找不到 → 這張卡沒做完（不結算，下次重做）
 */
export function maintenanceSettlement(
    queue: AutoReviewItem[],
    results: Record<string, AutoItemResult>,
    patternId: string
): { ready: true; scores: Record<string, boolean> } | { ready: false; incomplete: boolean } {
    const bucket = queue.filter(it => it.maintenanceOf === patternId);
    const scores: Record<string, boolean> = {};
    let incomplete = false;
    let missingResult = false;
    for (const it of bucket) {
        const r = results[it.key];
        if (!r) { missingResult = true; continue; }
        if (!isScoredStatus(r.status)) { incomplete = true; continue; }
        scores[it.sentenceId] = r.status === 'passed';
    }
    if (incomplete) return { ready: false, incomplete: true };
    if (missingResult || bucket.length === 0) return { ready: false, incomplete: false };
    return { ready: true, scores };
}

export type AutoReviewPhase = 'off' | 'running' | 'reviewing' | 'countdown';
export type AutoReviewStopReason = 'user' | 'end' | 'silent' | 'hidden' | 'navigate' | 'mic' | 'micDenied';

export interface AutoReviewSummary {
    /** 有結果的句子（評分完成＋沒有聲音） */
    practiced: number;
    passed: number;
    silent: number;
    /** 熟練度有增加的句數 */
    gained: number;
    /** 有評分句子的平均總分（四捨五入；沒有時為 null） */
    average: number | null;
    cueFailed: number;
    scoreFailed: number;
    /** 評分了但沒通過的句子（依佇列順序） */
    failed: Array<{ key: string; total: number }>;
    /** 停止時還在評分中的句數 */
    pending: number;
}

export interface AutoReviewView {
    started: boolean;
    active: boolean;
    phase: AutoReviewPhase;
    /** 目前（或停止時）的佇列位置 */
    index: number;
    /** 目前作答的編號：練習畫面看到新的編號就開始這一句；停止時為 null */
    token: string | null;
    countdown: number;
    stopReason: AutoReviewStopReason | null;
    summary: AutoReviewSummary;
}

export interface AutoReviewDeps {
    queue: AutoReviewItem[];
    onChange: (view: AutoReviewView) => void;
    /** 某句第一次有結果時呼叫（維持複習分桶結算用） */
    onResult?: (item: AutoReviewItem, result: AutoItemResult) => void;
}

/** 每一場自動練習的編號（作答編號以它開頭，跨場次不會重複；Codex） */
let sessionSeq = 0;

export function createAutoReview(deps: AutoReviewDeps) {
    const { queue } = deps;
    sessionSeq += 1;
    const id = `s${sessionSeq}`;
    let started = false;
    let active = false;
    let phase: AutoReviewPhase = 'off';
    let index = 0;
    let token: string | null = null;
    let run = 0;
    let countdown = 0;
    let timer: ReturnType<typeof setInterval> | null = null;
    let silentStreak = 0;
    let stopReason: AutoReviewStopReason | null = null;
    let advancedFor: string | null = null;
    const tokenIndex = new Map<string, number>();
    const results: Record<string, AutoItemResult> = {};
    const pending = new Set<number>();

    const clearTimer = () => { if (timer !== null) { clearInterval(timer); timer = null; } };

    const summary = (): AutoReviewSummary => {
        let practiced = 0, passed = 0, silent = 0, gained = 0, cueFailed = 0, scoreFailed = 0;
        const totals: number[] = [];
        const failed: AutoReviewSummary['failed'] = [];
        for (const it of queue) {
            const r = results[it.key];
            if (!r) continue;
            if (r.status === 'passed' || r.status === 'failed') {
                practiced += 1;
                totals.push(r.total ?? 0);
                if (r.status === 'passed') passed += 1; else failed.push({ key: it.key, total: r.total ?? 0 });
                if ((r.gained ?? 0) > 0) gained += 1;
            } else if (r.status === 'silent') { practiced += 1; silent += 1; }
            else if (r.status === 'cueError') cueFailed += 1;
            else if (r.status === 'scoreError') scoreFailed += 1;
        }
        return {
            practiced, passed, silent, gained, cueFailed, scoreFailed, failed,
            average: totals.length ? Math.round(totals.reduce((a, b) => a + b, 0) / totals.length) : null,
            pending: pending.size,
        };
    };
    const view = (): AutoReviewView => ({ started, active, phase, index, token, countdown, stopReason, summary: summary() });
    const emit = () => deps.onChange(view());

    const finish = (reason: AutoReviewStopReason) => {
        clearTimer();
        active = false;
        phase = 'off';
        token = null;
        countdown = 0;
        stopReason = reason;
        emit();
    };

    /** from（含）之後第一句還沒有結果、也不在評分中的 */
    const nextOpen = (from: number) => {
        for (let i = Math.max(0, from); i < queue.length; i++) {
            if (!results[queue[i].key] && !pending.has(i)) return i;
        }
        return -1;
    };

    const goTo = (i: number) => {
        clearTimer();
        index = i;
        run += 1;
        token = `${id}:${run}:${i}`;
        tokenIndex.set(token, i);
        advancedFor = null;
        phase = 'running';
        countdown = 0;
        emit();
    };

    const advance = () => {
        if (!active || token === null || advancedFor === token) return;
        advancedFor = token;
        const next = nextOpen(index + 1);
        if (next < 0) { finish('end'); return; }
        goTo(next);
    };

    const startCountdown = () => {
        clearTimer();
        phase = 'countdown';
        countdown = AUTO_REVIEW_COUNTDOWN_SEC;
        const forToken = token;
        emit();
        timer = setInterval(() => {
            if (!active || token !== forToken) { clearTimer(); return; }
            countdown -= 1;
            if (countdown <= 0) { advance(); return; }
            emit();
        }, 1000);
    };

    const isCurrent = (t: string | null) => active && t !== null && t === token;

    /** 記錄結果（每句只記第一次）；回傳是否為新結果 */
    const record = (t: string | null, r: AutoItemResult): boolean => {
        if (t === null) return false;
        const i = tokenIndex.get(t);
        if (i === undefined) return false;
        pending.delete(i);
        const item = queue[i];
        if (results[item.key]) return false;
        results[item.key] = r;
        deps.onResult?.(item, r);
        return true;
    };

    const begin = (from: number) => {
        silentStreak = 0;
        stopReason = null;
        const i = nextOpen(from);
        if (i < 0) {
            active = true;   // 讓 finish 正常收尾
            finish('end');
            return;
        }
        active = true;
        goTo(i);
    };

    return {
        /** 按「開始」 */
        start() {
            if (active) return;
            started = true;
            begin(0);
        },

        /**
         * 停止後「繼續」：從還沒有結果的句子接著做（評分中的那句不重做），摘要保留。
         * 「沒有聲音」的句子重做（常是被叫走或麥克風暫停）；題目失敗、評分失敗照原規則略過
         * （docs/plans/auto-review-fixes.md #2）
         */
        resume() {
            if (active || !started) return;
            for (const it of queue) {
                if (results[it.key]?.status === 'silent') delete results[it.key];
            }
            begin(0);
        },

        /** 錄音結束、送出評分 */
        submitted(t: string | null) {
            if (t === null) return;
            const i = tokenIndex.get(t);
            if (i === undefined || results[queue[i].key]) return;
            pending.add(i);
            emit();
        },

        /** 評分（含熟練度寫入）完成 */
        scored(t: string | null, r: { passed: boolean; total: number; gained: number }) {
            const fresh = record(t, { status: r.passed ? 'passed' : 'failed', total: r.total, gained: r.gained });
            if (fresh && isCurrent(t)) {
                silentStreak = 0;
                if (phase === 'running') phase = 'reviewing';
            }
            emit();
        },

        /** 自己的錄音播完（或播放被擋、保險時間到）→ 倒數 */
        playbackDone(t: string | null) {
            if (!isCurrent(t) || phase !== 'reviewing' || advancedFor === t) return;
            startCountdown();
        },

        /** 沒有聲音：不評分；連續 AUTO_REVIEW_SILENT_STOP 句就停止 */
        silent(t: string | null) {
            if (!record(t, { status: 'silent' }) || !isCurrent(t)) { emit(); return; }
            silentStreak += 1;
            if (silentStreak >= AUTO_REVIEW_SILENT_STOP) { finish('silent'); return; }
            startCountdown();
        },

        /** 評分失敗（已自動重試 1 次）：略過，倒數後下一句 */
        scoreFailed(t: string | null) {
            if (!record(t, { status: 'scoreError' }) || !isCurrent(t)) { emit(); return; }
            silentStreak = 0;   // 有開口才會送評分（#10）
            startCountdown();
        },

        /** 題目產生失敗：略過，直接下一句 */
        cueFailed(t: string | null) {
            if (!record(t, { status: 'cueError' }) || !isCurrent(t)) { emit(); return; }
            advance();
        },

        /** 句子已被刪除或找不到：略過，直接下一句 */
        missing(t: string | null) {
            if (!record(t, { status: 'missing' }) || !isCurrent(t)) { emit(); return; }
            advance();
        },

        /** 麥克風無法使用：停止（可以按「繼續」）；權限被拒（denied）另外標示，繼續也沒用（PR #60 審查） */
        micFailed(t: string | null, denied = false) {
            if (!isCurrent(t)) return;
            finish(denied ? 'micDenied' : 'mic');
        },

        /**
         * 按「繼續」會再做幾句：沒有結果、或結果是「沒有聲音」，而且不在評分中（與 resume 規則相同；PR #60 審查）。
         * 權限被拒時是 0（繼續也沒用）
         */
        resumableCount(): number {
            if (active || !started || stopReason === 'micDenied') return 0;
            let n = 0;
            queue.forEach((it, i) => {
                const r = results[it.key];
                if ((!r || r.status === 'silent') && !pending.has(i)) n += 1;
            });
            return n;
        },

        /** 「立即下一句」（只在看結果或倒數時有效） */
        skipNow() {
            if (!active || (phase !== 'countdown' && phase !== 'reviewing')) return;
            advance();
        },

        stop(reason: AutoReviewStopReason = 'user') {
            if (!active) return;
            finish(reason);
        },

        view,
        /** 這一場的編號；作答編號一律以「編號:」開頭 */
        id,
        results: (): Record<string, AutoItemResult> => ({ ...results }),
    };
}

export type AutoReview = ReturnType<typeof createAutoReview>;

/**
 * 題目產生請求的共用表（docs/plans/auto-review-fixes.md #14；PR #60 審查）：
 * - 同一句進行中的請求共用，不重複呼叫 AI（跨場次，離開不清空）
 * - 成功的結果保留 keepMs（等 Firestore 快照回來），失敗立即移除（下次重新產生）
 * - 進行太久（staleMs）的請求視為卡住，下次重新產生
 */
export function createCueRequests<T>(
    generate: (key: string) => Promise<T>,
    opts: { keepMs?: number; staleMs?: number; now?: () => number } = {}
) {
    const keepMs = opts.keepMs ?? 60000;
    const staleMs = opts.staleMs ?? AUTO_REVIEW_CUE_TIMEOUT_MS;
    const now = opts.now ?? Date.now;
    const map = new Map<string, { promise: Promise<T>; startedAt: number; doneAt: number | null }>();
    const fresh = (e: { startedAt: number; doneAt: number | null }, t: number) =>
        e.doneAt !== null ? t - e.doneAt < keepMs : t - e.startedAt < staleMs;
    return {
        request(key: string): Promise<T> {
            const e = map.get(key);
            const t = now();
            if (e && fresh(e, t)) return e.promise;
            const promise = generate(key);
            const entry = { promise, startedAt: t, doneAt: null as number | null };
            map.set(key, entry);
            promise.then(
                () => { entry.doneAt = now(); },
                () => { if (map.get(key) === entry) map.delete(key); },
            );
            return promise;
        },
        /** 有還有效的請求（與 request 同一套有效期；過期的順手移除） */
        has(key: string): boolean {
            const e = map.get(key);
            if (!e) return false;
            if (fresh(e, now())) return true;
            map.delete(key);
            return false;
        },
    };
}
