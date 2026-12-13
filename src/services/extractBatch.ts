// 集體萃取：前端開工、續接、重試、停止、放棄與監聽（docs/plans/batch-extract.md 第 1、2、5 節）
import {
    collection, deleteField, doc, getDocs, onSnapshot, query, runTransaction, where, writeBatch,
} from 'firebase/firestore';
import { useEffect, useState } from 'react';
import { auth, db, appId } from '../firebase';
import {
    abandonUpdate, cancelUpdate, canStartNew, newJobData, resumeUpdate, retryFailedUpdate,
    type ExtractJob, type JobUpdate,
} from '../utils/extractJobState';

const DISPATCH_WAIT_MS = 10_000;
const DELETE_BATCH = 100;

const uidOrThrow = () => {
    const uid = auth.currentUser?.uid;
    if (!uid) throw new Error('請先登入');
    return uid;
};
export const extractJobPath = (uid: string, materialId: string) => `artifacts/${appId}/users/${uid}/extractJobs/${materialId}`;
const jobRef = (uid: string, materialId: string) => doc(db, extractJobPath(uid, materialId));
const resultsCol = (uid: string, materialId: string) => collection(db, `${extractJobPath(uid, materialId)}/results`);

export interface ExtractJobWithId extends ExtractJob { materialId: string }

const toFirestore = (u: JobUpdate) => {
    const data: Record<string, any> = { ...u.update };
    for (const f of u.deleteFields) data[f] = deleteField();
    return data;
};

/** 呼叫背景函式（換新 Token），最多等 10 秒的 202；失敗時把工作改成 error */
export async function dispatchExtractBatch(materialId: string, attempt: number): Promise<boolean> {
    const user = auth.currentUser;
    if (!user) return false;
    const idToken = await user.getIdToken(true);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), DISPATCH_WAIT_MS);
    let ok = false;
    try {
        const res = await fetch('/.netlify/functions/extract-batch', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ idToken, materialId, attempt }),
            signal: ctrl.signal,
        });
        ok = res.ok;
    } catch {
        ok = false;
    } finally {
        clearTimeout(timer);
    }
    if (!ok) {
        const ref = jobRef(user.uid, materialId);
        await runTransaction(db, async (tx) => {
            const snap = await tx.get(ref);
            const j = snap.data() as ExtractJob | undefined;
            if (j && j.status === 'running' && j.attempt === attempt && !(j as any).leaseId) {
                tx.update(ref, { status: 'error', errorMessage: '無法啟動背景處理，請檢查網路後按「重試」' });
            }
        }).catch(() => {});
    }
    return ok;
}

const newJobId = () => (globalThis.crypto?.randomUUID?.() || `${Date.now()}_${Math.random().toString(36).slice(2)}`).replace(/-/g, '');

/** 開新一批：只在沒有工作文件時（還有上次的結果或清理中 → 拒絕） */
export async function startBatchExtract(materialId: string, materialTitle: string, level: string): Promise<void> {
    const uid = uidOrThrow();
    const ref = jobRef(uid, materialId);
    await runTransaction(db, async (tx) => {
        const snap = await tx.get(ref);
        if (!canStartNew(snap.exists() ? (snap.data() as ExtractJob) : null)) throw new Error('上次的集體萃取還沒處理完');
        tx.set(ref, newJobData({ jobId: newJobId(), level, materialTitle, now: Date.now() }));
    });
    await dispatchExtractBatch(materialId, 1);
}

async function transition(materialId: string, make: (job: ExtractJob) => JobUpdate | null): Promise<number | null> {
    const uid = uidOrThrow();
    const ref = jobRef(uid, materialId);
    return runTransaction(db, async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists()) return null;
        const u = make(snap.data() as ExtractJob);
        if (!u) return null;
        tx.update(ref, toFirestore(u));
        return typeof u.update.attempt === 'number' ? u.update.attempt : null;
    });
}

/** 續接（paused、或心跳逾時且租約過期）；成功開始回 true */
export async function resumeBatchExtract(materialId: string): Promise<boolean> {
    const attempt = await transition(materialId, (j) => resumeUpdate(j, Date.now()));
    if (attempt === null) return false;
    return dispatchExtractBatch(materialId, attempt);
}

/** 重試失敗的句子（萃取階段）／繼續例句（例句階段） */
export async function retryFailedBatchExtract(materialId: string): Promise<boolean> {
    const attempt = await transition(materialId, (j) => retryFailedUpdate(j, Date.now()));
    if (attempt === null) return false;
    return dispatchExtractBatch(materialId, attempt);
}

export async function cancelBatchExtract(materialId: string): Promise<void> {
    await transition(materialId, (j) => cancelUpdate(j));
}

/** 先刪 results（每批最多 100 筆），最後刪工作文件 */
export async function deleteBatchResults(materialId: string): Promise<void> {
    const uid = uidOrThrow();
    const snap = await getDocs(resultsCol(uid, materialId));
    for (let i = 0; i < snap.docs.length; i += DELETE_BATCH) {
        const b = writeBatch(db);
        for (const d of snap.docs.slice(i, i + DELETE_BATCH)) b.delete(d.ref);
        await b.commit();
    }
}

/** 放棄：先改 abandoning（開工一律拒絕）→ 刪 results → 刪工作文件；中斷時由 ExtractStatusBanner 接著刪 */
export async function abandonBatchExtract(materialId: string): Promise<void> {
    const uid = uidOrThrow();
    const ref = jobRef(uid, materialId);
    const exists = await runTransaction(db, async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists()) return false;
        tx.update(ref, toFirestore(abandonUpdate(snap.data() as ExtractJob)));
        return true;
    });
    await deleteBatchResults(materialId);
    if (exists) await finishCleanup(materialId);
}

/** 清理的最後一步：刪工作文件（只在 abandoning 時；避免刪掉別人剛開的新一批） */
export async function finishCleanup(materialId: string): Promise<void> {
    const uid = uidOrThrow();
    const ref = jobRef(uid, materialId);
    await runTransaction(db, async (tx) => {
        const snap = await tx.get(ref);
        if (snap.exists() && (snap.data() as ExtractJob).status === 'abandoning') tx.delete(ref);
    });
}

/** 監聽這個使用者所有集體萃取工作 */
export function subscribeExtractJobs(uid: string, cb: (jobs: ExtractJobWithId[]) => void): () => void {
    return onSnapshot(collection(db, `artifacts/${appId}/users/${uid}/extractJobs`), (snap) => {
        cb(snap.docs.map(d => ({ ...(d.data() as ExtractJob), materialId: d.id })));
    }, (err) => console.error('[監聽來源:extractJobs]', err));
}

/** 監聽單一教材的工作 */
export function subscribeExtractJob(uid: string, materialId: string, cb: (job: ExtractJob | null) => void): () => void {
    return onSnapshot(jobRef(uid, materialId), (snap) => cb(snap.exists() ? (snap.data() as ExtractJob) : null),
        (err) => console.error('[監聽來源:extractJob]', err));
}

/** 讀這一批的結果（依 jobId，一次讀取） */
export async function loadBatchResults(materialId: string, jobId: string): Promise<{ id: string; data: Record<string, any> }[]> {
    const uid = uidOrThrow();
    const snap = await getDocs(query(resultsCol(uid, materialId), where('jobId', '==', jobId)));
    return snap.docs.map(d => ({ id: d.id, data: d.data() }));
}

/** 句型詳情／練習畫面用：哪些句型正在等背景產生示範例句 */
export function useSeedQueue(): Set<string> {
    const [ids, setIds] = useState<Set<string>>(new Set());
    useEffect(() => {
        const uid = auth.currentUser?.uid;
        if (!uid) return;
        return subscribeExtractJobs(uid, (jobs) => {
            const s = new Set<string>();
            for (const j of jobs) {
                if (j.phase !== 'seeds') continue;
                const done = new Set(j.seedDoneIds || []);
                for (const id of j.seedQueue || []) if (!done.has(id)) s.add(id);
            }
            setIds(s);
        });
    }, []);
    return ids;
}
