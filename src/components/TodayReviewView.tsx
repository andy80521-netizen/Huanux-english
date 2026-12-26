import React, { useEffect, useState } from 'react';
import { collection, onSnapshot } from 'firebase/firestore';
import { AlertCircle, Loader2, Play, CalendarClock } from 'lucide-react';
import { db, auth, appId } from '../firebase';
import type { LanguagePattern } from '../types';
import Button from './ui/Button';
import { todayDueList, upcomingList } from '../utils/todayDue';
import { getUsageCount, getPatternStage } from '../utils/patternStage';
import { getSydneyDateString } from '../utils/sydneyTime';
import { REVIEW_INTERVALS } from '../utils/patternReview';
import { REVAMP_START } from '../constants';

// 今日複習（語言模型改版 ④ E；docs/plans/lm-revamp.md）：只看句型的間隔複習排程（review），
// 到期的句型在「情境接話」裡自由使用就算複習

interface Props {
    tabs?: React.ReactNode;
    /** 切到「情境接話」分頁 */
    onStartDialogue?: () => void;
    /** 打開句型詳情 */
    onOpenPattern?: (id: string) => void;
}

export default function TodayReviewView({ tabs, onStartDialogue, onOpenPattern }: Props) {
    const [patterns, setPatterns] = useState<LanguagePattern[]>([]);
    const [loading, setLoading] = useState(true);
    // 監聽失敗（Firestore 會結束這個監聽）：沒有資料時顯示錯誤與重試，已有資料就保留畫面
    const [loadError, setLoadError] = useState(false);
    const [retryKey, setRetryKey] = useState(0);
    const [user, setUser] = useState(auth.currentUser);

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
        const ref = collection(db, `artifacts/${appId}/users/${user.uid}/languagePatterns`);
        const unsubscribe = onSnapshot(ref, (snapshot) => {
            const loaded: LanguagePattern[] = [];
            snapshot.forEach((d) => { loaded.push({ id: d.id, ...d.data() } as LanguagePattern); });
            setPatterns(loaded);
            setLoading(false);
        }, (error) => {
            console.error('[監聽來源:TodayReviewView-languagePatterns]', error);
            setLoadError(true);
            setLoading(false);
        });
        return () => unsubscribe();
    }, [user, retryKey]);

    const shell = (body: React.ReactNode) => (
        <div className="flex h-full flex-col overflow-y-auto px-5 pt-4 sm:px-8 lg:px-14 lg:pt-9">
            {tabs && <div className="lg:flex lg:justify-end">{tabs}</div>}
            {body}
        </div>
    );

    if (user && loadError && patterns.length === 0) {
        return shell(
            <div role="alert" className="flex flex-1 flex-col items-center justify-center gap-4 text-center text-[15px] text-muted">
                <AlertCircle size={36} className="text-danger" aria-hidden="true" />
                <p className="max-w-sm leading-relaxed">讀取句型失敗，請檢查網路後再試一次</p>
                <Button variant="secondary" onClick={() => setRetryKey((k) => k + 1)}>重試</Button>
            </div>
        );
    }

    if (!user || (loading && patterns.length === 0)) {
        return shell(
            <div className="flex flex-1 items-center justify-center text-[15px] text-muted">
                {!user ? <p>請先登入以檢視今日複習</p> : (
                    <p className="flex items-center gap-2"><Loader2 size={18} className="animate-spin text-accent" aria-hidden="true" />載入中...</p>
                )}
            </div>
        );
    }

    const now = Date.now();
    const due = todayDueList(patterns, now, REVAMP_START);
    const upcoming = upcomingList(patterns, now, REVAMP_START);
    const practicing = patterns.filter(p => (p.exampleSentences || []).some(s => s.checked)).length;
    const intervalOf = (p: LanguagePattern) => {
        const lv = Math.min(REVIEW_INTERVALS.length - 1, Math.max(0, Number(p.review?.level) || 0));
        return REVIEW_INTERVALS[lv];
    };

    return shell(
        <div className="flex flex-col gap-7 pb-10 pt-2">
            <section className="flex flex-col gap-2">
                <h1 className="text-[22px] font-bold tracking-wide text-ink lg:text-[26px]">今日複習</h1>
                <p className="text-sm leading-relaxed text-muted">
                    {due.length > 0
                        ? `今天有 ${due.length} 個句型到期。在情境接話裡自由用到它們、用對就算複習。`
                        : practicing > 0 ? '今天沒有到期的句型。想多練的話，情境接話隨時都可以玩。' : '還沒有正在練習的句型：先到句型庫造一句。'}
                </p>
                {practicing > 0 && (
                    <div className="mt-2">
                        <Button size="lg" icon={<Play size={18} aria-hidden="true" />} onClick={onStartDialogue}>開始情境接話</Button>
                    </div>
                )}
            </section>

            {due.length > 0 && (
                <section className="flex flex-col gap-1">
                    <h2 className="pb-1 text-[13px] font-medium text-muted">今天到期</h2>
                    <ul className="flex flex-col">
                        {due.map(({ pattern: p, overdue, overdueDays }) => {
                            const stage = getPatternStage(p);
                            return (
                                <li key={p.id} className="border-t border-line">
                                    <button type="button" onClick={() => onOpenPattern?.(p.id)} className="flex w-full items-start gap-3 py-3 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
                                        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                                            <span lang="en" className="font-reading text-[18px] leading-snug text-ink break-words">{p.text}</span>
                                            {p.meaningZh && <span className="text-xs text-muted">{p.meaningZh}</span>}
                                        </div>
                                        <div className="flex shrink-0 flex-col items-end gap-1">
                                            <span className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium ${stage.className}`}>{stage.label}</span>
                                            {overdue
                                                ? <span className="text-[11px] font-medium text-danger">過期 {overdueDays} 天</span>
                                                : <span className="text-[11px] text-muted tabular-nums">活用度 {getUsageCount(p)}</span>}
                                        </div>
                                    </button>
                                </li>
                            );
                        })}
                    </ul>
                </section>
            )}

            {upcoming.length > 0 && (
                <section className="flex flex-col gap-1">
                    <h2 className="flex items-center gap-1.5 pb-1 text-[13px] font-medium text-muted"><CalendarClock size={14} aria-hidden="true" />接下來</h2>
                    <ul className="flex flex-col">
                        {upcoming.map(({ pattern: p, dueAt }) => (
                            <li key={p.id} className="flex items-center justify-between gap-3 border-t border-line py-2.5">
                                <span lang="en" className="min-w-0 truncate font-reading text-[16px] text-ink">{p.text}</span>
                                <span className="shrink-0 text-[12px] text-muted tabular-nums">{getSydneyDateString(dueAt)}・間隔 {intervalOf(p)} 天</span>
                            </li>
                        ))}
                    </ul>
                </section>
            )}
        </div>
    );
}
