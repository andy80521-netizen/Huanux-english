import React, { useEffect, useMemo, useState } from 'react';
import { doc, getDoc } from 'firebase/firestore';
import { ChevronDown, Loader2, X } from 'lucide-react';
import { auth, db, appId } from '../firebase';
import Button from './ui/Button';
import IconButton from './ui/IconButton';
import ConfirmDialog from './ConfirmDialog';
import { abandonBatchExtract, loadBatchResults, retryFailedBatchExtract } from '../services/extractBatch';
import { saveBatchResults, type BatchResultDoc } from '../services/batchSave';
import type { ExtractJob } from '../utils/extractJobState';

// 集體萃取結果（docs/plans/batch-extract.md 第 5 節）：依句子分組、預設全勾，勾選後存入句型庫

const CATEGORY_LABEL: Record<string, string> = { structural: '結構句型', phrase: '片語', collocation: '語組', proverb: '諺語' };
const REASON_LABEL: Record<string, string> = { tooLong: '句子太長', timeout: 'AI 一直沒有回應', parse: 'AI 回傳的格式不正確', model: 'AI 呼叫失敗' };

const formatElapsed = (ms: number) => {
    const s = Math.max(0, Math.round(ms / 1000));
    const m = Math.floor(s / 60);
    return m > 0 ? `${m} 分 ${s % 60} 秒` : `${s} 秒`;
};

const BatchExtractResultView: React.FC<{ materialId: string; job: ExtractJob; onClose: () => void }> = ({ materialId, job, onClose }) => {
    const [results, setResults] = useState<BatchResultDoc[] | null>(null);
    const [sentences, setSentences] = useState<any[]>([]);
    const [selected, setSelected] = useState<Map<string, Set<number>>>(new Map());
    const [open, setOpen] = useState<Set<string>>(new Set());
    const [error, setError] = useState<string | null>(null);
    const [saving, setSaving] = useState<{ done: number; total: number } | null>(null);
    const [message, setMessage] = useState<string | null>(null);
    const [confirmAbandon, setConfirmAbandon] = useState(false);

    useEffect(() => {
        const uid = auth.currentUser?.uid;
        if (!uid || !job.jobId) return;
        let alive = true;
        (async () => {
            try {
                const [list, mat] = await Promise.all([
                    loadBatchResults(materialId, job.jobId!),
                    getDoc(doc(db, `artifacts/${appId}/users/${uid}/materials`, materialId)),
                ]);
                if (!alive) return;
                const ss: any[] = mat.exists() ? (mat.data().sentences || []) : [];
                const order = new Map(ss.map((s, i) => [s?.id, i]));
                const docs = (list as BatchResultDoc[]).sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
                setSentences(ss);
                setResults(docs);
                // 預設全勾；已單句萃取或已刪除的句子預設不勾
                const m = new Map<string, Set<number>>();
                for (const r of docs) {
                    const s = ss.find(x => x?.id === r.id);
                    const n = (r.data.patterns || []).length;
                    m.set(r.id, new Set(s && !s.deleted && !s.extracted ? Array.from({ length: n }, (_, i) => i) : []));
                }
                setSelected(m);
            } catch (e: any) {
                if (alive) setError(e?.message || '讀取結果失敗');
            }
        })();
        return () => { alive = false; };
    }, [materialId, job.jobId]);

    const ok = useMemo(() => (results || []).filter(r => r.data.state === 'ok' && !r.data.saved), [results]);
    const failed = useMemo(() => (results || []).filter(r => r.data.state === 'failed'), [results]);
    const totalChecked = ok.reduce((a, r) => a + (selected.get(r.id)?.size || 0), 0);
    const [confirmEmpty, setConfirmEmpty] = useState(false);
    const canRetry = failed.length > 0 || job.status === 'error' || job.status === 'cancelled';
    const sentenceOf = (id: string) => sentences.find(s => s?.id === id);

    const toggle = (sid: string, i: number) => setSelected(prev => {
        const next = new Map<string, Set<number>>(prev);
        const set = new Set(next.get(sid) || []);
        if (set.has(i)) set.delete(i); else set.add(i);
        next.set(sid, set);
        return next;
    });
    const setAll = (on: boolean) => setSelected(() => {
        const next = new Map<string, Set<number>>();
        for (const r of ok) next.set(r.id, new Set(on ? (r.data.patterns || []).map((_, i) => i) : []));
        return next;
    });

    const handleSave = async () => {
        if (!results) return;
        setError(null);
        setSaving({ done: 0, total: ok.length });
        try {
            const selections: Record<string, number[]> = {};
            for (const [k, v] of selected) selections[k] = [...v].sort((a, b) => a - b);
            const r = await saveBatchResults({ materialId, job, results, selections, onProgress: (done, total) => setSaving({ done, total }) });
            if (r.failed.length > 0) {
                setError(`有 ${r.failed.length} 句沒存成功：${r.failed[0].message}。可以再按一次「存入」，已存好的句子會略過`);
                setResults(prev => (prev || []).map(x => (r.failed.some(f => f.sentenceId === x.id) ? x : { ...x, data: { ...x.data, saved: x.data.state === 'ok' ? true : x.data.saved } })));
            } else {
                setMessage(`已存入：新增 ${r.created} 個句型（重複 ${r.duplicates}、相關 ${r.related}）。示範例句會在背景產生`);
                setTimeout(onClose, 2500);
            }
        } catch (e: any) {
            setError(e?.message || '存檔失敗');
        } finally {
            setSaving(null);
        }
    };

    const handleRetry = async () => {
        setError(null);
        const started = await retryFailedBatchExtract(materialId).catch(() => false);
        if (started) onClose(); else setError('無法重新開始，請稍後再試');
    };

    const handleAbandon = async () => {
        setConfirmAbandon(false);
        try {
            await abandonBatchExtract(materialId);
            onClose();
        } catch (e: any) {
            setError(e?.message || '放棄失敗，請再試一次');
        }
    };

    const calls = job.modelCalls ? Object.entries(job.modelCalls).map(([k, v]) => `${k} ${v}`).join('、') : '';

    return (
        <div className="fixed inset-0 z-90 flex flex-col bg-ground" role="dialog" aria-modal="true" aria-labelledby="batch-result-title">
            <header className="flex items-center justify-between gap-3 border-b border-line px-5 pb-4 pt-[max(1rem,env(safe-area-inset-top))]">
                <div className="min-w-0">
                    <h2 id="batch-result-title" className="text-lg font-semibold text-ink">集體萃取結果</h2>
                    <p className="mt-0.5 text-[12px] text-muted">
                        {job.materialTitle ? `〈${job.materialTitle}〉 ` : ''}
                        {typeof job.elapsedMs === 'number' ? `花費 ${formatElapsed(job.elapsedMs)}` : ''}
                        {calls ? `・模型呼叫 ${calls}` : ''}
                    </p>
                </div>
                <IconButton aria-label="關閉" onClick={onClose} disabled={!!saving}><X size={20} aria-hidden="true" /></IconButton>
            </header>

            <div className="flex-1 overflow-y-auto px-5 py-4">
                {!results && !error && (
                    <div className="flex items-center justify-center py-16 text-muted" role="status"><Loader2 className="mr-2 animate-spin" size={18} aria-hidden="true" />讀取中…</div>
                )}
                {results && (
                    <>
                        <div className="mb-3 flex items-center justify-between gap-2">
                            <p className="text-[13px] text-muted">{ok.length} 句有結果，已勾選 {totalChecked} 個句型</p>
                            <div className="flex gap-2">
                                <Button size="sm" variant="ghost" onClick={() => setAll(true)}>全選</Button>
                                <Button size="sm" variant="ghost" onClick={() => setAll(false)}>全不選</Button>
                            </div>
                        </div>
                        <ul className="flex flex-col gap-2">
                            {ok.map(r => {
                                const s = sentenceOf(r.id);
                                const pats = r.data.patterns || [];
                                const set = selected.get(r.id) || new Set<number>();
                                const isOpen = open.has(r.id);
                                return (
                                    <li key={r.id} className="rounded-2xl border border-line bg-surface">
                                        <button
                                            type="button"
                                            className="flex w-full items-start justify-between gap-3 px-4 py-3 text-left"
                                            aria-expanded={isOpen}
                                            onClick={() => setOpen(prev => { const n = new Set(prev); if (n.has(r.id)) n.delete(r.id); else n.add(r.id); return n; })}
                                        >
                                            <span className="min-w-0">
                                                <span lang="en" className="block font-reading text-[15px] leading-snug text-ink break-words">{s?.text || r.id}</span>
                                                <span className="mt-1 block text-[12px] text-muted">
                                                    {pats.length === 0 ? '沒有值得萃取的句型' : `${set.size}/${pats.length} 個已勾選`}
                                                    {s?.extracted ? '・已單句萃取過' : ''}{s?.deleted ? '・句子已刪除' : ''}
                                                </span>
                                            </span>
                                            <ChevronDown size={18} className={`mt-1 shrink-0 text-muted transition-transform ${isOpen ? 'rotate-180' : ''}`} aria-hidden="true" />
                                        </button>
                                        {isOpen && pats.length > 0 && (
                                            <ul className="border-t border-line px-4 py-2">
                                                {pats.map((p, i) => (
                                                    <li key={i} className="py-2">
                                                        <label className="flex items-start gap-3">
                                                            <input type="checkbox" className="mt-1 size-4 accent-[var(--color-accent)]" checked={set.has(i)} onChange={() => toggle(r.id, i)} />
                                                            <span className="min-w-0">
                                                                <span className="text-[11px] text-muted">{CATEGORY_LABEL[p.category] || p.category}</span>
                                                                <span lang="en" className="block font-reading text-[15px] text-ink break-words">{p.text}</span>
                                                                <span className="block text-[13px] text-muted">{p.meaningZh}</span>
                                                                {p.learningPoint && <span className="mt-0.5 block text-[12px] text-muted">重點：{p.learningPoint}</span>}
                                                            </span>
                                                        </label>
                                                    </li>
                                                ))}
                                            </ul>
                                        )}
                                    </li>
                                );
                            })}
                        </ul>
                        {failed.length > 0 && (
                            <section className="mt-6" aria-labelledby="batch-failed-h">
                                <h3 id="batch-failed-h" className="mb-2 text-[13px] font-medium text-muted">沒有完成的句子（{failed.length}）</h3>
                                <ul className="flex flex-col gap-1.5">
                                    {failed.map(r => (
                                        <li key={r.id} className="rounded-xl border border-line px-3 py-2 text-[13px]">
                                            <span lang="en" className="block text-ink break-words">{sentenceOf(r.id)?.text || r.id}</span>
                                            <span className="text-muted">{REASON_LABEL[String(r.data.reason)] || '失敗'}</span>
                                        </li>
                                    ))}
                                </ul>
                                <Button size="sm" variant="secondary" className="mt-3" onClick={handleRetry}>重試失敗的句子</Button>
                            </section>
                        )}
                        {failed.length === 0 && canRetry && (
                            <div className="mt-6">
                                <p className="mb-2 text-[13px] text-muted">{job.errorMessage || (job.status === 'cancelled' ? '集體萃取已停止，還沒處理的句子可以接著做' : '')}</p>
                                <Button size="sm" variant="secondary" onClick={handleRetry}>重試</Button>
                            </div>
                        )}
                    </>
                )}
                {error && <p className="mt-4 rounded-xl bg-danger/10 px-3 py-2 text-[13px] text-danger" role="alert">{error}</p>}
                {message && <p className="mt-4 rounded-xl bg-accent-soft px-3 py-2 text-[13px] text-ink" role="status">{message}</p>}
            </div>

            <footer className="flex items-center justify-between gap-3 border-t border-line px-5 py-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
                <Button variant="ghost" onClick={() => setConfirmAbandon(true)} disabled={!!saving}>放棄</Button>
                <Button
                    onClick={() => (totalChecked === 0 ? setConfirmEmpty(true) : handleSave())}
                    disabled={!results || !!saving || ok.length === 0}
                    icon={saving ? <Loader2 size={16} className="animate-spin" aria-hidden="true" /> : undefined}
                >
                    {saving ? `存入中 ${saving.done}/${saving.total}` : `存入（${totalChecked} 個句型）`}
                </Button>
            </footer>

            <ConfirmDialog
                isOpen={confirmEmpty}
                title="沒有勾選任何句型"
                message="這些句子會標成「已萃取」，下次集體萃取不會再處理。確定要存入嗎？"
                confirmText="存入"
                onConfirm={() => { setConfirmEmpty(false); void handleSave(); }}
                onCancel={() => setConfirmEmpty(false)}
            />

            <ConfirmDialog
                isOpen={confirmAbandon}
                title="放棄這次的集體萃取？"
                message="結果會刪除，句子不會標記成已萃取，之後可以再集體萃取一次。"
                confirmText="放棄"
                onConfirm={handleAbandon}
                onCancel={() => setConfirmAbandon(false)}
            />
        </div>
    );
};

export default BatchExtractResultView;
