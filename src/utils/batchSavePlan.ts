// 集體萃取的可恢復存檔協定（docs/plans/batch-extract.md 第 5 節，O-3、O-10）
// 1. 分類結果先解析成「寫入計畫」存進 results/{sentenceId}.plan（續存不再呼叫 AI）
// 2. 每句一筆交易：新句型用固定 id、不存在才建立；既有句型合併成一次 arrayUnion；標 saved＋extracted
import type { PatternRelation } from '../services/gemini';

export interface BatchCandidate {
    category: string;
    text: string;
    meaningZh: string;
    learningPoint?: string;
    usageContext?: string;
    primaryCategory?: string;
    situationTags?: string[];
    seedExamples?: { en: string; zh: string }[];
}
export interface SentencePlanEntry { candidateIndex: number; relation: 'new' | 'duplicate' | 'variant' | 'synonym'; targetId?: string }
export interface SentencePlan { sentenceId: string; entries: SentencePlanEntry[] }

export class BatchSaveError extends Error {
    constructor(message: string, public sentenceId: string) {
        super(message);
        this.name = 'BatchSaveError';
    }
}

/** 新句型的固定 id：bx_{jobId}_{sentenceId}_{候選原始 index}（只留英數、底線、連字號） */
export function batchPatternId(jobId: string, sentenceId: string, candidateIndex: number): string {
    const clean = (s: string) => String(s).replace(/[^A-Za-z0-9_-]/g, '_');
    return `bx_${clean(jobId)}_${clean(sentenceId)}_${candidateIndex}`;
}

/**
 * 把一次 classifyPatterns 的結果解析成每句的寫入計畫。
 * relations 的 index 是「依句子順序攤平、只含有勾選的候選」的位置；
 * matchCandidateIndex 指向同批另一個候選 → 解析成那個候選的固定 id（它必須是「新建立」的，否則當成新的）
 */
export function resolveBatchRelations(input: {
    jobId: string;
    items: { sentenceId: string; candidates: BatchCandidate[]; selected: number[] }[];
    relations: PatternRelation[];
}): SentencePlan[] {
    const flat: { sentenceId: string; candidateIndex: number }[] = [];
    for (const it of input.items) for (const ci of it.selected) flat.push({ sentenceId: it.sentenceId, candidateIndex: ci });
    const resolved: SentencePlanEntry[] = flat.map(f => ({ candidateIndex: f.candidateIndex, relation: 'new' }));
    flat.forEach((f, i) => {
        const r = input.relations.find(x => x.index === i);
        if (!r || r.relation === 'new') return;
        if (r.matchId) { resolved[i] = { candidateIndex: f.candidateIndex, relation: r.relation, targetId: r.matchId }; return; }
        const m = r.matchCandidateIndex;
        if (typeof m === 'number' && m >= 0 && m < i && resolved[m].relation === 'new') {
            resolved[i] = { candidateIndex: f.candidateIndex, relation: r.relation, targetId: batchPatternId(input.jobId, flat[m].sentenceId, flat[m].candidateIndex) };
        }
    });
    return input.items.map(it => ({
        sentenceId: it.sentenceId,
        entries: flat.map((f, i) => ({ f, e: resolved[i] })).filter(x => x.f.sentenceId === it.sentenceId).map(x => x.e),
    }));
}

/** 以 sentenceId 把指定句子標成已萃取（不用索引、不碰其他句子） */
export function markSentencesExtracted<S extends { id?: string }>(sentences: S[], ids: Iterable<string>): S[] {
    const set = new Set(ids);
    return sentences.map(s => (s && s.id && set.has(s.id) ? { ...s, extracted: true } : s));
}

/** 交易介面（前端 Firestore 交易的最小子集；測試用假物件） */
export interface MiniTx {
    get(path: string): Promise<Record<string, any> | null>;
    create(path: string, data: Record<string, any>): void;
    update(path: string, data: Record<string, any>): void;
}

/**
 * 一句一筆交易執行寫入計畫；同一份文件在這筆交易裡只寫一次。
 * 回傳 already＝之前已存好（不寫任何東西）
 */
export async function executeSentencePlan(tx: MiniTx, ctx: {
    jobId: string;
    sentenceId: string;
    sourceMaterialId: string;
    sourceLabel: string;
    plan: SentencePlan;
    candidates: BatchCandidate[];
    paths: { pattern: (id: string) => string; material: string; result: (sentenceId: string) => string };
    arrayUnion: (...items: any[]) => any;
}): Promise<{ status: 'saved' | 'already'; created: number; duplicates: number; related: number }> {
    const { sentenceId, paths } = ctx;
    // ── 先讀 ──
    const result = await tx.get(paths.result(sentenceId));
    if (result?.saved) return { status: 'already', created: 0, duplicates: 0, related: 0 };
    const material = await tx.get(paths.material);
    if (!material) throw new BatchSaveError('找不到這份教材', sentenceId);
    const sentence = (Array.isArray(material.sentences) ? material.sentences : []).find((s: any) => s?.id === sentenceId);
    const sourceExample = sentence ? { en: String(sentence.text || '').trim(), zh: String(sentence.translation || '') } : null;

    const entries = ctx.plan.entries.filter(e => ctx.candidates[e.candidateIndex]);
    const creates = new Map<string, BatchCandidate & { related?: { id: string; type: string }[] }>();
    const skipCreate = new Set<string>();
    // new／variant／synonym 的候選都會建立新句型：先讀固定 id
    for (const e of entries.filter(x => x.relation === 'new' || ((x.relation === 'variant' || x.relation === 'synonym') && x.targetId))) {
        const id = batchPatternId(ctx.jobId, sentenceId, e.candidateIndex);
        const doc = await tx.get(ctx.paths.pattern(id));
        const c = ctx.candidates[e.candidateIndex];
        if (doc) {
            if (doc.sourceSentenceId === sentenceId && doc.text === c.text) { skipCreate.add(id); continue; }
            throw new BatchSaveError('句型編號已被其他內容使用，這句先略過', sentenceId);
        }
        creates.set(id, { ...c });
    }
    // 變體／近義的候選先不算在 creates 裡（下面加上 related 後再放入），避免被當成目標
    for (const e of entries) {
        if ((e.relation === 'variant' || e.relation === 'synonym') && e.targetId) creates.delete(batchPatternId(ctx.jobId, sentenceId, e.candidateIndex));
    }
    // 目標句型（既有或同批先前建立的）
    const targets = new Map<string, Record<string, any>>();
    for (const e of entries.filter(x => x.relation !== 'new' && x.targetId)) {
        const tid = e.targetId as string;
        if (targets.has(tid) || creates.has(tid)) continue;
        const doc = await tx.get(ctx.paths.pattern(tid));
        if (!doc) throw new BatchSaveError('要比對的句型已被刪除，這句先略過', sentenceId);
        targets.set(tid, doc);
    }

    // ── 再寫（同一份文件只寫一次） ──
    let duplicates = 0;
    let related = 0;
    const targetUpdates = new Map<string, { seed: { en: string; zh: string }[]; rel: { id: string; type: string }[] }>();
    const upd = (id: string) => {
        if (!targetUpdates.has(id)) targetUpdates.set(id, { seed: [], rel: [] });
        return targetUpdates.get(id)!;
    };
    for (const e of entries) {
        if (e.relation === 'new' || !e.targetId) continue;
        const c = ctx.candidates[e.candidateIndex];
        if (e.relation === 'duplicate') {
            duplicates++;
            const ex = sourceExample?.en ? sourceExample : c.seedExamples?.[0];
            if (!ex?.en) continue;
            const target = targets.get(e.targetId) || creates.get(e.targetId);
            const already = (target?.seedExamples || []).some((x: any) => String(x?.en || '').trim().toLowerCase() === ex.en.trim().toLowerCase());
            if (already) continue;
            if (creates.has(e.targetId)) {
                const t = creates.get(e.targetId)!;
                t.seedExamples = [...(t.seedExamples || []), { en: ex.en, zh: ex.zh || '' }];
            } else {
                upd(e.targetId).seed.push({ en: ex.en, zh: ex.zh || '' });
            }
            continue;
        }
        // variant／synonym：這個候選自己是新句型（建立時就帶 related），目標加上反向連結
        const newId = batchPatternId(ctx.jobId, sentenceId, e.candidateIndex);
        if (skipCreate.has(newId)) continue;
        creates.set(newId, { ...c, related: [{ id: e.targetId, type: e.relation }] });
        if (creates.has(e.targetId) && e.targetId !== newId) {
            const t = creates.get(e.targetId)!;
            t.related = [...(t.related || []), { id: newId, type: e.relation }];
        } else {
            upd(e.targetId).rel.push({ id: newId, type: e.relation });
        }
        related++;
    }

    for (const [id, c] of creates) {
        if (skipCreate.has(id)) continue;
        tx.create(paths.pattern(id), {
            ...c,
            id,
            sourceMaterialId: ctx.sourceMaterialId,
            sourceSentenceId: sentenceId,
            sourceLabel: ctx.sourceLabel,
            seedExamples: c.seedExamples || [],
            exampleSentences: [],
            unlockedGroups: 0,
            ...(c.related && c.related.length > 0 ? { related: c.related } : {}),
        });
    }
    for (const [id, u] of targetUpdates) {
        const data: Record<string, any> = {};
        if (u.seed.length > 0) data.seedExamples = ctx.arrayUnion(...u.seed);
        if (u.rel.length > 0) data.related = ctx.arrayUnion(...u.rel);
        if (Object.keys(data).length > 0) tx.update(paths.pattern(id), data);
    }
    tx.update(paths.material, { sentences: markSentencesExtracted(material.sentences || [], [sentenceId]) });
    tx.update(paths.result(sentenceId), { saved: true });
    return { status: 'saved', created: [...creates.keys()].filter(id => !skipCreate.has(id)).length, duplicates, related };
}
