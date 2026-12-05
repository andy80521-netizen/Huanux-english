import React, { useState, useEffect, useMemo, useRef } from 'react';
import { collection, onSnapshot } from 'firebase/firestore';
import { auth, db, appId } from '../firebase';
import { LanguagePattern, PatternExampleSentence } from '../types';
import { isSydneyDateReached, getSydneyDateString } from '../utils/sydneyTime';
import PatternPracticeSessionView, { AutoReviewEvent } from './PatternPracticeSessionView';
import { Sparkles, ShieldCheck, Loader2, AlertCircle, ChevronRight, CircleSlash, Play, Shuffle } from 'lucide-react';
import Button from './ui/Button';
import { groupMasteryBars, GroupMasteryBar } from '../utils/groupMastery';
import { sessionHighlights } from '../utils/sessionHighlights';
import BadgeSeal from './ui/BadgeSeal';
import { prefetchSpeech, prefetchSentenceSpeech } from '../services/speech';
import { needsMaintenanceInit, initMaintenance, isMaintenanceDue, pickMaintenanceSentences, applyMaintenanceResult, MaintenanceOutcome, MAINTENANCE_SIZE, MAINTENANCE_PASS_COUNT } from '../services/maintenance';
import { buildAutoReviewQueue, createAutoReview, createCueRequests, maintenanceSettlement, AutoReview, AutoReviewItem, AutoReviewOrder, AutoReviewStopReason, AutoReviewView } from '../utils/autoReview';
import { generateAndSavePracticeCue } from '../services/practicePrompts';
import { needsNewCue, PracticeCue } from '../utils/practiceCue';

interface ReviewItem {
    pattern: LanguagePattern;
    sentence: PatternExampleSentence;
}

interface ReviewGroup {
    key: string;
    pattern: LanguagePattern;
    groupIndex: number;
    items: ReviewItem[];
    avgMastery: number;
}

interface MaintenanceItem {
    pattern: LanguagePattern;
    sentences: PatternExampleSentence[];
}

type MaintenanceResultState =
    | { kind: 'result'; outcome: MaintenanceOutcome }
    | { kind: 'incomplete' }
    | { kind: 'already' }
    | { kind: 'error'; message: string };

/** 自動練習（docs/plans/review-auto-and-proverb.md A 段）：這一次的佇列快照與標題 */
interface AutoRun {
    title: string;
    queue: AutoReviewItem[];
    /** 維持複習卡（句型 id → 開始時的句型文字，摘要用） */
    maintenance: Array<{ patternId: string; text: string }>;
}

type AutoMaintenanceState = MaintenanceResultState | { kind: 'saving' };

const AUTO_STOP_TEXT: Partial<Record<AutoReviewStopReason, string>> = {
    end: '已經練完全部句子',
    user: '已停止自動練習',
    silent: '連續 2 句沒有偵測到聲音，自動練習已停止',
    hidden: '畫面被關閉或切到其他 App，自動練習已停止',
    mic: '麥克風暫停了，按「繼續」再開始',
    micDenied: '麥克風權限被關閉，請到 iPhone 的「設定」開啟這個 App 的麥克風後再試',
};

/** 系統是否開啟「減少動態效果」 */
const prefersReducedMotion = () => {
    try { return !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches; } catch { return false; }
};

/**
 * 一組 10 句的熟練度長條。
 * 小（今日複習卡片）：滿 1000 金色，其餘主色。
 * 大（本組練習完成）：底段主色、這次增加的那段金色；開始前就已滿 1000 的整根金色。
 */
function MasteryBars({ bars, size, showGain = false }: { bars: GroupMasteryBar[]; size: 'sm' | 'lg'; showGain?: boolean }) {
    const big = size === 'lg';
    return (
        <span
            aria-hidden="true"
            className={`grid grid-cols-10 items-end ${big ? 'h-24 gap-1.5' : 'h-5 w-full max-w-[184px] gap-1'}`}
        >
            {bars.map((b) => {
                if (!b.created) {
                    return <span key={b.id} className={`h-full border border-dashed border-muted/40 ${big ? 'rounded-md' : 'rounded-[3px]'}`} />;
                }
                const base = b.mastery - b.gain;
                const alreadyFull = b.mastered && b.gain === 0;
                const gainPct = big && showGain ? b.gain / 10 : 0;
                return (
                    <span key={b.id} className={`relative h-full overflow-hidden bg-line ${big ? 'rounded-md' : 'rounded-[3px]'}`}>
                        <span
                            className={`absolute inset-x-0 bottom-0 ${(!big && b.mastered) || alreadyFull ? 'bg-gold' : 'bg-accent'}`}
                            style={{ height: `${(big ? base : b.mastery) / 10}%` }}
                        />
                        {big && (
                            <span
                                className="absolute inset-x-0 bg-gold transition-[height] delay-200 duration-700 ease-[var(--ease-out-soft)]"
                                style={{ bottom: `${base / 10}%`, height: `${gainPct}%` }}
                            />
                        )}
                    </span>
                );
            })}
        </span>
    );
}

export default function TodayReviewView({ tabs }: { tabs?: React.ReactNode }) {
    const [patterns, setPatterns] = useState<LanguagePattern[]>([]);
    const [loading, setLoading] = useState(true);
    // 監聽失敗（Firestore 會結束這個監聽）：沒有資料時顯示錯誤與重試，已有資料就保留畫面
    const [loadError, setLoadError] = useState(false);
    const [retryKey, setRetryKey] = useState(0);
    const [user, setUser] = useState(auth.currentUser);
    
    // Session states
    const [sessionQueue, setSessionQueue] = useState<ReviewItem[] | null>(null);
    const [completedKeys, setCompletedKeys] = useState<Set<string>>(new Set());
    const [activeItemKey, setActiveItemKey] = useState<string | null>(null);
    const [startMasteryMap, setStartMasteryMap] = useState<Record<string, number>>({});
    const [activeGroup, setActiveGroup] = useState<{ pattern: LanguagePattern; groupIndex: number } | null>(null);
    const [isSummary, setIsSummary] = useState(false);
    // 練習期間真的寫入的熟練度（句子 id → 寫入後的值）：完成畫面以這份為準，避免監聽延遲先顯示 +0
    const [sessionAfter, setSessionAfter] = useState<Record<string, number>>({});
    const [summaryBarsShown, setSummaryBarsShown] = useState(false);

    // 維持複習
    const [maintenancePattern, setMaintenancePattern] = useState<LanguagePattern | null>(null);
    const maintenanceScoresRef = useRef<Record<string, boolean>>({});
    const [maintenanceSaving, setMaintenanceSaving] = useState(false);
    const [maintenanceResult, setMaintenanceResult] = useState<MaintenanceResultState | null>(null);
    const maintenanceInitRequestedRef = useRef<Set<string>>(new Set());
    const speechPrefetchedRef = useRef(false);

    // 自動練習
    const [autoRun, setAutoRun] = useState<AutoRun | null>(null);
    const [autoView, setAutoView] = useState<AutoReviewView | null>(null);
    const [autoIntro, setAutoIntro] = useState(false);
    const [autoMaint, setAutoMaint] = useState<Record<string, AutoMaintenanceState>>({});
    const autoCtlRef = useRef<AutoReview | null>(null);
    /** 每一場的控制器（依編號）：停止後晚到的評分只回到原本那一場，不流進新的一場（Codex） */
    const autoCtlsRef = useRef<Map<string, AutoReview>>(new Map());
    /** 進行中的題目產生（patternId::sentenceId）：跨場次共用、離開不清空，完成或失敗才移除（docs/plans/auto-review-fixes.md #14） */
    const cueRequestsRef = useRef<ReturnType<typeof createCueRequests<PracticeCue & { cueVerified: boolean }>> | null>(null);
    if (!cueRequestsRef.current) {
        cueRequestsRef.current = createCueRequests((key) => {
            const job = cueJobsRef.current.get(key);
            cueJobsRef.current.delete(key);
            if (!job) return Promise.reject(new Error('找不到要產生題目的句子'));
            return generateAndSavePracticeCue(job.patternId, job.sentenceId, job.sentenceText, job.patternText);
        });
    }
    /** requestCue 傳給共用表的參數（共用表只用 key） */
    const cueJobsRef = useRef<Map<string, { patternId: string; sentenceId: string; sentenceText: string; patternText: string }>>(new Map());
    /** 目前這一場已結算（或判定沒做完）的維持卡 */
    const autoSettledRef = useRef<Set<string>>(new Set());
    /** 上一個找得到的句子：目前這句被刪時沿用，練習畫面不卸載（iPhone 解鎖才不會失效；#9） */
    const lastAutoSentenceRef = useRef<{ pattern: LanguagePattern; sentenceIndex: number } | null>(null);
    const summaryHeadingRef = useRef<HTMLHeadingElement | null>(null);
    const patternsRef = useRef(patterns);
    patternsRef.current = patterns;

    useEffect(() => {
        const unsubscribeAuth = auth.onAuthStateChanged((u) => {
            setUser(u);
            if (!u) {
                setPatterns([]);
                setLoading(false);
            }
        });
        return () => unsubscribeAuth();
    }, []);

    useEffect(() => {
        if (!user) return;
        setLoading(true);
        setLoadError(false);
        const patternsRef = collection(db, `artifacts/${appId}/users/${user.uid}/languagePatterns`);
        const unsubscribe = onSnapshot(patternsRef, (snapshot) => {
            const loaded: LanguagePattern[] = [];
            snapshot.forEach((doc) => {
                loaded.push({ id: doc.id, ...doc.data() } as LanguagePattern);
            });
            setPatterns(loaded);
            setLoading(false);
        }, (error) => {
            console.error('[監聽來源:TodayReviewView-languagePatterns]', error);
            setLoadError(true);
            setLoading(false);
        });
        return () => unsubscribe();
    }, [user, retryKey]);

    // 達到「可用」但還沒有維持複習排程的句型：補設 30 天後到期（舊句型也適用）
    useEffect(() => {
        patterns.forEach((p) => {
            if (!needsMaintenanceInit(p) || maintenanceInitRequestedRef.current.has(p.id)) return;
            maintenanceInitRequestedRef.current.add(p.id);
            initMaintenance(p.id).catch((err) => console.warn('[維持複習] 設定排程失敗:', err));
        });
    }, [patterns]);

    const maintenanceItems = useMemo(() => {
        const now = Date.now();
        const items: MaintenanceItem[] = [];
        patterns.forEach((pattern) => {
            if (!isMaintenanceDue(pattern, now)) return;
            const sentences = pickMaintenanceSentences(pattern, now);
            if (sentences.length < MAINTENANCE_SIZE) return;
            items.push({ pattern, sentences });
        });
        items.sort((a, b) => (a.pattern.text || '').localeCompare(b.pattern.text || ''));
        return items;
    }, [patterns]);

    const reviewItems = useMemo(() => {
        const items: ReviewItem[] = [];
        const now = Date.now();
        
        patterns.forEach((pattern) => {
            if (!pattern.exampleSentences) return;
            
            pattern.exampleSentences.forEach((sentence) => {
                if (!sentence.checked) return;
                
                const mastery = sentence.mastery || 0;
                if (mastery >= 1000) return;
                
                const nextAvailableAt = sentence.nextAvailableAt;
                if (nextAvailableAt === undefined || isSydneyDateReached(nextAvailableAt, now)) {
                    items.push({ pattern, sentence });
                }
            });
        });
        
        return items;
    }, [patterns]);

    const reviewGroups = useMemo(() => {
        const map = new Map<string, { pattern: LanguagePattern; groupIndex: number; items: ReviewItem[] }>();

        reviewItems.forEach((item) => {
            const gIdx = item.sentence.groupIndex ?? 0;
            const key = `${item.pattern.id}::${gIdx}`;
            if (!map.has(key)) {
                map.set(key, { pattern: item.pattern, groupIndex: gIdx, items: [] });
            }
            map.get(key)!.items.push(item);
        });

        const groups: ReviewGroup[] = Array.from(map.entries()).map(([key, data]) => {
            // items（依 sentence.id 結尾數字由小到大排序，例如 p_0_2 的 2）
            const sortedItems = [...data.items].sort((a, b) => {
                const numA = parseInt(a.sentence.id.split('_').pop() || '0', 10);
                const numB = parseInt(b.sentence.id.split('_').pop() || '0', 10);
                return (isNaN(numA) ? 0 : numA) - (isNaN(numB) ? 0 : numB);
            });
            const totalMastery = sortedItems.reduce((acc, it) => acc + (it.sentence.mastery || 0), 0);
            const avgMastery = sortedItems.length > 0 ? Math.round(totalMastery / sortedItems.length) : 0;
            return {
                key,
                pattern: data.pattern,
                groupIndex: data.groupIndex,
                items: sortedItems,
                avgMastery
            };
        });

        // 組的排序：先依 pattern.text（localeCompare），再依 groupIndex
        groups.sort((a, b) => {
            const cmp = (a.pattern.text || '').localeCompare(b.pattern.text || '');
            if (cmp !== 0) return cmp;
            return a.groupIndex - b.groupIndex;
        });

        return groups;
    }, [reviewItems]);

    // 打開今日複習時，預先產生待練句子缺少的語音（每次進入畫面一次，最多 30 段）
    useEffect(() => {
        if (speechPrefetchedRef.current || loading) return;
        if (maintenanceItems.length === 0 && reviewGroups.length === 0) return;
        speechPrefetchedRef.current = true;
        const sentences: PatternExampleSentence[] = [
            ...maintenanceItems.reduce<PatternExampleSentence[]>((acc, m) => acc.concat(m.sentences), []),
            ...reviewGroups.reduce<PatternExampleSentence[]>((acc, g) => acc.concat(g.items.map(it => it.sentence)), [])
        ];
        void prefetchSpeech(sentences.reduce<string[]>((acc, s) => acc.concat([s.partnerLineZh || '', s.partnerLineEn || '', s.text || '']), []));
    }, [loading, maintenanceItems, reviewGroups]);

    // 本組完成畫面：長條的金色增加段只長高一次；減少動態效果時直接顯示
    useEffect(() => {
        if (!isSummary) {
            setSummaryBarsShown(false);
            return;
        }
        if (prefersReducedMotion()) {
            setSummaryBarsShown(true);
            return;
        }
        const raf = requestAnimationFrame(() => setSummaryBarsShown(true));
        return () => cancelAnimationFrame(raf);
    }, [isSummary]);

    const autoActive = !!autoView?.active;
    const autoItem: AutoReviewItem | null = autoRun && autoView ? autoRun.queue[autoView.index] || null : null;

    // 自動練習：鎖屏、切 App → 停止（iPhone 有時只送 pagehide）
    useEffect(() => {
        if (!autoActive) return;
        const onVisibility = () => { if (document.visibilityState === 'hidden') autoCtlRef.current?.stop('hidden'); };
        const onPageHide = () => autoCtlRef.current?.stop('hidden');
        document.addEventListener('visibilitychange', onVisibility);
        window.addEventListener('pagehide', onPageHide);
        return () => {
            document.removeEventListener('visibilitychange', onVisibility);
            window.removeEventListener('pagehide', onPageHide);
        };
    }, [autoActive]);

    // 自動練習期間不讓螢幕自動鎖定（不支援的瀏覽器照常使用）
    useEffect(() => {
        if (!autoActive) return;
        let lock: { release: () => Promise<void> } | null = null;
        let done = false;
        const nav = navigator as Navigator & { wakeLock?: { request: (type: 'screen') => Promise<{ release: () => Promise<void> }> } };
        if (nav.wakeLock) {
            nav.wakeLock.request('screen')
                .then((l) => { if (done) l.release().catch(() => {}); else lock = l; })
                .catch(() => { /* 不支援或被拒：不影響功能 */ });
        }
        return () => {
            done = true;
            lock?.release().catch(() => {});
            lock = null;
        };
    }, [autoActive]);

    // 離開今日複習 → 結束自動練習
    useEffect(() => () => { autoCtlRef.current?.stop('navigate'); }, []);

    // 目前這句已被刪除或找不到 → 略過
    useEffect(() => {
        if (!autoActive || !autoItem || !autoView?.token) return;
        const p = patterns.find(x => x.id === autoItem.patternId);
        if (!p || !(p.exampleSentences || []).some(x => x.id === autoItem.sentenceId)) {
            autoCtlRef.current?.missing(autoView.token);
        }
    }, [autoActive, autoItem, autoView?.token, patterns]);

    // 結果視窗開啟時，焦點移到標題（螢幕閱讀器；#15）
    const autoSummaryOpen = !!autoView && autoView.started && !autoView.active && !autoIntro;
    useEffect(() => {
        if (autoSummaryOpen) summaryHeadingRef.current?.focus();
    }, [autoSummaryOpen]);

    // 練這一句時，先產生下一句的題目與語音（減少等待；題目請求與練習畫面共用，不重複呼叫 AI）
    useEffect(() => {
        if (!autoActive || !autoRun || !autoView) return;
        const next = autoRun.queue[autoView.index + 1];
        if (!next || cueRequestsRef.current?.has(next.key)) return;
        const p = patternsRef.current.find(x => x.id === next.patternId);
        const sObj = p?.exampleSentences?.find(x => x.id === next.sentenceId);
        if (!p || !sObj) return;
        if (!needsNewCue(sObj)) {
            void prefetchSentenceSpeech(sObj);
            return;
        }
        requestCue(p.id, sObj.id, sObj.text, p.text)
            .then(cue => { void prefetchSentenceSpeech({ partnerLineZh: cue.partnerLineZh, partnerLineEn: cue.partnerLineEn, text: sObj.text }); })
            .catch(err => console.warn('[自動練習] 預先產生題目失敗（輪到時再試）:', err));
    }, [autoActive, autoRun, autoView?.index]);   // eslint-disable-line react-hooks/exhaustive-deps

    if (user && loadError && patterns.length === 0) {
        return (
            <div className="flex h-full flex-col px-5 pt-4 sm:px-8 lg:px-14 lg:pt-9">
                {tabs && <div className="lg:flex lg:justify-end">{tabs}</div>}
                <div role="alert" className="flex flex-1 flex-col items-center justify-center gap-4 text-center text-[15px] text-muted">
                    <AlertCircle size={36} className="text-danger" aria-hidden="true" />
                    <p className="max-w-sm leading-relaxed">讀取句型失敗，請檢查網路後再試一次</p>
                    <Button variant="secondary" onClick={() => setRetryKey((k) => k + 1)}>重試</Button>
                </div>
            </div>
        );
    }

    if (!user || (loading && patterns.length === 0)) {
        return (
            <div className="flex h-full flex-col px-5 pt-4 sm:px-8 lg:px-14 lg:pt-9">
                {tabs && <div className="lg:flex lg:justify-end">{tabs}</div>}
                <div className="flex flex-1 items-center justify-center text-[15px] text-muted">
                    {!user ? <p>請先登入以檢視今日複習</p> : (
                        <p className="flex items-center gap-2"><Loader2 size={18} className="animate-spin text-accent" aria-hidden="true" />載入中...</p>
                    )}
                </div>
            </div>
        );
    }

    // ── 自動練習（docs/plans/review-auto-and-proverb.md A 段）──
    /** 開始（還沒播放）：建立佇列快照 → 進入自動練習畫面，等使用者按「開始」 */
    const startAuto = (title: string, maint: MaintenanceItem[], groups: ReviewGroup[], order: AutoReviewOrder) => {
        const queue = buildAutoReviewQueue({
            maintenance: maint.map(m => ({ patternId: m.pattern.id, sentenceIds: m.sentences.map(x => x.id) })),
            groups: groups.map(g => ({ patternId: g.pattern.id, sentenceIds: g.items.map(it => it.sentence.id) })),
        }, order);
        if (queue.length === 0) return;
        autoCtlRef.current?.stop('navigate');
        setAutoMaint({});
        lastAutoSentenceRef.current = null;
        const settled = new Set<string>();
        autoSettledRef.current = settled;
        let ctl: AutoReview | null = null;
        ctl = createAutoReview({
            queue,
            // 舊場次（已離開）的變化不更新畫面
            onChange: (v) => { if (autoCtlRef.current === ctl) setAutoView(v); },
            onResult: (item) => {
                if (!item.maintenanceOf || !ctl) return;
                settleAutoMaintenance(ctl, queue, settled, item.maintenanceOf);
            },
        });
        autoCtlRef.current = ctl;
        autoCtlsRef.current.set(ctl.id, ctl);
        setAutoRun({ title, queue, maintenance: maint.map(m => ({ patternId: m.pattern.id, text: m.pattern.text })) });
        setAutoView(ctl.view());
        setAutoIntro(true);
    };

    /** 維持卡 3 句都有評分結果就結算（即使之後在倒數中停止也算，擁有者決定）；缺任一句＝沒做完 */
    // 一律用「那一場」的控制器與佇列（停止離開後晚到的第 3 句仍照原場次結算，畫面只顯示目前這一場）
    const settleAutoMaintenance = (ctl: AutoReview, queue: AutoReviewItem[], settled: Set<string>, patternId: string) => {
        if (settled.has(patternId)) return;
        const show = (st: AutoMaintenanceState) => {
            if (autoCtlRef.current === ctl) setAutoMaint(prev => ({ ...prev, [patternId]: st }));
        };
        const r = maintenanceSettlement(queue, ctl.results(), patternId);
        if (!('scores' in r)) {
            if (r.incomplete) {
                settled.add(patternId);
                show({ kind: 'incomplete' });
            }
            return;
        }
        settled.add(patternId);
        show({ kind: 'saving' });
        applyMaintenanceResult(patternId, r.scores)
            .then(outcome => show(outcome ? { kind: 'result', outcome } : { kind: 'already' }))
            .catch((err: any) => {
                console.error('[維持複習] 自動練習儲存結果失敗:', err);
                show({ kind: 'error', message: err?.message || '儲存結果失敗' });
            });
    };

    const exitAuto = () => {
        autoCtlRef.current?.stop('navigate');
        autoCtlRef.current = null;
        lastAutoSentenceRef.current = null;
        setAutoRun(null);
        setAutoView(null);
        setAutoIntro(false);
    };

    const handleAutoEvent = (token: string, ev: AutoReviewEvent) => {
        // 依作答編號找回原本那一場（不是目前這一場就只記錄結果，不會影響目前畫面）
        const ctl = autoCtlsRef.current.get(token.split(':')[0]);
        if (!ctl) return;
        switch (ev.type) {
            case 'submitted': ctl.submitted(token); break;
            case 'scored': ctl.scored(token, { passed: ev.passed, total: ev.total, gained: ev.gained }); break;
            case 'scoreFailed': ctl.scoreFailed(token); break;
            case 'silent': ctl.silent(token); break;
            case 'cueFailed': ctl.cueFailed(token); break;
            case 'micFailed': ctl.micFailed(token, !!ev.denied); break;
            case 'playbackDone': ctl.playbackDone(token); break;
        }
    };

    /** 「繼續」會重做沒聲音的句子：只有因此被判成「沒做完」的維持卡重新判斷（#2；PR #60 審查：題目失敗、評分失敗的照舊） */
    const reopenIncompleteMaintenance = () => {
        const ctl = autoCtlRef.current;
        const run = autoRun;
        if (!ctl || !run) return;
        const results = ctl.results();
        const hasSilent = (pid: string) => run.queue.some(it => it.maintenanceOf === pid && results[it.key]?.status === 'silent');
        const hasOtherFailure = (pid: string) => run.queue.some(it => it.maintenanceOf === pid && ['cueError', 'scoreError', 'missing'].includes(results[it.key]?.status || ''));
        const reopened = Object.keys(autoMaint).filter(pid => autoMaint[pid]?.kind === 'incomplete' && hasSilent(pid) && !hasOtherFailure(pid));
        if (reopened.length === 0) return;
        reopened.forEach(pid => autoSettledRef.current.delete(pid));
        setAutoMaint(prev => {
            const next = { ...prev };
            reopened.forEach(pid => { delete next[pid]; });
            return next;
        });
    };

    /** 練習畫面的「開始／繼續」（已在那一下解鎖播放器與麥克風） */
    const handleAutoBegin = () => {
        const ctl = autoCtlRef.current;
        if (!ctl) return;
        setAutoIntro(false);
        if (ctl.view().started) {
            reopenIncompleteMaintenance();
            ctl.resume();
        } else {
            ctl.start();
        }
    };

    /** 進行中按返回：先停止並顯示結果；「繼續」的開始畫面按返回回到結果；只有還沒開始或看完結果才離開（#3） */
    const handleAutoBack = () => {
        const v = autoCtlRef.current?.view();
        if (v?.active) { autoCtlRef.current?.stop('user'); return; }
        if (autoIntro && v?.started) { setAutoIntro(false); return; }
        exitAuto();
    };

    /** 產生題目：同一句的請求跨場次共用（成功保留一段時間、失敗或卡住重新產生；#14） */
    const requestCue = (patternId: string, sentenceId: string, sentenceText: string, patternText: string) => {
        const key = `${patternId}::${sentenceId}`;
        cueJobsRef.current.set(key, { patternId, sentenceId, sentenceText, patternText });
        return cueRequestsRef.current!.request(key);
    };

    const startSession = (group: ReviewGroup) => {
        const queue = group.items;
        if (queue.length === 0) return;
        setSessionQueue(queue);
        setCompletedKeys(new Set());
        const initialMastery: Record<string, number> = {};
        queue.forEach((it) => {
            const key = `${it.pattern.id}::${it.sentence.id}`;
            initialMastery[key] = it.sentence.mastery || 0;
        });
        setStartMasteryMap(initialMastery);
        setSessionAfter({});
        setActiveGroup({ pattern: group.pattern, groupIndex: group.groupIndex });
        setIsSummary(false);
        const firstKey = `${queue[0].pattern.id}::${queue[0].sentence.id}`;
        setActiveItemKey(firstKey);
    };

    const startMaintenance = (item: MaintenanceItem) => {
        const queue: ReviewItem[] = item.sentences.map((sentence) => ({ pattern: item.pattern, sentence }));
        if (queue.length === 0) return;
        setSessionQueue(queue);
        setCompletedKeys(new Set());
        setStartMasteryMap({});
        setSessionAfter({});
        setActiveGroup(null);
        setMaintenancePattern(item.pattern);
        maintenanceScoresRef.current = {};
        setMaintenanceResult(null);
        setMaintenanceSaving(false);
        setIsSummary(false);
        setActiveItemKey(`${queue[0].pattern.id}::${queue[0].sentence.id}`);
        // 預先產生第 2、3 題的語音（第 1 題由練習畫面當場取得）
        void prefetchSpeech(item.sentences.slice(1).reduce<string[]>((acc, s) => acc.concat([s.partnerLineZh || '', s.partnerLineEn || '', s.text || '']), []));
    };

    // 三句都做完才結算；任何一句沒有結果（例如跳過）就不計算，下次重做
    const finishMaintenance = async (pattern: LanguagePattern, queue: ReviewItem[]) => {
        const scores: Record<string, boolean> = {};
        for (const it of queue) {
            const s = maintenanceScoresRef.current[it.sentence.id];
            if (typeof s !== 'boolean') {
                setMaintenanceResult({ kind: 'incomplete' });
                return;
            }
            scores[it.sentence.id] = s;
        }
        setMaintenanceSaving(true);
        try {
            const outcome = await applyMaintenanceResult(pattern.id, scores);
            setMaintenanceResult(outcome ? { kind: 'result', outcome } : { kind: 'already' });
        } catch (err: any) {
            console.error('[維持複習] 儲存結果失敗:', err);
            setMaintenanceResult({ kind: 'error', message: err?.message || '儲存結果失敗' });
        } finally {
            setMaintenanceSaving(false);
        }
    };

    const handleBackFromSession = () => {
        setSessionQueue(null);
        setCompletedKeys(new Set());
        setActiveItemKey(null);
        setStartMasteryMap({});
        setSessionAfter({});
        setActiveGroup(null);
        setIsSummary(false);
        setMaintenancePattern(null);
        maintenanceScoresRef.current = {};
        setMaintenanceResult(null);
        setMaintenanceSaving(false);
    };

    const handleNextInSession = () => {
        if (!sessionQueue || !activeItemKey) return;
        
        const newCompleted = new Set(completedKeys);
        newCompleted.add(activeItemKey);
        setCompletedKeys(newCompleted);
        
        // Find next uncompleted item in queue
        const nextItem = sessionQueue.find(item => {
            const key = `${item.pattern.id}::${item.sentence.id}`;
            return !newCompleted.has(key);
        });
        
        if (nextItem) {
            setActiveItemKey(`${nextItem.pattern.id}::${nextItem.sentence.id}`);
        } else {
            // Queue finished -> enter summary mode
            setActiveItemKey(null);
            setIsSummary(true);
            if (maintenancePattern) {
                void finishMaintenance(maintenancePattern, sessionQueue);
            }
        }
    };

    if (autoRun && autoView) {
        // 開始前／繼續前停在可繼續的那一句；開始後跟著流程控制
        const item = autoItem || autoRun.queue[0];
        const foundP = patterns.find(x => x.id === item.patternId);
        const foundIdx = foundP?.exampleSentences ? foundP.exampleSentences.findIndex(x => x.id === item.sentenceId) : -1;
        const itemMissing = !foundP || foundIdx < 0;
        if (!itemMissing) lastAutoSentenceRef.current = { pattern: foundP, sentenceIndex: foundIdx };
        // 找不到時沿用上一句繼續渲染（作答編號傳 null，由 missing 前進）
        const p = itemMissing ? lastAutoSentenceRef.current?.pattern : foundP;
        const sIdx = itemMissing ? (lastAutoSentenceRef.current?.sentenceIndex ?? -1) : foundIdx;
        const finished = autoView.started && !autoView.active;
        const sum = autoView.summary;
        // 與「繼續」的規則相同：沒聲音的句子會重做，所以也算在內（PR #60 審查）
        const openLeft = finished ? (autoCtlRef.current?.resumableCount() ?? 0) : 0;
        const canResume = openLeft > 0;
        const textOf = (key: string) => {
            const [pid, sid] = key.split('::');
            return patterns.find(x => x.id === pid)?.exampleSentences?.find(x => x.id === sid)?.text || '';
        };
        return (
            <div className="relative h-full">
                {p && sIdx >= 0 ? (
                    <PatternPracticeSessionView
                        pattern={p}
                        sentenceIndex={sIdx}
                        groupIndex={p.exampleSentences?.[sIdx]?.groupIndex}
                        onBack={handleAutoBack}
                        onNext={() => {}}
                        isLastSentence={false}
                        progress={{ done: autoView.index, total: autoRun.queue.length }}
                        progressLabel={`${item.maintenanceOf ? '維持題・' : ''}第 ${autoView.index + 1} / ${autoRun.queue.length} 句`}
                        auto={{
                            showIntro: autoIntro,
                            introLabel: autoView.started ? '繼續' : '開始',
                            title: autoRun.title,
                            total: autoRun.queue.length,
                            token: autoIntro || itemMissing ? null : autoView.token,
                            phase: autoView.phase,
                            countdown: autoView.countdown,
                            onStart: handleAutoBegin,
                            onStop: () => autoCtlRef.current?.stop('user'),
                            onSkip: () => autoCtlRef.current?.skipNow(),
                            onEvent: handleAutoEvent,
                            requestCue,
                        }}
                    />
                ) : (
                    <div className="flex h-full items-center justify-center text-[15px] text-muted">
                        <p className="flex items-center gap-2"><Loader2 size={18} className="animate-spin text-accent" aria-hidden="true" />載入中...</p>
                    </div>
                )}

                {finished && !autoIntro && (
                    <div className="fixed inset-0 z-100 flex items-end justify-center bg-black/40 backdrop-blur-xs sm:items-center sm:p-4">
                        <div role="dialog" aria-modal="true" aria-labelledby="auto-review-summary-h" className="flex max-h-[85vh] w-full max-w-md flex-col gap-4 overflow-y-auto rounded-t-[28px] border border-line bg-surface px-6 pt-7 pb-[max(2rem,env(safe-area-inset-bottom))] shadow-[0_24px_48px_-12px_rgb(0_0_0/0.25)] animate-rise-in sm:rounded-3xl sm:pb-7">
                            <h2 id="auto-review-summary-h" ref={summaryHeadingRef} tabIndex={-1} className="text-xl font-bold text-ink focus:outline-none">自動練習結果</h2>
                            {autoView.stopReason && AUTO_STOP_TEXT[autoView.stopReason] && <p className="text-sm text-muted">{AUTO_STOP_TEXT[autoView.stopReason]}</p>}
                            <dl className="grid grid-cols-2 gap-3">
                                {([
                                    ['練習', `${sum.practiced} 句`],
                                    ['通過', `${sum.passed} 句`],
                                    ['平均總分', sum.average === null ? '—' : `${sum.average} 分`],
                                    ['熟練度增加', `${sum.gained} 句`],
                                ] as const).map(([k, v]) => (
                                    <div key={k} className="rounded-2xl bg-surface-2 px-4 py-3">
                                        <dt className="text-xs text-muted">{k}</dt>
                                        <dd className="mt-1 font-reading text-xl tabular-nums text-ink">{v}</dd>
                                    </div>
                                ))}
                            </dl>
                            {sum.silent > 0 && <p className="text-sm text-muted">沒有偵測到聲音：{sum.silent} 句（沒有評分）</p>}
                            {sum.cueFailed > 0 && <p className="text-sm text-muted">題目產生失敗：{sum.cueFailed} 句（略過）</p>}
                            {sum.scoreFailed > 0 && <p className="text-sm text-muted">評分失敗：{sum.scoreFailed} 句（已重試，略過）</p>}
                            {sum.pending > 0 && (
                                <p role="status" className="flex items-center gap-2 text-sm text-muted">
                                    <Loader2 size={16} className="animate-spin" aria-hidden="true" />評分中…（{sum.pending} 句）
                                </p>
                            )}
                            {autoRun.maintenance.length > 0 && (
                                <section className="flex flex-col gap-1.5">
                                    <h3 className="flex items-center gap-1.5 text-xs font-medium text-muted"><ShieldCheck size={14} className="text-gold" aria-hidden="true" />維持複習</h3>
                                    <ul className="flex flex-col">
                                        {autoRun.maintenance.map(m => {
                                            const st = autoMaint[m.patternId];
                                            const line = !st ? (sum.pending > 0 ? '等待評分結果…' : '沒做完，這次不計算')
                                                : st.kind === 'saving' ? '儲存結果中…'
                                                : st.kind === 'result' ? (st.outcome.passed ? `通過（已連續通過 ${st.outcome.level} 次）` : `沒有通過：${st.outcome.failedCount} 句降為 750，已回到今日複習`)
                                                : st.kind === 'incomplete' ? '有題目沒有評分，這次不計算'
                                                : st.kind === 'already' ? '已經更新過，這次不重複計算'
                                                : `${st.message}，請稍後再做一次`;
                                            return (
                                                <li key={m.patternId} className="flex flex-col gap-0.5 border-t border-line py-2.5 first:border-t-0">
                                                    <span lang="en" className="font-reading text-[16px] leading-snug text-ink break-words">{m.text}</span>
                                                    <span className={`text-[13px] ${st?.kind === 'error' ? 'text-danger' : 'text-muted'}`}>{line}</span>
                                                </li>
                                            );
                                        })}
                                    </ul>
                                </section>
                            )}
                            {sum.failed.length > 0 && (
                                <section className="flex flex-col gap-1.5">
                                    <h3 className="text-xs font-medium text-muted">沒有通過（{sum.failed.length} 句）</h3>
                                    <ul className="flex flex-col">
                                        {sum.failed.map(f => (
                                            <li key={f.key} className="flex items-baseline justify-between gap-3 border-t border-line py-2 first:border-t-0">
                                                <span lang="en" className="min-w-0 font-reading text-[15px] leading-snug text-ink break-words">{textOf(f.key)}</span>
                                                <span className="shrink-0 text-xs text-muted tabular-nums">{f.total} 分</span>
                                            </li>
                                        ))}
                                    </ul>
                                </section>
                            )}
                            <div className="flex flex-col gap-2 pt-1">
                                {canResume && (
                                    <Button size="lg" fullWidth onClick={() => setAutoIntro(true)} icon={<Play size={18} aria-hidden="true" />}>繼續（還有 {openLeft} 句）</Button>
                                )}
                                <Button variant={canResume ? 'secondary' : 'primary'} size="lg" fullWidth onClick={exitAuto}>返回今日複習</Button>
                            </div>
                        </div>
                    </div>
                )}
            </div>
        );
    }

    if (isSummary && maintenancePattern) {
        const r = maintenanceResult;
        const pending = maintenanceSaving || !r;
        const passed = r?.kind === 'result' && r.outcome.passed;
        return (
            <div className="flex h-full flex-col overflow-y-auto px-7 pt-10 pb-9 sm:px-10">
                <div className="mx-auto flex w-full max-w-md flex-1 flex-col justify-center gap-8" aria-live="polite">
                    <div className="flex flex-col gap-3">
                        <span className={`flex size-14 items-center justify-center rounded-2xl ${pending ? 'bg-surface-2 text-accent' : passed ? 'bg-gold/12 text-gold' : 'bg-warn/10 text-warn'}`} aria-hidden="true">
                            {pending ? <Loader2 size={28} className="animate-spin" /> : passed ? <ShieldCheck size={28} /> : <AlertCircle size={28} />}
                        </span>
                        <h1 className="text-[26px] font-bold tracking-wide text-ink">
                            {pending ? '儲存結果中…'
                                : r.kind === 'result' ? (r.outcome.passed ? '維持複習通過' : '這次沒有通過')
                                : r.kind === 'incomplete' ? '這次不計算'
                                : r.kind === 'already' ? '已經更新過了'
                                : '儲存失敗'}
                        </h1>
                        <p lang="en" className="font-reading text-[22px] leading-snug text-ink break-words">{maintenancePattern.text}</p>
                    </div>

                    {r && !maintenanceSaving && (
                        <div className="flex flex-col gap-1.5 border-y border-line py-5 text-[15px] leading-relaxed text-ink">
                            {r.kind === 'result' && (
                                <>
                                    <p>{MAINTENANCE_SIZE} 句中 {r.outcome.passCount} 句通過</p>
                                    {r.outcome.passed ? (
                                        <p>已連續通過 {r.outcome.level} 次</p>
                                    ) : (
                                        <p>{r.outcome.failedCount} 句熟練度降為 750，已回到今日複習，今天就可以重新練習</p>
                                    )}
                                    <p className="text-muted">下次維持複習：{getSydneyDateString(r.outcome.dueAt)}</p>
                                </>
                            )}
                            {r.kind === 'incomplete' && <p>有題目沒有完成評分，這次的結果不會更新，之後再做一次即可</p>}
                            {r.kind === 'already' && <p>這個句型的維持複習已經更新過（或已延後），這次不重複計算</p>}
                            {r.kind === 'error' && <p className="text-danger">{r.message}，請稍後再做一次</p>}
                        </div>
                    )}
                </div>
                <div className="mx-auto w-full max-w-md pt-6">
                    <Button size="lg" fullWidth onClick={handleBackFromSession} disabled={maintenanceSaving}>返回今日複習</Button>
                </div>
            </div>
        );
    }

    if (isSummary && activeGroup) {
        // 練習後的熟練度：優先用這次練習真的寫入的值，沒有才用最新的監聽資料
        const latestGroupPattern = patterns.find(item => item.id === activeGroup.pattern.id) || activeGroup.pattern;
        let totalMasteryDiff = 0;
        let masteredCount = 0;
        const startById: Record<string, number> = {};

        completedKeys.forEach(key => {
            const [pId, sId] = key.split('::');
            const p = patterns.find(item => item.id === pId);
            const s = p?.exampleSentences?.find(item => item.id === sId);
            const latestMastery = sessionAfter[sId] ?? (s?.mastery || 0);
            const startMastery = startMasteryMap[key] ?? 0;

            totalMasteryDiff += (latestMastery - startMastery);
            if (startMastery < 1000 && latestMastery === 1000) {
                masteredCount += 1;
            }
        });
        Object.entries(startMasteryMap).forEach(([key, v]) => {
            const [pId, sId] = key.split('::');
            if (pId === activeGroup.pattern.id) startById[sId] = Number(v) || 0;
        });
        const bars = groupMasteryBars(latestGroupPattern.exampleSentences, activeGroup.groupIndex, startById, sessionAfter);
        // 高光時刻：這次是否跨過勳章門檻（依實際門檻顯示可用／熟練／精通）、是否剛好整組精熟
        const highlights = sessionHighlights(latestGroupPattern.exampleSentences, activeGroup.groupIndex, startById, sessionAfter);
        const newTier = highlights.newTier;

        const diffDisplay = totalMasteryDiff >= 0 ? `+${totalMasteryDiff}` : `${totalMasteryDiff}`;

        return (
            <div className="flex h-full flex-col overflow-y-auto px-7 pt-14 pb-9 sm:px-10">
                <div className="mx-auto flex w-full max-w-lg flex-1 flex-col justify-center gap-9">
                    <div className="relative flex flex-col gap-2.5">
                        <svg width="190" height="56" viewBox="0 0 190 56" aria-hidden="true" className="pointer-events-none absolute -top-10 -left-2.5 animate-sparkle">
                            <circle cx="10" cy="40" r="2.5" className="fill-gold" />
                            <circle cx="70" cy="8" r="2" className="fill-accent" />
                            <path d="M150 34 l4 -8 l4 8 l-4 8 z" className="fill-gold" opacity="0.85" />
                            <circle cx="178" cy="14" r="2.5" className="fill-gold" />
                            <circle cx="118" cy="48" r="1.5" className="fill-accent" />
                        </svg>
                        <span className="text-[13px] text-muted">第 {activeGroup.groupIndex + 1} 組</span>
                        <h1 className="text-[26px] font-bold tracking-wide text-ink">本組練習完成</h1>
                        <p lang="en" className="font-reading text-[22px] leading-snug text-ink break-words">{activeGroup.pattern.text}</p>
                    </div>

                    {newTier && (
                        <section aria-label="新勳章" className="flex items-center gap-[18px] rounded-[22px] border border-gold/35 bg-surface px-5 py-[18px] animate-glow-gold">
                            <span className="relative inline-flex shrink-0">
                                <span aria-hidden="true" className={`absolute inset-0 rounded-full border-2 animate-ripple ${newTier.tier === '精通' ? 'border-gold' : 'border-accent'}`} />
                                <span className="inline-flex animate-stamp"><BadgeSeal tier={newTier.tier} size={76} /></span>
                            </span>
                            <div className="flex min-w-0 flex-col gap-1 animate-rise-in [animation-delay:320ms]">
                                <span className="text-[12px] font-medium text-gold">新勳章</span>
                                <span className="text-xl font-bold text-ink">{newTier.tier}</span>
                                <span className="text-[13px] text-muted">這個句型已精熟 {newTier.mastered} 句</span>
                            </div>
                        </section>
                    )}

                    <section aria-label={`本組 10 句熟練度`} className="flex flex-col gap-3">
                        <MasteryBars bars={bars} size="lg" showGain={summaryBarsShown} />
                        <div className="flex justify-between gap-2 text-xs text-muted">
                            <span>第 1 句</span>
                            <span>金色＝這次增加的熟練度</span>
                            <span>第 10 句</span>
                        </div>
                        {highlights.groupCompleted && (
                            <p className="text-[13px] font-medium text-gold animate-rise-in [animation-delay:400ms]">第 {activeGroup.groupIndex + 1} 組 10 句全部精熟</p>
                        )}
                    </section>

                    <section className="grid grid-cols-3 border-y border-line">
                        <div className="flex flex-col gap-1.5 py-[18px]">
                            <span className="font-reading text-[40px] leading-none text-ink tabular-nums">{completedKeys.size}</span>
                            <span className="text-[13px] text-muted">練習句數</span>
                        </div>
                        <div className="flex flex-col gap-1.5 border-l border-line py-[18px] pl-4">
                            <span className={`font-reading text-[40px] leading-none tabular-nums ${totalMasteryDiff > 0 ? 'text-gold' : 'text-ink'}`}>{diffDisplay}</span>
                            <span className="text-[13px] text-muted">熟練度合計</span>
                        </div>
                        <div className="flex flex-col gap-1.5 border-l border-line py-[18px] pl-4">
                            <span className="font-reading text-[40px] leading-none text-ink tabular-nums">{masteredCount}</span>
                            <span className="text-[13px] text-muted">本次精熟</span>
                        </div>
                    </section>
                </div>
                <div className="mx-auto w-full max-w-lg pt-6">
                    <Button size="lg" fullWidth onClick={handleBackFromSession}>返回今日複習</Button>
                </div>
            </div>
        );
    }

    if (sessionQueue && activeItemKey) {
        const [targetPatternId, targetSentenceId] = activeItemKey.split('::');
        
        // Fetch from LATEST patterns source of truth, not snapshot
        const latestPattern = patterns.find(p => p.id === targetPatternId);
        if (!latestPattern || !latestPattern.exampleSentences) {
            // Fallback if data is suddenly gone
            handleBackFromSession();
            return null;
        }
        
        const latestSentenceIndex = latestPattern.exampleSentences.findIndex(s => s.id === targetSentenceId);
        if (latestSentenceIndex === -1) {
            // Fallback if data is suddenly gone
            handleBackFromSession();
            return null;
        }
        
        // Check if this is the last uncompleted item in the snapshot queue
        const remainingUncompleted = sessionQueue.filter(item => {
            const key = `${item.pattern.id}::${item.sentence.id}`;
            return key !== activeItemKey && !completedKeys.has(key);
        });
        const isLastSentence = remainingUncompleted.length === 0;
        
        return (
            <PatternPracticeSessionView
                pattern={latestPattern}
                sentenceIndex={latestSentenceIndex}
                groupIndex={activeGroup?.groupIndex}
                onBack={handleBackFromSession}
                onNext={handleNextInSession}
                isLastSentence={isLastSentence}
                progress={{ done: completedKeys.size, total: sessionQueue.length }}
                progressLabel={maintenancePattern
                    ? `維持題・第 ${completedKeys.size + 1} / ${sessionQueue.length} 題`
                    : `第 ${completedKeys.size + 1} / ${sessionQueue.length} 題`}
                onScored={maintenancePattern
                    ? (sentenceId, _total, isExact) => { maintenanceScoresRef.current[sentenceId] = isExact; }
                    : undefined}
                onMasteryUpdated={(sentenceId, _before, after) => {
                    setSessionAfter(prev => ({ ...prev, [sentenceId]: after }));
                }}
            />
        );
    }

    const statsLine = reviewItems.length > 0 || maintenanceItems.length > 0
        ? [
            reviewItems.length > 0 ? `共有 ${reviewItems.length} 個句子等待練習` : '',
            maintenanceItems.length > 0 ? `${maintenanceItems.length} 個句型要維持複習` : ''
        ].filter(Boolean).join('・')
        : '所有進度已完成';

    /** 每張卡片下方的自動練習入口（第一層） */
    const autoButtons = (label: string, onPick: (order: AutoReviewOrder) => void) => (
        <div className="flex gap-2" role="group" aria-label={`${label}：自動練習`}>
            <Button variant="secondary" size="sm" onClick={() => onPick('sequential')} icon={<Play size={14} aria-hidden="true" />} aria-label={`${label}：自動・順序`}>自動・順序</Button>
            <Button variant="secondary" size="sm" onClick={() => onPick('random')} icon={<Shuffle size={14} aria-hidden="true" />} aria-label={`${label}：自動・隨機`}>自動・隨機</Button>
        </div>
    );
    const totalAutoCount = maintenanceItems.reduce((n, m) => n + m.sentences.length, 0) + reviewItems.length;

    const maintenanceSection = maintenanceItems.length > 0 && (
        <section className="flex flex-col gap-2.5">
            <h2 className="flex items-center gap-1.5 text-[13px] font-medium text-muted">
                <ShieldCheck size={15} className="text-gold" aria-hidden="true" />
                維持複習
            </h2>
            {maintenanceItems.map((item) => (
                <div key={item.pattern.id} className="flex flex-col gap-1.5 pb-2">
                <button
                    type="button"
                    onClick={() => startMaintenance(item)}
                    className="flex w-full items-center gap-3.5 rounded-[18px] border border-gold/35 bg-surface px-[18px] py-4 text-left transition-[border-color,transform] duration-150 active:scale-[0.985] hover:border-gold/70 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                >
                    <span className="flex min-w-0 flex-1 flex-col gap-1">
                        <span lang="en" className="font-reading text-[21px] leading-tight text-ink break-words">{item.pattern.text}</span>
                        <span className="text-[13px] leading-relaxed text-muted">
                            維持題 {item.sentences.length} 句・{(item.pattern.maintenance?.level || 0) > 0
                                ? `已連續通過 ${item.pattern.maintenance?.level} 次`
                                : item.pattern.maintenance?.lastReviewedAt ? '上次沒有通過' : '第一次維持複習'}・{MAINTENANCE_SIZE} 句中 {MAINTENANCE_PASS_COUNT} 句通過即可
                        </span>
                    </span>
                    <ChevronRight size={18} className="shrink-0 text-muted" aria-hidden="true" />
                </button>
                {autoButtons(`${item.pattern.text}（維持複習）`, (order) => startAuto(order === 'random' ? '自動・隨機' : '自動・順序', [item], [], order))}
                </div>
            ))}
        </section>
    );

    return (
        <div className="@container h-full overflow-y-auto px-5 pt-4 pb-12 sm:px-8 lg:px-14 lg:pt-9">
            {tabs && <div className="mb-6 lg:hidden">{tabs}</div>}
            <header className="flex items-end justify-between gap-6">
                <div className="flex min-w-0 flex-col gap-1">
                    <h1 className="text-[22px] font-bold tracking-wide text-ink lg:text-[26px]">今日複習</h1>
                    <p className="text-[13px] text-muted lg:text-sm">{statsLine}</p>
                    {totalAutoCount > 0 && (
                        <div className="mt-2.5 flex flex-wrap gap-2" role="group" aria-label={`今天全部 ${totalAutoCount} 句自動練習`}>
                            <Button size="sm" onClick={() => startAuto('全部自動・順序', maintenanceItems, reviewGroups, 'sequential')} icon={<Play size={14} aria-hidden="true" />}>全部自動・順序</Button>
                            <Button variant="secondary" size="sm" onClick={() => startAuto('全部自動・隨機', maintenanceItems, reviewGroups, 'random')} icon={<Shuffle size={14} aria-hidden="true" />}>全部自動・隨機</Button>
                        </div>
                    )}
                </div>
                {tabs && <div className="hidden shrink-0 lg:block">{tabs}</div>}
            </header>

            <div className="mt-6 grid grid-cols-1 items-start gap-6 lg:mt-7 xl:grid-cols-[minmax(0,1fr)_300px] xl:gap-8">
                <div className="flex min-w-0 flex-col gap-6">
                    <div className="xl:hidden">{maintenanceSection}</div>

                    {reviewGroups.length === 0 && maintenanceItems.length === 0 ? (
                        <div className="flex flex-col items-center gap-3 rounded-[20px] border border-line bg-surface px-6 py-16 text-center">
                            <Sparkles size={36} className="text-gold" aria-hidden="true" />
                            <h2 className="text-lg font-bold text-ink">今天沒有可以複習的句子</h2>
                            <p className="text-sm text-muted">去造更多新句型，或等待下一輪解鎖吧！</p>
                        </div>
                    ) : reviewGroups.length > 0 && (
                        <section className="flex flex-col gap-2.5">
                            <h2 className="text-[13px] font-medium text-muted">待練組別</h2>
                            <div className="grid grid-cols-1 gap-3 @[40rem]:grid-cols-2 @[40rem]:gap-4">
                                {reviewGroups.map((group) => {
                                    const bars = groupMasteryBars(group.pattern.exampleSentences, group.groupIndex);
                                    return (
                                        <div key={group.key} className="flex flex-col gap-1.5 pb-2">
                                        <button
                                            type="button"
                                            onClick={() => startSession(group)}
                                            className="flex w-full flex-col gap-3.5 rounded-[18px] border border-line bg-surface px-[18px] py-4 text-left transition-[border-color,transform] duration-150 active:scale-[0.985] hover:border-accent/50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent lg:px-[22px] lg:py-5"
                                        >
                                            <span className="flex w-full items-start justify-between gap-3">
                                                <span className="flex min-w-0 flex-col gap-1">
                                                    <span lang="en" className="font-reading text-xl leading-tight text-ink break-words lg:text-[22px]">{group.pattern.text}</span>
                                                    <span className="text-[13px] text-muted">第 {group.groupIndex + 1} 組・待練 {group.items.length} 句</span>
                                                </span>
                                                <ChevronRight size={18} className="mt-1 shrink-0 text-muted" aria-hidden="true" />
                                            </span>
                                            <span className="flex w-full items-center gap-3">
                                                <MasteryBars bars={bars} size="sm" />
                                                <span className="shrink-0 text-xs text-muted tabular-nums">待練平均 {group.avgMastery} / 1000</span>
                                            </span>
                                        </button>
                                        {autoButtons(`${group.pattern.text}（第 ${group.groupIndex + 1} 組）`, (order) => startAuto(order === 'random' ? '自動・隨機' : '自動・順序', [], [group], order))}
                                        </div>
                                    );
                                })}
                            </div>
                        </section>
                    )}
                </div>

                <aside className="hidden flex-col gap-4 xl:flex">
                    {maintenanceSection}
                    {reviewGroups.length > 0 && (
                        <p className="text-pretty text-[13px] leading-relaxed text-muted">每組的小長條是 10 句的熟練度；滿 1000 變成金色。</p>
                    )}
                </aside>
            </div>
        </div>
    );
}
