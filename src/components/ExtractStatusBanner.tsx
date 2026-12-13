import React, { useEffect, useRef, useState } from 'react';
import { AlertCircle, CheckCircle2, Loader2, PauseCircle } from 'lucide-react';
import { jobBannerText, resumeUpdate } from '../utils/extractJobState';
import {
    deleteBatchResults, finishCleanup, resumeBatchExtract, retryFailedBatchExtract, subscribeExtractJobs, abandonBatchExtract, cancelBatchExtract,
    type ExtractJobWithId,
} from '../services/extractBatch';
import BatchExtractResultView from './BatchExtractResultView';

// 集體萃取的全域進度（docs/plans/batch-extract.md 第 5 節）
// App 打開時：可續接的工作自動續接（paused、或心跳逾時且租約過期）；abandoning 自動繼續清理
// 完成的提示一直顯示到使用者處理完

const btn = 'shrink-0 rounded-full px-2.5 py-1 text-[12px] font-medium transition-colors hover:bg-line disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-accent';
const TICK_MS = 30_000;
/** 每份教材每次打開 App 最多自動續接幾次（背景一直沒反應時改成顯示「繼續」，避免一直重複派工） */
const MAX_AUTO_RESUME = 3;

const ExtractStatusBanner: React.FC<{ uid?: string }> = ({ uid }) => {
    const [jobs, setJobs] = useState<ExtractJobWithId[]>([]);
    const [now, setNow] = useState(() => Date.now());
    const [busy, setBusy] = useState<Record<string, boolean>>({});
    const [errors, setErrors] = useState<Record<string, string>>({});
    const [viewing, setViewing] = useState<string | null>(null);
    const tried = useRef(new Set<string>());   // 每個（教材＋attempt＋狀態）只自動處理一次
    const autoCount = useRef(new Map<string, number>());

    useEffect(() => {
        if (!uid) { setJobs([]); return; }
        return subscribeExtractJobs(uid, setJobs);
    }, [uid]);
    useEffect(() => {
        const t = setInterval(() => setNow(Date.now()), TICK_MS);
        const onVisible = () => { if (document.visibilityState === 'visible') setNow(Date.now()); };
        document.addEventListener('visibilitychange', onVisible);
        return () => { clearInterval(t); document.removeEventListener('visibilitychange', onVisible); };
    }, []);

    // 背景有心跳（真的在跑）→ 自動續接的計次歸零
    const lastBeat = useRef(new Map<string, number>());
    useEffect(() => {
        for (const j of jobs) {
            const hb = Number(j.heartbeatAt) || 0;
            if (hb > (lastBeat.current.get(j.materialId) || 0)) {
                lastBeat.current.set(j.materialId, hb);
                autoCount.current.set(j.materialId, 0);
            }
        }
    }, [jobs]);

    // 自動續接與繼續清理
    useEffect(() => {
        for (const j of jobs) {
            const key = `${j.materialId}:${j.attempt}:${j.status}`;
            if (tried.current.has(key)) continue;
            if (j.status === 'abandoning') {
                tried.current.add(key);
                void deleteBatchResults(j.materialId).then(() => finishCleanup(j.materialId)).catch(() => {});
            } else if (resumeUpdate(j, now)) {
                // 正常的暫停（Token 到期、免費額度、派工失敗）不計次；只有「續接後背景一直沒有認領」（running 但沒動靜）才計次
                const stale = j.status === 'running';
                const count = autoCount.current.get(j.materialId) || 0;
                if (stale && count >= MAX_AUTO_RESUME) continue;
                tried.current.add(key);
                if (stale) autoCount.current.set(j.materialId, count + 1);
                void resumeBatchExtract(j.materialId).catch(() => {});
            }
        }
    }, [jobs, now]);

    const run = async (id: string, fn: () => Promise<unknown>) => {
        setBusy(b => ({ ...b, [id]: true }));
        setErrors(e => ({ ...e, [id]: '' }));
        try { await fn(); } catch (e: any) { setErrors(x => ({ ...x, [id]: e?.message || '操作失敗' })); }
        finally { setBusy(b => ({ ...b, [id]: false })); }
    };

    if (jobs.length === 0) return null;
    const viewingJob = jobs.find(j => j.materialId === viewing);
    return (
        <div className="shrink-0 px-4 pt-3 lg:px-8 lg:pt-6" aria-live="polite">
            <div className="mx-auto flex w-full max-w-[1200px] flex-col gap-2">
                {jobs.map(j => {
                    const id = j.materialId;
                    const isDone = j.status === 'done' && j.phase !== 'seeds';
                    const isError = j.status === 'error' || j.status === 'cancelled';
                    const isPaused = j.status === 'paused';
                    const tone = isDone ? 'bg-accent-soft text-ink' : isError ? 'bg-danger/10 text-danger' : isPaused ? 'bg-warn/10 text-warn' : 'bg-accent-soft text-ink';
                    const Icon = isDone ? CheckCircle2 : isError ? AlertCircle : isPaused ? PauseCircle : Loader2;
                    const canResume = !!resumeUpdate(j, now);
                    return (
                        <div key={id} role={isError ? 'alert' : 'status'} className={`flex flex-wrap items-center gap-x-2 gap-y-1 rounded-xl px-4 py-2 text-[13px] font-medium ${tone}`}>
                            <Icon size={15} className={`shrink-0 ${Icon === Loader2 ? 'animate-spin' : ''}`} aria-hidden="true" />
                            <span className="min-w-0 flex-1 break-words">{jobBannerText(j, now)}</span>
                            <span className="basis-full sm:hidden" aria-hidden="true" />
                            {(isDone || (isError && j.phase !== 'seeds')) && (
                                <button type="button" className={btn} onClick={() => setViewing(id)}>查看結果</button>
                            )}
                            {isError && j.phase === 'seeds' && (
                                <button type="button" className={btn} disabled={!!busy[id]} onClick={() => run(id, () => retryFailedBatchExtract(id))}>重試</button>
                            )}
                            {isError && j.phase === 'seeds' && (
                                <button type="button" className={btn} disabled={!!busy[id]} onClick={() => run(id, () => abandonBatchExtract(id))}>放棄</button>
                            )}
                            {canResume && (
                                <button type="button" className={btn} disabled={!!busy[id]} onClick={() => run(id, () => resumeBatchExtract(id))}>繼續</button>
                            )}
                            {(j.status === 'running' || j.status === 'paused') && (
                                <button type="button" className={btn} disabled={!!busy[id]} onClick={() => run(id, () => cancelBatchExtract(id))}>停止</button>
                            )}
                            {errors[id] && <span className="basis-full text-[12px] text-danger">{errors[id]}</span>}
                        </div>
                    );
                })}
            </div>
            {viewingJob && (
                <BatchExtractResultView materialId={viewingJob.materialId} job={viewingJob} onClose={() => setViewing(null)} />
            )}
        </div>
    );
};

export default ExtractStatusBanner;
