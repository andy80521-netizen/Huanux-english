// 集體萃取的背景流程（docs/plans/batch-extract.md「設計」定案版）
// 一棒最多約 13 分鐘：認領租約 → 讀教材挑句子 → 免費模型處理池（萃取＋審核）→ 單一寫入者批次寫入 → 完成／交棒／暫停
// 例句階段（phase: 'seeds'）：替存入的新句型補示範例句
import { FirestoreRestError, type TxApiFull } from './firestoreRest';
import type { FreeCallError, FreeCallResult, FreeModelId } from './freeModels';
import { createFreeScheduler, nextPacificMidnight, pacificDateKey, type DailyUsage, type FreeModelLimit, type FreeScheduler } from './freeScheduler';
import { buildExtractFromSentencePrompt, buildRegenerateSeedsPrompt, buildReviewExtractionPrompt, cleanAndParseJSON } from './prompts';
import { normalizeExtractedPatterns } from './extractNormalize';
import { normalizeLearnerLevel } from './learnerLevel';
import { applyReviewResults, filterSeedExamples, mergeReviewedPatterns } from './extractReview';

export const LEASE_MS = 180_000;
export const LEG_SOFT_DEADLINE_MS = 13 * 60_000;
export const AI_TIMEOUT_MS = 60_000;
export const TOKEN_SAFETY_MS = 2 * 60_000;
export const FLUSH_INTERVAL_MS = 2_000;
export const MAX_COMMIT_WRITES = 100;
export const MAX_TIMEOUTS = 3;
export const MAX_EXTRACT_FAILS = 2;
export const MAX_SEED_FAILS = 2;
export const MAX_SENTENCE_CHARS = 1000;
export const SEEDS_TARGET = 5;
/** 與前端 isSentenceCompleted（src/utils/materialProgress.ts 的 MASTERY_MAX）相同 */
export const SENTENCE_COMPLETED_MASTERY = 300;
export const DEFAULT_CONCURRENCY = 12;
const IDLE_WAIT_MS = 200;
const MAX_WAIT_STEP_MS = 2_000;

/**
 * 白名單：環境變數 EXTRACT_BATCH_UIDS（逗號分隔）。
 * 擁有者 2026-12-13 改口：目前只有擁有者在用 → 沒設定時所有正式登入的帳號都能用；設定後只限名單內的帳號
 */
export function isBatchAllowed(uid: string, raw: string | undefined): boolean {
    const list = String(raw || '').split(',').map(s => s.trim()).filter(Boolean);
    if (list.length === 0) return true;
    return list.includes(uid);
}

/** ID Token（JWT）的到期時間（毫秒）；解析失敗回 0 */
export function tokenExpiresAt(idToken: string): number {
    try {
        const part = idToken.split('.')[1];
        if (!part) return 0;
        const payload = JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
        return typeof payload.exp === 'number' ? payload.exp * 1000 : 0;
    } catch {
        return 0;
    }
}

export function parseConcurrency(raw: string | undefined): number {
    const n = Math.floor(Number(raw));
    return Number.isFinite(n) && n >= 1 && n <= 60 ? n : DEFAULT_CONCURRENCY;
}

export interface BatchDeps {
    tx: <T>(fn: (t: TxApiFull) => Promise<T>) => Promise<T>;
    listResults: (collectionPath: string) => Promise<{ id: string; data: Record<string, any> }[]>;
    callModel: (model: FreeModelId, prompt: string, opts: { temperature: number; reasoningEffort: 'low' | 'medium'; timeoutMs: number }) => Promise<FreeCallResult>;
    dispatchNext: (body: { materialId: string; attempt: number }) => Promise<boolean>;
    now: () => number;
    sleep: (ms: number) => Promise<void>;
    newId: () => string;
    log?: (msg: string) => void;
}

export interface BatchInput {
    uid: string;
    materialId: string;
    attempt: number;
    appId: string;
    tokenExpiresAt: number;
    allowAnySentence: boolean;
    limits: FreeModelLimit[];
    dailyShare: number;
    concurrency: number;
}

export type BatchOutcome = 'done' | 'relayed' | 'paused' | 'stale' | 'busy' | 'lost' | 'error' | 'seedsDone';

/** 粗估 token：中文一字約一個 token、英文約四個字元一個 token；加上預估輸出 */
const estimateTokens = (prompt: string, output: number) => {
    const cjk = (prompt.match(/[　-鿿＀-￯]/g) || []).length;
    return Math.ceil(cjk + (prompt.length - cjk) / 4) + output;
};

class LostOwnership extends Error {}

const isErr = (r: FreeCallResult): r is FreeCallError => r.ok === false;

/** 一個處理池：同時最多 concurrency 個工作者；工作者自己從佇列拿項目、向排程要模型 */
async function runPool<I>(opts: {
    deps: BatchDeps;
    scheduler: FreeScheduler;
    queue: I[];
    concurrency: number;
    deadline: number;
    isLost: () => boolean;
    plan: (item: I) => { prompt: string; temperature: number; reasoningEffort: 'low' | 'medium'; outTokens: number; exclude?: FreeModelId };
    handle: (item: I, model: FreeModelId, res: FreeCallResult) => Promise<'requeueFront' | 'requeueBack' | 'finished'>;
    afterEach: () => Promise<void>;
}): Promise<'empty' | 'deadline' | 'quota' | 'lost'> {
    const { deps, scheduler, queue } = opts;
    let inFlight = 0;
    let stop: 'deadline' | 'quota' | null = null;
    const worker = async () => {
        for (;;) {
            if (opts.isLost()) return;
            if (stop) return;
            if (deps.now() >= opts.deadline) { stop = stop ?? 'deadline'; return; }
            const item = queue.shift();
            if (!item) {
                if (inFlight === 0) return;
                await deps.sleep(IDLE_WAIT_MS);
                continue;
            }
            const p = opts.plan(item);
            const est = estimateTokens(p.prompt, p.outTokens);
            const pick = scheduler.pick(est, p.exclude);
            if ('exhausted' in pick) { queue.unshift(item); stop = 'quota'; return; }
            if ('waitMs' in pick) {
                queue.unshift(item);
                await deps.sleep(Math.min(pick.waitMs, MAX_WAIT_STEP_MS));
                continue;
            }
            scheduler.record(pick.model, est);
            inFlight++;
            try {
                let res: FreeCallResult;
                try {
                    res = await deps.callModel(pick.model, p.prompt, { temperature: p.temperature, reasoningEffort: p.reasoningEffort, timeoutMs: AI_TIMEOUT_MS });
                } catch {
                    res = { ok: false, kind: 'other', message: 'call failed' };
                }
                if (isErr(res) && res.kind === 'rateMinute') scheduler.rateMinute(pick.model, res.retryAfterMs);
                if (isErr(res) && res.kind === 'rateDay') scheduler.rateDay(pick.model);
                const next = await opts.handle(item, pick.model, res);
                if (next === 'requeueFront') queue.unshift(item);
                else if (next === 'requeueBack') queue.push(item);
            } finally {
                // 放回佇列之後才減少進行中數量：避免閒置的工作者在空檔看到「佇列空、沒有進行中」而提早結束
                inFlight--;
            }
            await opts.afterEach();
        }
    };
    await Promise.all(Array.from({ length: Math.max(1, opts.concurrency) }, () => worker()));
    if (opts.isLost()) return 'lost';
    if (stop === 'quota') return 'quota';
    if (queue.length === 0) return 'empty';
    return 'deadline';
}

interface ExtractItem {
    sentenceId: string;
    text: string;
    translation: string;
    stage: 'extract' | 'review';
    patterns: any[] | null;
    extractFails: number;
    timeouts: number;
    lastModel?: FreeModelId;
    model?: FreeModelId;
    startedAt: number;
}

/** 一棒（萃取或例句階段，依工作文件的 phase 分流） */
export async function runExtractBatchLeg(deps: BatchDeps, input: BatchInput): Promise<BatchOutcome> {
    const { uid, materialId, attempt, appId } = input;
    const log = deps.log ?? (() => {});
    const base = `artifacts/${appId}/users/${uid}`;
    const jobPath = `${base}/extractJobs/${materialId}`;
    const resultsPath = `${jobPath}/results`;
    const materialPath = `${base}/materials/${materialId}`;
    const start = deps.now();
    const usagePathFor = (ms: number) => `${base}/extractUsage/${pacificDateKey(ms)}`;
    let dayKey = pacificDateKey(start);
    const usagePath = usagePathFor(start);
    const leaseId = deps.newId();

    const ownedBy = (j: Record<string, any> | null) =>
        !!j && j.status === 'running' && j.attempt === attempt && j.leaseId === leaseId;

    // 1. 認領
    const claim = await deps.tx(async (t) => {
        const j = await t.get(jobPath);
        if (!j || j.status !== 'running' || j.attempt !== attempt) return { kind: 'stale' as const };
        if (j.leaseId && typeof j.leaseUntil === 'number' && j.leaseUntil > deps.now()) return { kind: 'busy' as const };
        let usage: Record<string, any> | null = null;
        try {
            usage = await t.get(usagePath);
        } catch (e) {
            // 規則擋住用量文件：這棒不記錄用量（工作照常進行）
            if (e instanceof FirestoreRestError && e.status === 403) usage = { __disabled: true };
            else throw e;
        }
        t.update(jobPath, {
            leaseId, leaseUntil: deps.now() + LEASE_MS, heartbeatAt: deps.now(), leg: (Number(j.leg) || 0) + 1,
            ...(typeof j.startedAt === 'number' ? {} : { startedAt: deps.now() }),
            // 重試失敗句：記下這一輪重試從哪個 attempt 開始，續接（attempt + 1）後仍不重做這一輪已失敗的句子
            ...(j.runMode === 'retryFailed' && typeof j.retryBase !== 'number' ? { retryBase: attempt } : {}),
        });
        return { kind: 'claimed' as const, job: j, usage: (usage || {}) as DailyUsage };
    });
    if (claim.kind !== 'claimed') { log(`未認領：${claim.kind}`); return claim.kind; }
    const job = claim.job;
    if (job.runMode === 'retryFailed' && typeof job.retryBase !== 'number') job.retryBase = attempt;
    const level = normalizeLearnerLevel(job.level);
    const jobId = String(job.jobId || '');
    const scheduler = createFreeScheduler({ limits: input.limits, dailyShare: input.dailyShare, usedToday: claim.usage, now: deps.now });
    // 每日用量：和其他工作共用同一份文件。寫入時重讀最新總量、只加上自己的增量（不覆蓋別人的），寫完把總量同步回排程
    let usageSynced: DailyUsage = scheduler.usage();
    let usageDisabled = !!(claim.usage as any).__disabled;   // 規則擋住用量文件時：這棒不再寫用量（不讓整筆寫入一起失敗）
    const addUsage = (a: DailyUsage, b: DailyUsage, sign = 1): DailyUsage => {
        const out: DailyUsage = {};
        for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
            out[k] = { req: (a[k]?.req || 0) + sign * (b[k]?.req || 0), tok: (a[k]?.tok || 0) + sign * (b[k]?.tok || 0) };
        }
        return out;
    };
    /** 在交易內呼叫：讀用量文件（帶前置條件）→ 整份寫回「最新總量＋自己的增量」；回傳寫入後的處理（交易成功才呼叫） */
    const writeUsage = async (t: TxApiFull): Promise<() => void> => {
        if (usageDisabled) return () => {};
        const nowKey = pacificDateKey(deps.now());
        const snapshot = scheduler.usage();
        const delta = addUsage(snapshot, usageSynced, -1);
        if (nowKey !== dayKey) {
            // 跨過太平洋午夜：增量算到前一天，新的一天從資料庫重新開始
            const oldPath = `${base}/extractUsage/${dayKey}`;
            const old = ((await t.get(oldPath)) || {}) as DailyUsage;
            t.replace(oldPath, addUsage(old, delta));
            const fresh = ((await t.get(usagePathFor(deps.now()))) || {}) as DailyUsage;
            return () => {
                dayKey = nowKey;
                usageSynced = fresh;
                scheduler.absorb(fresh, true);
            };
        }
        const path = usagePathFor(deps.now());
        const stored = ((await t.get(path)) || {}) as DailyUsage;
        const merged = addUsage(stored, delta);
        t.replace(path, merged);
        return () => {
            const during = addUsage(scheduler.usage(), snapshot, -1);   // 寫入期間又用掉的
            usageSynced = merged;
            scheduler.absorb(addUsage(merged, during));
        };
    };
    const deadline = Math.min(start + LEG_SOFT_DEADLINE_MS, input.tokenExpiresAt - TOKEN_SAFETY_MS);

    const release = ['leaseId', 'leaseUntil'];
    /** 確認仍是擁有者才寫入（同一筆寫入一併更新每日用量）；不是 → false */
    const guarded = async (write: (t: TxApiFull, j: Record<string, any>) => void | Promise<void>): Promise<boolean> => {
        const attemptWrite = async () => {
            let after: () => void = () => {};
            const ok = await deps.tx(async (t) => {
                const j = await t.get(jobPath);
                if (!ownedBy(j)) return false;
                await write(t, j as Record<string, any>);
                after = await writeUsage(t);
                return true;
            });
            if (ok) after();
            return ok;
        };
        try {
            return await attemptWrite();
        } catch (e) {
            if (e instanceof FirestoreRestError && e.status === 403 && !usageDisabled) {
                usageDisabled = true;
                log('每日用量文件無法寫入（規則？），這棒不再記錄用量');
                return attemptWrite();
            }
            throw e;
        }
    };
    const fail = async (message: string): Promise<BatchOutcome> => {
        const ok = await guarded((t) => {
            t.update(jobPath, { status: 'error', errorMessage: message.slice(0, 300), heartbeatAt: deps.now() }, release);
        }).catch(() => false);
        return ok ? 'error' : 'lost';
    };
    const pause = async (reason: 'freeQuota' | 'token' | 'dispatch'): Promise<BatchOutcome> => {
        const extra = reason === 'freeQuota' ? { resumeAfter: nextPacificMidnight(deps.now()) } : {};
        const ok = await guarded((t) => {
            t.update(jobPath, { status: 'paused', pauseReason: reason, heartbeatAt: deps.now(), ...extra }, release);
        }).catch(() => false);
        log(`暫停：${reason}`);
        return ok ? 'paused' : 'lost';
    };
    /** 交棒：釋放租約後派工；派工失敗 → paused（此時已沒有租約，以 attempt 與沒有租約為條件） */
    const relay = async (): Promise<BatchOutcome> => {
        if (input.tokenExpiresAt - deps.now() < LEG_SOFT_DEADLINE_MS + AI_TIMEOUT_MS + TOKEN_SAFETY_MS) return pause('token');
        const released = await guarded((t) => {
            t.update(jobPath, { heartbeatAt: deps.now() }, release);
        }).catch(() => false);
        if (!released) return 'lost';
        const ok = await deps.dispatchNext({ materialId, attempt }).catch(() => false);
        if (ok) { log('已交棒'); return 'relayed'; }
        const paused = await deps.tx(async (t) => {
            const j = await t.get(jobPath);
            if (!j || j.status !== 'running' || j.attempt !== attempt || j.leaseId) return false;
            t.update(jobPath, { status: 'paused', pauseReason: 'dispatch', heartbeatAt: deps.now() });
            return true;
        }).catch(() => false);
        return paused ? 'paused' : 'lost';
    };

    try {
        if (job.phase === 'seeds') return await runSeeds();
        return await runExtract();
    } catch (e) {
        if (e instanceof LostOwnership) { log('失去所有權，停止'); return 'lost'; }
        log(`未預期的錯誤：${(e as Error)?.name || 'Error'}`);
        return await fail('集體萃取發生錯誤，請按「重試」');
    }

    // ── 萃取階段 ──
    async function runExtract(): Promise<BatchOutcome> {
        const material = await deps.tx(async (t) => t.get(materialPath));
        if (!material) return fail('找不到這份教材');
        const runMode = job.runMode === 'retryFailed' ? 'retryFailed' : 'resume';
        const existing = (await deps.listResults(resultsPath)).filter(r => r.data?.jobId === jobId);
        const state = new Map<string, { state: string; attempt: number }>();
        for (const r of existing) state.set(r.id, { state: r.data.state, attempt: Number(r.data.attempt) });
        const skip = (sid: string) => {
            const r = state.get(sid);
            if (!r) return false;
            if (r.state === 'ok') return true;
            if (r.state === 'failed') return runMode === 'resume' || r.attempt >= Number(job.retryBase ?? attempt);
            return false;
        };
        const sentences: any[] = Array.isArray(material.sentences) ? material.sentences : [];
        const targets = sentences.filter(s => s && typeof s.id === 'string' && !s.deleted && s.extracted !== true
            && (input.allowAnySentence || (Number.isFinite(s.mastery) ? s.mastery : 0) >= SENTENCE_COMPLETED_MASTERY));
        const todo = targets.filter(s => !skip(s.id));

        // 目前的完成數（絕對值；單一寫入者自己維護）
        let okCount = 0, failedCount = 0;
        for (const s of targets) {
            const r = state.get(s.id);
            if (r?.state === 'ok') okCount++;
            else if (r?.state === 'failed' && !todo.includes(s)) failedCount++;
        }
        const total = targets.length;
        log(`第 ${Number(job.leg || 0) + 1} 棒：共 ${total} 句，這棒處理 ${todo.length} 句`);

        const pending: { id: string; data: Record<string, any> }[] = [];
        let lost = false;
        let writeFailed = false;
        let progressThisLeg = 0;
        let lastFlush = deps.now();
        let flushing: Promise<void> = Promise.resolve();
        const modelCalls: Record<string, number> = { ...(job.modelCalls || {}) };
        const stats = { rate429: Number(job.stats?.rate429) || 0, timeouts: Number(job.stats?.timeouts) || 0, retries: Number(job.stats?.retries) || 0 };

        let flushErrors = 0;
        const doFlush = async () => {
            while (pending.length > 0 && !lost) {
                const chunk = pending.slice(0, MAX_COMMIT_WRITES - 4);
                let ok: boolean;
                try {
                    ok = await guarded((t) => {
                    for (const r of chunk) t.replace(`${resultsPath}/${r.id}`, r.data);
                    t.update(jobPath, {
                        done: okCount, failed: failedCount, total, modelCalls, stats,
                        heartbeatAt: deps.now(), leaseUntil: deps.now() + LEASE_MS,
                    });
                    });
                } catch {
                    // 暫時性錯誤（網路、5xx、衝突用完）：結果留在佇列，下次再寫；連續 3 次失敗才停止這棒
                    flushErrors++;
                    log(`寫入失敗（第 ${flushErrors} 次）`);
                    if (flushErrors >= 3) { writeFailed = true; lost = true; }
                    break;
                }
                flushErrors = 0;
                if (!ok) { lost = true; break; }
                pending.splice(0, chunk.length);
            }
            lastFlush = deps.now();
        };
        const flush = (force = false) => {
            if (!force && (pending.length === 0 || deps.now() - lastFlush < FLUSH_INTERVAL_MS)) return flushing;
            flushing = flushing.then(doFlush, doFlush);
            return flushing;
        };
        const finish = (item: ExtractItem, data: Record<string, any>) => {
            pending.push({ id: item.sentenceId, data: { jobId, attempt, sentenceId: item.sentenceId, finishedAt: deps.now(), ...data } });
            if (data.state === 'ok') okCount++; else failedCount++;
            progressThisLeg++;
        };

        const queue: ExtractItem[] = [];
        for (const s of todo) {
            const text = String(s.text || '');
            const translation = String(s.translation || '');
            const item: ExtractItem = { sentenceId: s.id, text, translation, stage: 'extract', patterns: null, extractFails: 0, timeouts: 0, startedAt: deps.now() };
            if (text.length < 1 || text.length > MAX_SENTENCE_CHARS || translation.length > MAX_SENTENCE_CHARS) {
                finish(item, { state: 'failed', reason: 'tooLong', ms: 0 });
                continue;
            }
            queue.push(item);
        }

        const outcome = await runPool<ExtractItem>({
            deps, scheduler, queue, concurrency: input.concurrency, deadline, isLost: () => lost,
            plan: (item) => item.stage === 'extract'
                ? { prompt: buildExtractFromSentencePrompt(item.text, item.translation, [], level, false), temperature: 0.2, reasoningEffort: 'medium', outTokens: 1200, exclude: item.lastModel }
                : {
                    prompt: buildReviewExtractionPrompt(item.text, (item.patterns || []).map((p: any, i: number) => ({ index: i, category: p.category, text: p.text, meaningZh: p.meaningZh, learningPoint: p.learningPoint })), level),
                    temperature: 0.1, reasoningEffort: 'low', outTokens: 400,
                },
            handle: async (item, model, res) => {
                modelCalls[model] = (modelCalls[model] || 0) + 1;
                if (isErr(res) && (res.kind === 'rateMinute' || res.kind === 'rateDay')) { stats.rate429++; return 'requeueFront'; }
                if (item.stage === 'extract') {
                    if (isErr(res) && res.kind === 'timeout') {
                        stats.timeouts++;
                        item.timeouts++;
                        if (item.timeouts >= MAX_TIMEOUTS) { finish(item, { state: 'failed', reason: 'timeout', model, ms: deps.now() - item.startedAt }); return 'finished'; }
                        stats.retries++;
                        return 'requeueBack';
                    }
                    let patterns: any[] | null = null;
                    if (res.ok) {
                        try {
                            const parsed = cleanAndParseJSON(res.text);
                            patterns = normalizeExtractedPatterns(Array.isArray(parsed) ? parsed : parsed?.patterns, 3);
                        } catch {
                            patterns = null;
                        }
                    }
                    if (!patterns) {
                        item.extractFails++;
                        item.lastModel = model;
                        if (item.extractFails >= MAX_EXTRACT_FAILS) { finish(item, { state: 'failed', reason: res.ok ? 'parse' : 'model', model, ms: deps.now() - item.startedAt }); return 'finished'; }
                        stats.retries++;
                        return 'requeueBack';
                    }
                    item.model = model;
                    if (patterns.length === 0) {
                        finish(item, { state: 'ok', patterns: [], review: { reviewed: false, dropped: 0, fixed: 0 }, model, ms: deps.now() - item.startedAt });
                        return 'finished';
                    }
                    item.patterns = patterns;
                    item.stage = 'review';
                    return 'requeueFront';
                }
                // 審核：失敗不重試、不計次，沿用萃取結果（與單句萃取相同，O-17）
                const patterns = item.patterns || [];
                if (res.ok) {
                    try {
                        const results = applyReviewResults(patterns, cleanAndParseJSON(res.text));
                        const merged = mergeReviewedPatterns(patterns, results);
                        finish(item, { state: 'ok', patterns: merged.patterns, review: { reviewed: true, dropped: merged.dropped, fixed: merged.fixed }, model: item.model, reviewModel: model, ms: deps.now() - item.startedAt });
                        return 'finished';
                    } catch { /* 下方沿用 */ }
                }
                if (isErr(res) && res.kind === 'timeout') stats.timeouts++;
                finish(item, { state: 'ok', patterns, review: { reviewed: false, dropped: 0, fixed: 0 }, model: item.model, ms: deps.now() - item.startedAt });
                return 'finished';
            },
            afterEach: () => flush(),
        });
        await flush(true);
        // 最後一批一定要寫進去才算完成：暫時性錯誤再試兩次，仍有沒寫進去的 → 失敗（不可標成完成而遺失結果）
        for (let i = 0; i < 2 && pending.length > 0 && !lost; i++) {
            await deps.sleep(1000 * (i + 1));
            await flush(true);
        }
        if (writeFailed || (!lost && pending.length > 0)) return fail('寫入結果一直失敗（網路或權限），請稍後按「重試」');
        if (lost || outcome === 'lost') throw new LostOwnership();

        if (outcome === 'empty') {
            const ok = await guarded((t, j) => {
                const startedAt = typeof j.startedAt === 'number' ? j.startedAt : start;
                t.update(jobPath, { status: 'done', finishedAt: deps.now(), elapsedMs: deps.now() - startedAt, done: okCount, failed: failedCount, total, heartbeatAt: deps.now() }, release);
            });
            if (!ok) throw new LostOwnership();
            log(`完成：成功 ${okCount}、失敗 ${failedCount}`);
            return 'done';
        }
        if (outcome === 'quota') return pause('freeQuota');
        if (progressThisLeg === 0) return fail('這一段時間沒有任何進度（可能免費額度被限制），請稍後按「重試」');
        return relay();
    }

    // ── 例句階段 ──
    async function runSeeds(): Promise<BatchOutcome> {
        const queueIds: string[] = Array.isArray(job.seedQueue) ? job.seedQueue.filter((x: unknown) => typeof x === 'string') : [];
        const doneIds = new Set<string>(Array.isArray(job.seedDoneIds) ? job.seedDoneIds : []);
        const startDone = doneIds.size;
        let lost = false;
        const skipped: string[] = Array.isArray(job.seedSkipped) ? [...job.seedSkipped] : [];
        interface SeedItem { id: string; fails: number; prompt: string; existing: { en: string; zh: string }[] }

        // 例句完成的檢查點：一次只寫一筆（避免多個工作者同時改工作文件互相衝突），寫入成功後才算完成
        let chain: Promise<void> = Promise.resolve();
        const markDone = (id: string, write?: (t: TxApiFull) => Promise<void>) => {
            chain = chain.then(async () => {
                if (lost) return;
                const ids = [...doneIds, id];
                try {
                    const ok = await guarded(async (t) => {
                        if (write) await write(t);
                        t.update(jobPath, { seedDone: ids.length, seedDoneIds: ids, seedSkipped: skipped, heartbeatAt: deps.now(), leaseUntil: deps.now() + LEASE_MS });
                    });
                    if (ok) doneIds.add(id); else lost = true;
                } catch {
                    log('例句寫入失敗，這個句型下一棒再試');
                }
            });
            return chain;
        };

        const queue: SeedItem[] = [];
        for (const id of queueIds) {
            if (doneIds.has(id)) continue;
            const p = await deps.tx(async (t) => t.get(`${base}/languagePatterns/${id}`));
            const seeds = Array.isArray(p?.seedExamples) ? p!.seedExamples : [];
            if (!p || seeds.length >= SEEDS_TARGET) { await markDone(id); if (lost) throw new LostOwnership(); continue; }
            const avoid = [...seeds.map((e: any) => String(e?.en || '')), ...(Array.isArray(p.exampleSentences) ? p.exampleSentences.map((s: any) => String(s?.text || '')) : [])]
                .map(s => s.trim()).filter(Boolean).slice(0, 300).map(s => s.slice(0, 500));
            const prompt = buildRegenerateSeedsPrompt({
                text: String(p.text || '').slice(0, 1000), meaningZh: String(p.meaningZh || '').slice(0, 1000),
                usageContext: String(p.usageContext || '').slice(0, 1000), category: String(p.category || '').slice(0, 1000),
            } as any, avoid, level);
            queue.push({ id, fails: 0, prompt, existing: seeds });
        }

        const outcome = await runPool<SeedItem>({
            deps, scheduler, queue, concurrency: input.concurrency, deadline, isLost: () => lost,
            plan: (item) => ({ prompt: item.prompt, temperature: 0.8, reasoningEffort: 'low', outTokens: 700 }),
            handle: async (item, _model, res) => {
                if (isErr(res) && (res.kind === 'rateMinute' || res.kind === 'rateDay')) return 'requeueFront';
                let examples: { en: string; zh: string }[] | null = null;
                if (res.ok) { try { examples = filterSeedExamples(cleanAndParseJSON(res.text)); } catch { examples = null; } }
                if (!examples) {
                    item.fails++;
                    if (item.fails >= MAX_SEED_FAILS) { skipped.push(item.id); await markDone(item.id); return 'finished'; }
                    return 'requeueBack';
                }
                const ex = examples;
                await markDone(item.id, async (t) => {
                    const path = `${base}/languagePatterns/${item.id}`;
                    const cur = await t.get(path);
                    const curSeeds = Array.isArray(cur?.seedExamples) ? cur!.seedExamples : [];
                    // 讀到的版本當前置條件：使用者同時手動產生、已滿 5 句 → 不覆蓋
                    if (!cur || curSeeds.length >= SEEDS_TARGET) return;
                    const seen = new Set(curSeeds.map((e: any) => String(e?.en || '').trim().toLowerCase()));
                    t.update(path, { seedExamples: [...curSeeds, ...ex.filter(e => !seen.has(e.en.toLowerCase()))] });
                });
                return 'finished';
            },
            afterEach: async () => {},
        });
        await chain;
        if (lost || outcome === 'lost') throw new LostOwnership();
        if (outcome === 'empty' && queueIds.some(id => !doneIds.has(id))) return fail('有些示範例句寫入失敗，請按「重試」');

        if (outcome === 'empty') {
            // 清理殘留結果（確認仍擁有工作），最後刪工作文件
            const leftovers = await deps.listResults(resultsPath);
            // 每筆寫入另含工作文件與每日用量（跨日時再多兩筆），所以留 4 筆的空間
            for (let i = 0; i < leftovers.length; i += MAX_COMMIT_WRITES - 4) {
                const chunk = leftovers.slice(i, i + MAX_COMMIT_WRITES - 4);
                const ok = await guarded((t) => { for (const r of chunk) t.delete(`${resultsPath}/${r.id}`); t.update(jobPath, { heartbeatAt: deps.now(), leaseUntil: deps.now() + LEASE_MS }); });
                if (!ok) throw new LostOwnership();
            }
            const ok = await guarded((t) => { t.delete(jobPath); });
            if (!ok) throw new LostOwnership();
            log(`例句完成：${doneIds.size} 個句型，略過 ${skipped.length}`);
            return 'seedsDone';
        }
        if (outcome === 'quota') return pause('freeQuota');
        if (doneIds.size === startDone) return fail('這一段時間沒有任何進度（可能免費額度被限制），請稍後按「重試」');
        return relay();
    }
}
