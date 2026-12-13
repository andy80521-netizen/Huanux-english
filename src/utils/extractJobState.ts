// 集體萃取工作文件的狀態轉換（docs/plans/batch-extract.md 第 1 節；純函式，前端交易內使用）
// 開新一批／續接／重試失敗句／進入例句階段／停止／放棄

export const HEARTBEAT_STALE_MS = 180_000;
const LEASE_FIELDS = ['leaseId', 'leaseUntil'];

export interface ExtractJob {
    jobId?: string;
    status?: 'running' | 'paused' | 'done' | 'error' | 'cancelled' | 'abandoning';
    phase?: 'extract' | 'seeds';
    runMode?: 'resume' | 'retryFailed';
    attempt?: number;
    level?: string;
    materialTitle?: string;
    done?: number;
    failed?: number;
    total?: number;
    heartbeatAt?: number;
    leaseUntil?: number;
    pauseReason?: 'freeQuota' | 'token' | 'dispatch';
    resumeAfter?: number;
    requestedAt?: number;
    elapsedMs?: number;
    errorMessage?: string;
    seedQueue?: string[];
    seedDone?: number;
    seedDoneIds?: string[];
    seedSkipped?: string[];
    modelCalls?: Record<string, number>;
}
export interface JobUpdate { update: Record<string, any>; deleteFields: string[] }

export function canStartNew(job: ExtractJob | null | undefined): boolean {
    return !job;
}

export function newJobData(p: { jobId: string; level: string; materialTitle: string; now: number }): Record<string, any> {
    return {
        jobId: p.jobId, status: 'running', phase: 'extract', runMode: 'resume', attempt: 1, level: p.level,
        materialTitle: p.materialTitle.slice(0, 200), done: 0, failed: 0, createdAt: p.now, requestedAt: p.now,
    };
}

const next = (job: ExtractJob) => (Number(job.attempt) || 0) + 1;

/** 續接：paused（freeQuota 要等到 resumeAfter 之後），或心跳逾時且租約已過期的 running；保留 jobId、phase、runMode */
export function resumeUpdate(job: ExtractJob | null | undefined, now: number): JobUpdate | null {
    if (!job) return null;
    const pausedOk = job.status === 'paused' && !(job.pauseReason === 'freeQuota' && typeof job.resumeAfter === 'number' && now < job.resumeAfter);
    // 最後動靜＝心跳或最近一次開始／續接的時間（續接後在背景函式認領前，不會被立刻判斷成逾時而一直重複續接）
    const lastSign = Math.max(Number(job.heartbeatAt) || 0, Number(job.requestedAt) || 0);
    const staleOk = job.status === 'running'
        && lastSign > 0 && now - lastSign > HEARTBEAT_STALE_MS
        && !(typeof job.leaseUntil === 'number' && job.leaseUntil > now);
    if (!pausedOk && !staleOk) return null;
    return { update: { attempt: next(job), status: 'running', requestedAt: now }, deleteFields: [...LEASE_FIELDS, 'pauseReason', 'resumeAfter', 'errorMessage'] };
}

/** 重試失敗句（使用者按）：done／error／cancelled；萃取階段改 retryFailed；例句階段＝繼續例句；不改 jobId */
export function retryFailedUpdate(job: ExtractJob | null | undefined, now: number): JobUpdate | null {
    if (!job || !['done', 'error', 'cancelled'].includes(String(job.status))) return null;
    const update: Record<string, any> = { attempt: next(job), status: 'running', requestedAt: now };
    if (job.phase !== 'seeds') update.runMode = 'retryFailed';
    // retryBase：新的一輪重試由背景函式重新記錄起點
    return { update, deleteFields: [...LEASE_FIELDS, 'pauseReason', 'resumeAfter', 'errorMessage', 'retryBase'] };
}

/** 存檔完成後進入例句階段：先寫 seedQueue 並切換階段（之後才刪 results，O-D） */
export function seedsPhaseUpdate(job: ExtractJob, seedQueue: string[], now: number): JobUpdate {
    return {
        update: { phase: 'seeds', status: 'running', attempt: next(job), seedQueue, seedDoneIds: [], seedDone: 0, requestedAt: now },
        deleteFields: [...LEASE_FIELDS, 'pauseReason', 'resumeAfter', 'errorMessage'],
    };
}

/** 停止：執行中或暫停中 → cancelled */
export function cancelUpdate(job: ExtractJob | null | undefined): JobUpdate | null {
    if (!job || !['running', 'paused'].includes(String(job.status))) return null;
    return { update: { status: 'cancelled' }, deleteFields: [...LEASE_FIELDS] };
}

/** 放棄：先改 abandoning（開工一律拒絕），之後先刪 results、最後刪工作文件 */
export function abandonUpdate(_job: ExtractJob | null | undefined): JobUpdate {
    return { update: { status: 'abandoning' }, deleteFields: [...LEASE_FIELDS] };
}

export function shouldAutoResume(job: ExtractJob | null | undefined, now: number): boolean {
    return !!resumeUpdate(job, now);
}

const formatElapsed = (ms: number) => {
    const s = Math.max(0, Math.round(ms / 1000));
    const m = Math.floor(s / 60);
    return m > 0 ? `${m} 分 ${s % 60} 秒` : `${s} 秒`;
};
const sydneyTime = (ms: number) => new Intl.DateTimeFormat('zh-TW', { timeZone: 'Australia/Sydney', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(ms));

/** 全域橫幅文字 */
export function jobBannerText(job: ExtractJob, now: number): string {
    const title = `〈${job.materialTitle || '教材'}〉`;
    if (job.status === 'abandoning') return `正在清理${title}的集體萃取`;
    if (job.status === 'paused' && job.pauseReason === 'freeQuota') {
        const when = typeof job.resumeAfter === 'number' ? sydneyTime(job.resumeAfter) : '明天';
        return `${title}免費額度用完，${when} 後打開 App 會自動繼續`;
    }
    if (job.phase === 'seeds') {
        const total = job.seedQueue?.length || 0;
        if (job.status === 'error') return `${title}示範例句產生失敗：${job.errorMessage || ''}`;
        if (job.status === 'paused') return `${title}示範例句產生暫停，打開 App 會自動繼續`;
        return `示範例句產生中 ${job.seedDone || 0}/${total}：${title}`;
    }
    if (job.status === 'done') return `${title}集體萃取完成（${formatElapsed(job.elapsedMs || 0)}），查看結果`;
    if (job.status === 'error') return `${title}集體萃取失敗：${job.errorMessage || ''}`;
    if (job.status === 'cancelled') return `${title}集體萃取已停止`;
    if (job.status === 'paused') return `${title}集體萃取暫停，打開 App 會自動繼續`;
    const done = (job.done || 0) + (job.failed || 0);
    return `集體萃取中：${title}${done}/${job.total ?? '…'}`;
}
