// 集體萃取結果的存檔（docs/plans/batch-extract.md 第 5 節；可恢復存檔協定 O-3、O-10）
// 1. 去重：篩選既有句型（selectExistingForClassify），每批約 10 句的候選呼叫 classifyPatterns；分類失敗 → 停止並提示
// 2. 每句的寫入計畫先存進 results/{sentenceId}.plan（續存不再呼叫 AI）
// 3. 一句接一句，每句一筆交易（executeSentencePlan）
// 4. 全部存完 → 先切到例句階段（寫 seedQueue）→ 呼叫背景函式 → 再刪 results
import { arrayUnion, collection, doc, getDoc, getDocs, runTransaction, updateDoc } from 'firebase/firestore';
import { auth, db, appId } from '../firebase';
import { classifyPatterns, type PatternRelation } from './gemini';
import { selectExistingForClassify, CLASSIFY_SENTENCES_PER_BATCH, type ExistingLite } from '../utils/selectExistingForClassify';
import {
    batchPatternId, executeSentencePlan, resolveBatchRelations, BatchSaveError,
    type BatchCandidate, type MiniTx, type SentencePlan,
} from '../utils/batchSavePlan';
import { seedsPhaseUpdate, abandonUpdate, type ExtractJob } from '../utils/extractJobState';
import { deleteBatchResults, dispatchExtractBatch, extractJobPath, finishCleanup } from './extractBatch';
import { deleteField } from 'firebase/firestore';

const KNOWN = ['structural', 'phrase', 'collocation', 'proverb'];
const known = (c: unknown) => (typeof c === 'string' && KNOWN.includes(c) ? { category: c } : {});

export interface BatchResultDoc {
    id: string;   // sentenceId
    data: { jobId: string; state: 'ok' | 'failed'; patterns?: BatchCandidate[]; plan?: SentencePlan; saved?: boolean; reason?: string };
}
export interface BatchSaveSummary { saved: number; created: number; duplicates: number; related: number; failed: { sentenceId: string; message: string }[]; finished: boolean }

/** 合併多次 classifyPatterns（同一批候選、不同的既有清單）：有對到既有句型的優先 */
function mergeRelations(lists: PatternRelation[][], count: number): PatternRelation[] {
    const out: PatternRelation[] = Array.from({ length: count }, (_, i) => ({ index: i, relation: 'new' }));
    for (const list of lists) {
        for (const r of list || []) {
            if (typeof r?.index !== 'number' || r.index < 0 || r.index >= count || r.relation === 'new') continue;
            const cur = out[r.index];
            if (cur.relation === 'new' || (!cur.matchId && r.matchId)) out[r.index] = r;
        }
    }
    return out;
}

export async function saveBatchResults(p: {
    materialId: string;
    job: ExtractJob;
    results: BatchResultDoc[];
    /** 每句勾選的候選 index；沒給 → 全選 */
    selections: Record<string, number[]>;
    onProgress?: (done: number, total: number) => void;
}): Promise<BatchSaveSummary> {
    const uid = auth.currentUser?.uid;
    if (!uid) throw new Error('請先登入');
    const jobId = String(p.job.jobId || '');
    const base = `artifacts/${appId}/users/${uid}`;
    const materialPath = `${base}/materials/${p.materialId}`;
    const resultPath = (sid: string) => `${extractJobPath(uid, p.materialId)}/results/${sid}`;
    const patternPath = (id: string) => `${base}/languagePatterns/${id}`;

    const materialSnap = await getDoc(doc(db, materialPath));
    if (!materialSnap.exists()) throw new Error('找不到這份教材');
    const sentences: any[] = materialSnap.data().sentences || [];
    const byId = new Map(sentences.map(s => [s?.id, s]));

    // 這次要存的：成功、還沒存、句子還在
    const items = p.results
        .filter(r => r.data.jobId === jobId && r.data.state === 'ok' && !r.data.saved)
        .filter(r => { const s = byId.get(r.id); return s && !s.deleted; })
        .sort((a, b) => sentences.findIndex(s => s?.id === a.id) - sentences.findIndex(s => s?.id === b.id));
    const selectedOf = (r: BatchResultDoc) => {
        const n = (r.data.patterns || []).length;
        const sel = p.selections[r.id];
        return (sel ?? Array.from({ length: n }, (_, i) => i)).filter(i => i >= 0 && i < n);
    };

    // 1～2. 還沒有寫入計畫的句子：分批去重、存計畫
    const needPlan = items.filter(r => !r.data.plan);
    if (needPlan.length > 0) {
        const snap = await getDocs(collection(db, `${base}/languagePatterns`));
        const existing: ExistingLite[] = snap.docs.map(d => {
            const x = d.data() as any;
            return { id: d.id, text: String(x.text || '').slice(0, 300), meaningZh: String(x.meaningZh || '').slice(0, 500), category: x.category, primaryCategory: x.primaryCategory };
        });
        // 之前幾次「存入」已排好計畫、但還沒寫進句型庫的新句型，也要當成既有句型比對
        const existingIds = new Set(existing.map(e => e.id));
        const willSave = new Set(items.map(r => r.id));   // 句子已刪除的不會存，它的計畫也不算
        for (const r of p.results) {
            if (r.data.jobId !== jobId || !r.data.plan || r.data.saved || !willSave.has(r.id)) continue;
            for (const e of r.data.plan.entries) {
                if (e.relation === 'duplicate') continue;
                const id = batchPatternId(jobId, r.id, e.candidateIndex);
                const c = (r.data.patterns || [])[e.candidateIndex];
                if (!c || existingIds.has(id)) continue;
                existingIds.add(id);
                existing.push({ id, text: String(c.text || '').slice(0, 300), meaningZh: String(c.meaningZh || '').slice(0, 500), category: c.category, primaryCategory: c.primaryCategory });
            }
        }
        for (let i = 0; i < needPlan.length; i += CLASSIFY_SENTENCES_PER_BATCH) {
            const group = needPlan.slice(i, i + CLASSIFY_SENTENCES_PER_BATCH).map(r => ({ sentenceId: r.id, candidates: r.data.patterns || [], selected: selectedOf(r) }));
            const flat = group.flatMap(g => g.selected.map(ci => g.candidates[ci]));
            let relations: PatternRelation[] = [];
            if (flat.length > 0) {
                const cands = flat.map(c => ({ text: String(c.text || '').slice(0, 300), meaningZh: String(c.meaningZh || '').slice(0, 500), ...known(c.category) }));
                const calls = selectExistingForClassify(cands.map((c, k) => ({ ...c, primaryCategory: flat[k].primaryCategory })), existing);
                const lists: PatternRelation[][] = [];
                for (const ex of calls) {
                    try {
                        lists.push(await classifyPatterns(cands, ex.map(e => ({ id: e.id, text: e.text, meaningZh: e.meaningZh, ...known(e.category) }))));
                    } catch (err: any) {
                        throw new Error(`比對句型庫失敗，這次先不存檔（${err?.message || '請稍後再試'}）`);
                    }
                }
                relations = mergeRelations(lists, flat.length);
            }
            const plans = resolveBatchRelations({ jobId, items: group, relations });
            for (const plan of plans) {
                await updateDoc(doc(db, resultPath(plan.sentenceId)), { plan });
                const r = needPlan.find(x => x.id === plan.sentenceId);
                if (r) r.data.plan = plan;
                // 之後的批次把這批新句型當成既有句型比對
                const g = group.find(x => x.sentenceId === plan.sentenceId)!;
                for (const e of plan.entries) {
                    if (e.relation === 'duplicate') continue;
                    const c = g.candidates[e.candidateIndex];
                    existing.push({ id: batchPatternId(jobId, plan.sentenceId, e.candidateIndex), text: c.text, meaningZh: c.meaningZh, category: c.category, primaryCategory: c.primaryCategory });
                }
            }
        }
    }

    // 3. 一句接一句，每句一筆交易
    const summary: BatchSaveSummary = { saved: 0, created: 0, duplicates: 0, related: 0, failed: [], finished: false };
    const seedQueue: string[] = [];
    let n = 0;
    for (const r of items) {
        const plan = r.data.plan as SentencePlan;
        const s = byId.get(r.id);
        try {
            const out = await runTransaction(db, async (tx) => {
                const mini: MiniTx = {
                    get: async (path) => { const d = await tx.get(doc(db, path)); return d.exists() ? (d.data() as Record<string, any>) : null; },
                    create: (path, data) => { tx.set(doc(db, path), data); },
                    update: (path, data) => { tx.update(doc(db, path), data); },
                };
                return executeSentencePlan(mini, {
                    jobId, sentenceId: r.id, sourceMaterialId: p.materialId,
                    sourceLabel: String(s?.text || '').substring(0, 20) + (String(s?.text || '').length > 20 ? '...' : ''),
                    plan, candidates: r.data.patterns || [],
                    paths: { pattern: patternPath, material: materialPath, result: resultPath },
                    arrayUnion,
                });
            });
            if (out.status === 'saved') {
                summary.saved++;
                summary.created += out.created;
                summary.duplicates += out.duplicates;
                summary.related += out.related;
            }
        } catch (err: any) {
            summary.failed.push({ sentenceId: r.id, message: err instanceof BatchSaveError ? err.message : (err?.message || '存檔失敗') });
        }
        n++;
        p.onProgress?.(n, items.length);
    }

    // 4. 全部存完（沒有失敗）→ 先切到例句階段，再刪 results
    if (summary.failed.length === 0) {
        // 例句佇列：這一批所有存好的句子（含之前幾次「存入」已存好的）建立的新句型
        for (const r of p.results) {
            if (r.data.jobId !== jobId || r.data.state !== 'ok' || !r.data.plan) continue;
            for (const e of r.data.plan.entries) if (e.relation !== 'duplicate') seedQueue.push(batchPatternId(jobId, r.id, e.candidateIndex));
        }
        const ref = doc(db, extractJobPath(uid, p.materialId));
        const queue = [...new Set(seedQueue)];
        const attempt = await runTransaction(db, async (tx) => {
            const snap = await tx.get(ref);
            if (!snap.exists()) return null;
            const u = queue.length > 0 ? seedsPhaseUpdate(snap.data() as ExtractJob, queue, Date.now()) : abandonUpdate(snap.data() as ExtractJob);
            const data: Record<string, any> = { ...u.update };
            for (const f of u.deleteFields) data[f] = deleteField();
            tx.update(ref, data);
            return typeof u.update.attempt === 'number' ? u.update.attempt : null;
        });
        if (attempt !== null) await dispatchExtractBatch(p.materialId, attempt);
        await deleteBatchResults(p.materialId);
        if (queue.length === 0) await finishCleanup(p.materialId);
        summary.finished = true;
    }
    return summary;
}
