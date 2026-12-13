// 集體萃取的背景函式（Background Function，每棒最多 15 分鐘）
// 規劃：docs/plans/batch-extract.md（擁有者 2026-12-13 核准）；流程與所有權規則見 netlify/shared/extractBatch.ts
// 只用免費模型；白名單 EXTRACT_BATCH_UIDS（沒設定時所有正式登入的帳號都能用）；寫入一律用使用者的 ID Token（不用服務帳號）
import { verifyRealUserToken } from '../shared/auth';
import { runOptimistic, listDocuments, APP_ID } from '../shared/firestoreRest';
import { callFreeModel } from '../shared/freeModels';
import { parseFreeLimits } from '../shared/freeScheduler';
import { runExtractBatchLeg, isBatchAllowed, tokenExpiresAt, parseConcurrency } from '../shared/extractBatch';
import { randomUUID } from 'node:crypto';

export const config = { background: true };

const ID_PATTERN = /^[A-Za-z0-9_-]{1,100}$/;
const DISPATCH_TIMEOUT_MS = 8_000;
/** 擁有者 D11：集體萃取每天最多用到免費額度的 70% */
const DAILY_SHARE = 0.7;

/** 只接受本專案正式站或預覽網址（不把 ID Token 送到不認得的主機） */
function isAllowedOrigin(origin: string): boolean {
    return /^https:\/\/([a-z0-9-]+--)?huanuxenglish\.netlify\.app$/.test(origin);
}

/** 交棒只送回「這個請求本身」的 origin；不在允許清單 → 不交棒（改為 paused），不退回平台網址 */
function requestOrigin(req: Request): string | null {
    try {
        const origin = new URL(req.url).origin;
        return isAllowedOrigin(origin) ? origin : null;
    } catch {
        return null;
    }
}

export default async (req: Request) => {
    // Background Function 一律回 200
    if (req.method !== 'POST') return new Response(null, { status: 200 });
    let payload: any;
    try {
        payload = await req.json();
    } catch {
        console.error('[集體萃取] 解析 JSON 失敗');
        return new Response(null, { status: 200 });
    }
    const { idToken, materialId, attempt } = payload || {};
    if (typeof idToken !== 'string' || !idToken || typeof materialId !== 'string' || !ID_PATTERN.test(materialId)
        || typeof attempt !== 'number' || !Number.isInteger(attempt)) {
        console.error('[集體萃取] 參數不符合規定');
        return new Response(null, { status: 200 });
    }
    const authResult = await verifyRealUserToken(idToken);
    if ('error' in authResult) {
        console.error('[集體萃取] 驗證失敗');
        return new Response(null, { status: 200 });
    }
    const uid = authResult.uid;
    const jobPath = `artifacts/${APP_ID}/users/${uid}/extractJobs/${materialId}`;

    if (!isBatchAllowed(uid, process.env.EXTRACT_BATCH_UIDS)) {
        console.warn('[集體萃取] 帳號不在白名單');
        await runOptimistic(idToken, async (t) => {
            const j = await t.get(jobPath);
            if (j && j.status === 'running' && j.attempt === attempt) {
                t.update(jobPath, { status: 'error', errorMessage: '這個帳號沒有開放集體萃取' }, ['leaseId', 'leaseUntil']);
            }
        }).catch(() => {});
        return new Response(null, { status: 200 });
    }

    const origin = requestOrigin(req);
    const started = Date.now();
    const outcome = await runExtractBatchLeg({
        tx: (fn) => runOptimistic(idToken, fn),
        listResults: (path) => listDocuments(idToken, path),
        callModel: (model, prompt, opts) => callFreeModel(model, prompt, opts),
        dispatchNext: async (body) => {
            if (!origin) return false;
            const ctrl = new AbortController();
            const timer = setTimeout(() => ctrl.abort(), DISPATCH_TIMEOUT_MS);
            try {
                const res = await fetch(`${origin}/.netlify/functions/extract-batch`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ ...body, idToken }),
                    signal: ctrl.signal,
                });
                return res.ok;
            } catch {
                return false;
            } finally {
                clearTimeout(timer);
            }
        },
        now: () => Date.now(),
        sleep: (ms) => new Promise(r => setTimeout(r, ms)),
        newId: () => randomUUID(),
        log: (msg) => console.log(`[集體萃取] ${msg}`),   // 只記流程，不記句子內容與 Token
    }, {
        uid, materialId, attempt, appId: APP_ID,
        tokenExpiresAt: tokenExpiresAt(idToken),
        allowAnySentence: process.env.VITE_EXTRACT_BATCH_TEST_ANY_SENTENCE === '1',
        limits: parseFreeLimits(process.env.EXTRACT_BATCH_FREE_LIMITS),
        dailyShare: DAILY_SHARE,
        concurrency: parseConcurrency(process.env.EXTRACT_BATCH_CONCURRENCY),
    }).catch((e) => {
        console.error('[集體萃取] 未預期的錯誤：', e?.name || 'Error');
        return 'error' as const;
    });
    console.log(`[集體萃取] 結果：${outcome}，${Date.now() - started}ms`);
    return new Response(null, { status: 200 });
};
