// 集體萃取：免費模型的排程（docs/plans/batch-extract.md）
// 每個模型各自計算「每分鐘」與「每日」額度；句子派給現在還有額度的模型，三個模型同時跑
// 每日最多用到 dailyShare（擁有者 D11：70%，保留 30% 給其他功能）
import { FREE_MODEL_IDS, type FreeModelId } from './freeModels';

export interface FreeModelLimit { id: FreeModelId; rpm: number; tpm: number; rpd: number; tpd: number }
export type DailyUsage = Record<string, { req: number; tok: number }>;
export type PickResult = { model: FreeModelId } | { waitMs: number } | { exhausted: true };

/**
 * 預設值（保守）：實際額度請看 AI Studio 的頻率限制頁與 Groq 主控台，
 * 以環境變數 EXTRACT_BATCH_FREE_LIMITS（JSON 陣列）覆寫
 */
export const DEFAULT_FREE_LIMITS: FreeModelLimit[] = [
    { id: 'groq', rpm: 30, tpm: 8000, rpd: 1000, tpd: 200_000 },
    { id: 'gemini-3.6-flash', rpm: 10, tpm: 250_000, rpd: 250, tpd: 10_000_000 },
    { id: 'gemma-4-31b-it', rpm: 30, tpm: 15_000, rpd: 14_400, tpd: 100_000_000 },
];

export function parseFreeLimits(raw: string | undefined): FreeModelLimit[] {
    if (!raw) return DEFAULT_FREE_LIMITS;
    try {
        const arr = JSON.parse(raw);
        if (!Array.isArray(arr) || arr.length === 0) return DEFAULT_FREE_LIMITS;
        const ok = arr.every((l: any) => l && (FREE_MODEL_IDS as readonly string[]).includes(l.id)
            && ['rpm', 'tpm', 'rpd', 'tpd'].every(k => typeof l[k] === 'number' && l[k] > 0));
        return ok ? arr.map((l: any) => ({ id: l.id, rpm: l.rpm, tpm: l.tpm, rpd: l.rpd, tpd: l.tpd })) : DEFAULT_FREE_LIMITS;
    } catch {
        return DEFAULT_FREE_LIMITS;
    }
}

const MINUTE = 60_000;

export function createFreeScheduler(opts: { limits: FreeModelLimit[]; dailyShare: number; usedToday: DailyUsage; now: () => number }) {
    const { limits, dailyShare, now } = opts;
    const usage: DailyUsage = {};
    for (const l of limits) usage[l.id] = { req: opts.usedToday[l.id]?.req ?? 0, tok: opts.usedToday[l.id]?.tok ?? 0 };
    const window = new Map<string, { at: number; tok: number }[]>();
    const pausedUntil = new Map<string, number>();
    const dayOut = new Set<string>();

    const recent = (id: string) => {
        const t = now();
        const list = (window.get(id) || []).filter(e => t - e.at < MINUTE);
        window.set(id, list);
        return list;
    };
    const dailyCapReached = (l: FreeModelLimit, est: number) =>
        usage[l.id].req + 1 > Math.floor(l.rpd * dailyShare) || usage[l.id].tok + est > Math.floor(l.tpd * dailyShare);

    return {
        /** exclude：這次不要用的模型（例如上次解析失敗的模型）；只剩它可用時仍會選它 */
        pick(estTokens: number, exclude?: FreeModelId): PickResult {
            const t = now();
            let best: { id: FreeModelId; room: number } | null = null;
            let wait = Infinity;
            let anyAlive = false;
            for (const l of limits) {
                if (dayOut.has(l.id) || dailyCapReached(l, estTokens)) continue;
                anyAlive = true;
                const until = pausedUntil.get(l.id) ?? 0;
                if (until > t) { wait = Math.min(wait, until - t); continue; }
                const list = recent(l.id);
                const reqs = list.length;
                const toks = list.reduce((a, e) => a + e.tok, 0);
                if (reqs < l.rpm && toks + estTokens <= l.tpm) {
                    const room = (l.rpm - reqs) / l.rpm - (l.id === exclude ? 2 : 0);
                    if (!best || room > best.room) best = { id: l.id, room };
                } else if (list.length > 0) {
                    wait = Math.min(wait, list[0].at + MINUTE - t + 1);
                } else {
                    // 單次就超過每分鐘 token 上限：等一分鐘再試（仍可能被別的模型接走）
                    wait = Math.min(wait, MINUTE);
                }
            }
            if (best) return { model: best.id };
            if (!anyAlive) return { exhausted: true };
            return { waitMs: Number.isFinite(wait) ? Math.max(1, wait) : MINUTE };
        },
        record(id: FreeModelId, tokens: number) {
            recent(id).push({ at: now(), tok: tokens });
            usage[id] = { req: usage[id].req + 1, tok: usage[id].tok + tokens };
        },
        rateMinute(id: FreeModelId, retryAfterMs?: number) {
            pausedUntil.set(id, now() + Math.max(1000, retryAfterMs ?? MINUTE));
        },
        rateDay(id: FreeModelId) {
            dayOut.add(id);
        },
        usage(): DailyUsage {
            return structuredClone(usage);
        },
        /** 以資料庫的最新總量（含其他工作的用量）取代記憶體裡的總量；newDay＝跨過太平洋午夜，清掉「今天已用完」的標記 */
        absorb(totals: DailyUsage, newDay = false) {
            for (const l of limits) usage[l.id] = { req: totals[l.id]?.req ?? 0, tok: totals[l.id]?.tok ?? 0 };
            if (newDay) dayOut.clear();
        },
    };
}
export type FreeScheduler = ReturnType<typeof createFreeScheduler>;

/** 下一個太平洋時間午夜（Gemini 每日額度重設）；用 Intl 計算，夏令／冬令都正確 */
export function nextPacificMidnight(nowMs: number): number {
    const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    }).formatToParts(new Date(nowMs));
    const get = (t: string) => Number(parts.find(p => p.type === t)?.value);
    const y = get('year'), m = get('month'), d = get('day');
    // 太平洋時間的「明天 00:00」：先假設偏移 -8，再用實際偏移修正
    const guess = Date.UTC(y, m - 1, d + 1, 8, 0, 0);
    const offsetAt = (ms: number) => {
        const p = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hour: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(ms));
        const h = Number(p.find(x => x.type === 'hour')?.value);
        return h;   // guess 時刻的太平洋小時：0＝正確（PST）；1＝PDT（要早 1 小時）
    };
    const h = offsetAt(guess);
    return h === 0 ? guess : guess - h * 3600_000;
}

/** 太平洋時間的日期字串（每日用量文件的 id），例如 2026-12-12 */
export function pacificDateKey(nowMs: number): string {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(nowMs));
}
