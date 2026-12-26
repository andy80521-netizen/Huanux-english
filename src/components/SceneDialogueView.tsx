import React, { useEffect, useMemo, useRef, useState } from 'react';
import { collection, onSnapshot } from 'firebase/firestore';
import { Mic, Loader2, Play, Square, Volume2, Lightbulb, ChevronRight, RotateCcw, BookmarkPlus, Check, Eye } from 'lucide-react';
import { db, auth, appId } from '../firebase';
import type { LanguagePattern, Scene } from '../types';
import Button from './ui/Button';
import IconButton from './ui/IconButton';
import { createMicSession, type MicSession } from '../utils/micSession';
import { createSceneRecorder } from '../utils/sceneRecorder';
import { createSceneGame, canStartGame, pickGameScenes, IMAGES_PER_GAME, type GameView, type SceneGame, type TurnLog } from '../utils/sceneGame';
import { getSpeechUrl } from '../services/speech';
import { transcribeRecordingDetailed } from '../services/gemini';
import { recordPatternResults } from '../services/patternReviewWrites';
import { requestSceneOpener, requestSceneTurn, loadScenes, markSceneUsed, saveSceneSession, saveSceneUsage } from '../services/sceneDialogue';
import { REVAMP_START } from '../constants';
import { effectiveTier, type EarnedTier } from '../utils/patternStage';
import { SILENT_AUDIO } from '../utils';

// 情境接話（語言模型改版 docs/plans/lm-revamp.md D；第 ③b 批）

const VERDICT_LABEL: Record<string, { text: string; cls: string }> = {
    correct: { text: '✅ 用對', cls: 'text-accent' },
    better: { text: '🟡 用對，有更好的說法', cls: 'text-warn' },
    wrong: { text: '❌ 用錯', cls: 'text-danger' },
};
const WRONG_LABEL: Record<string, string> = { structure: '結構', meaning: '意思', timing: '時機' };

export default function SceneDialogueView({ tabs }: { tabs?: React.ReactNode }) {
    const [patterns, setPatterns] = useState<LanguagePattern[]>([]);
    const [scenes, setScenes] = useState<Scene[]>([]);
    const [scenesLoaded, setScenesLoaded] = useState(false);
    const [auto, setAuto] = useState(true);
    const [view, setView] = useState<GameView | null>(null);
    const [showText, setShowText] = useState(false);
    const [showZh, setShowZh] = useState(false);
    const patternsRef = useRef(patterns);
    patternsRef.current = patterns;
    const scenesRef = useRef(scenes);
    scenesRef.current = scenes;
    const audioRef = useRef<HTMLAudioElement>(null);
    // 麥克風不在進分頁時預先開啟（這是分頁層級的畫面）：按「開始一局」才開，結束或離開就釋放（審查 🟠）
    const micRef = useRef<MicSession | null>(null);
    if (!micRef.current) {
        micRef.current = createMicSession({
            getUserMedia: () => navigator.mediaDevices.getUserMedia({ audio: true, video: false }),
            createAudioContext: () => {
                const Ctx = window.AudioContext || (window as any).webkitAudioContext;
                return new Ctx();
            },
        });
    }
    const mic = micRef.current;
    useEffect(() => () => mic.release(), [mic]);
    const recorder = useMemo(() => createSceneRecorder(mic), [mic]);
    const [starting, setStarting] = useState(false);
    // 開局時每個句型的勳章：結算時比較，列出這局新拿到的勳章（語言模型改版 ④）
    const tiersAtStartRef = useRef<Record<string, EarnedTier | null>>({});
    const gameRef = useRef<SceneGame | null>(null);

    // 句型（正在練習的句型、到期清單都從這裡算）
    useEffect(() => {
        const user = auth.currentUser;
        if (!user) return;
        const unsub = onSnapshot(collection(db, `artifacts/${appId}/users/${user.uid}/languagePatterns`), (snap) => {
            setPatterns(snap.docs.map(d => ({ ...(d.data() as any), id: d.id })));
        }, (err) => console.error('[監聽來源:SceneDialogueView-languagePatterns]', err));
        return () => unsub();
    }, []);
    useEffect(() => {
        loadScenes().then(setScenes).catch(err => console.warn('[情境接話] 讀取情境庫失敗:', err)).finally(() => setScenesLoaded(true));
    }, []);

    if (!gameRef.current) {
        gameRef.current = createSceneGame({
            now: () => Date.now(),
            anchor: REVAMP_START,
            patterns: () => patternsRef.current,
            scenes: () => scenesRef.current,
            opener: requestSceneOpener,
            judge: requestSceneTurn,
            transcribe: async (blob) => (await transcribeRecordingDetailed(new File([blob], 'scene.webm', { type: blob.type }))).text,
            speechUrl: (text) => getSpeechUrl(text),
            play: (url, onEnded) => {
                const el = audioRef.current;
                if (!el) { onEnded(); return; }
                el.onended = () => { el.onended = null; onEnded(); };
                el.src = url;
                el.currentTime = 0;
                el.play().catch(() => { el.onended = null; onEnded(); });
            },
            stopPlay: () => { const el = audioRef.current; if (el) { el.onended = null; el.pause(); } },
            listen: (req) => recorder.listen(req),
            cancelListen: () => recorder.cancel(),
            recordResults: (results, turnId) => recordPatternResults(results, turnId, REVAMP_START),
            saveSession: saveSceneSession,
            saveUsage: saveSceneUsage,
            markSceneUsed,
            setTimer: (fn, ms) => window.setTimeout(fn, ms),
            clearTimer: (id) => window.clearTimeout(id),
            onChange: (v) => setView(v),
            randomId: () => Math.random().toString(36).slice(2, 8),
        });
    }
    const game = gameRef.current;
    const phase = view?.phase ?? 'idle';
    const playing = !!view && !['idle', 'summary', 'stopped', 'error'].includes(phase);

    // 離開畫面 → 結束這一局
    useEffect(() => () => { gameRef.current?.stop(); }, []);
    // 一局結束就釋放麥克風（iPhone 不會一直亮麥克風指示、壓低其他 App 的音量）
    useEffect(() => { if (phase === 'summary' || phase === 'stopped' || phase === 'error') mic.release(); }, [phase, mic]);
    // 換到下一輪時收起文字
    useEffect(() => { setShowText(false); setShowZh(false); }, [view?.imageIndex, view?.turnIndex]);

    // 整局不讓螢幕自動鎖定；回前景重新申請（盤點 I-8）
    useEffect(() => {
        if (!playing) return;
        let lock: { release: () => Promise<void> } | null = null;
        let done = false;
        const nav = navigator as Navigator & { wakeLock?: { request: (type: 'screen') => Promise<{ release: () => Promise<void> }> } };
        const request = () => {
            if (!nav.wakeLock || done) return;
            nav.wakeLock.request('screen').then((l) => { if (done) l.release().catch(() => {}); else lock = l; }).catch(() => {});
        };
        request();
        // 切到背景（拉下通知中心、來電）：暫停這一局，回來按「繼續」；iPhone 有時只送 pagehide
        const onHide = () => gameRef.current?.pause('已暫停（切到背景），按「繼續」接著玩');
        const onVis = () => {
            if (document.visibilityState === 'visible') request();
            else onHide();
        };
        document.addEventListener('visibilitychange', onVis);
        window.addEventListener('pagehide', onHide);
        return () => {
            done = true;
            document.removeEventListener('visibilitychange', onVis);
            window.removeEventListener('pagehide', onHide);
            lock?.release().catch(() => {});
        };
    }, [playing]);

    /** 點擊當下解鎖播放與麥克風（iPhone 只允許點擊時）；開局預載 5 張圖，最多等 3 秒（盤點 I-4、I-9） */
    const unlock = () => {
        const el = audioRef.current;
        let p: Promise<unknown> = Promise.resolve();
        if (el) {
            el.onended = null;
            el.src = SILENT_AUDIO;
            p = el.play().then(() => el.pause()).catch(() => {});
        }
        mic.resume();
        void mic.acquire().then(() => mic.resume()).catch(() => { /* 開始錄音時再回報 */ });
        return p;
    };
    const handleStart = async () => {
        if (starting) return;
        const unlocked = unlock();
        setStarting(true);
        const picks = pickGameScenes(scenesRef.current).filter(p => !p.textOnly);
        const preload = Promise.all(picks.map(p => new Promise<void>(res => {
            const img = new Image();
            img.onload = img.onerror = () => res();
            img.src = p.scene.imageUrl!;
        })));
        tiersAtStartRef.current = Object.fromEntries(patternsRef.current.map(p => [p.id, effectiveTier(p)]));
        try {
            await Promise.race([Promise.all([preload, unlocked]), new Promise(r => setTimeout(r, 3000))]);
            await game.start(auto);
        } finally {
            setStarting(false);
        }
    };
    const handleResume = () => { void unlock(); game.resume(); };
    const canReplay = !!view?.partnerEn && ['ready', 'feedback', 'paused'].includes(phase);

    const canStart = canStartGame(patterns);
    const imageCount = pickGameScenes(scenes).filter(p => !p.textOnly).length;

    return (
        <div className="flex h-full flex-col overflow-y-auto px-5 pt-4 sm:px-8 lg:px-14 lg:pt-9">
            {tabs && <div className="mb-4">{tabs}</div>}
            <audio ref={audioRef} playsInline preload="auto" className="hidden" />

            {(!view || phase === 'idle' || phase === 'stopped' || phase === 'error') && (
                <div className="flex flex-col gap-4 pb-8">
                    <h2 className="text-[26px] font-bold tracking-wide text-ink">情境接話</h2>
                    <p className="text-sm text-muted">看情境圖片、聽對方說一句話，用你正在練習的任何句型自然地接話。一局 {IMAGES_PER_GAME} 張圖，每張來回 2～3 句。AI 會判斷你用到哪些句型、有沒有用對。</p>
                    {view?.error && <p className="text-sm text-danger">{view.error}</p>}
                    {!canStart && <p className="text-sm text-warn">還沒有正在練習的句型：先到句型庫造一句，再來玩情境接話</p>}
                    {scenesLoaded && canStart && imageCount < IMAGES_PER_GAME && <p className="text-[13px] text-muted">情境圖還在背景產生中，不足的會用文字情境卡代替</p>}
                    <label className="flex items-center gap-2 text-sm text-ink">
                        <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} />
                        自動模式（對方說完自動錄音、講完自動送出）
                    </label>
                    <Button size="lg" icon={starting ? <Loader2 size={18} className="animate-spin" /> : <Play size={18} />} disabled={!canStart || !scenesLoaded || starting} onClick={handleStart}>{starting ? '準備中…' : '開始一局'}</Button>
                </div>
            )}

            {view && playing && (
                <div className="flex flex-col gap-4 pb-8">
                    <div className="flex items-center justify-between">
                        <span className="text-[13px] text-muted tabular-nums">第 {view.imageIndex + 1}／{view.imageCount} 張・第 {view.turnIndex + 1} 句</span>
                        <Button size="sm" variant="secondary" icon={<Square size={14} />} onClick={() => game.stop()}>停止</Button>
                    </div>

                    {view.scene && (view.textOnly || !view.scene.imageUrl ? (
                        <div className="rounded-2xl border border-line bg-surface-2 p-5">
                            <p className="text-xs font-medium text-muted">情境</p>
                            <p className="font-reading text-[22px] leading-snug text-ink">{view.scene.titleZh}</p>
                            <p className="text-sm text-muted">{view.scene.settingZh}</p>
                        </div>
                    ) : (
                        <div className="flex flex-col gap-1.5">
                            <img src={view.scene.imageUrl} alt={view.scene.titleZh} className="aspect-[4/3] w-full rounded-2xl object-cover" />
                            <p className="text-[13px] text-muted">{view.scene.titleZh}：{view.scene.settingZh}</p>
                        </div>
                    ))}

                    {/* 對方說 */}
                    <div className="flex flex-col gap-2 rounded-2xl border border-line bg-surface p-4">
                        <div className="flex items-center justify-between">
                            <span className="text-xs font-medium text-muted">對方說</span>
                            <div className="flex gap-1">
                                <IconButton aria-label="再聽一次" onClick={() => game.replay()} disabled={!canReplay}><Volume2 size={18} /></IconButton>
                                <IconButton aria-label="看文字" onClick={() => setShowText(true)} disabled={!view.partnerEn}><Eye size={18} /></IconButton>
                            </div>
                        </div>
                        {view.thinking && phase === 'loading' && <p aria-live="polite" className="flex items-center gap-2 text-sm text-muted"><Loader2 size={16} className="animate-spin" />對方在想…</p>}
                        {view.partnerEn && (view.showPartnerText || showText) && (
                            <p className="font-reading text-[22px] leading-snug text-ink break-words">{view.partnerEn}</p>
                        )}
                        {view.partnerEn && !(view.showPartnerText || showText) && phase !== 'loading' && <p className="text-sm text-muted">（先用聽的；聽不懂可以按「看文字」）</p>}
                        {view.partnerZh && (view.showPartnerText || showText) && (
                            showZh ? <p className="text-sm text-muted">{view.partnerZh}</p>
                                : <button type="button" className="self-start text-[13px] text-accent" onClick={() => setShowZh(true)}>看中文</button>
                        )}
                    </div>

                    {/* 提示：今天到期的句型（只算看過的那個） */}
                    {view.targets.length > 0 && ['partner', 'ready', 'listening'].includes(phase) && (
                        <div className="flex flex-wrap items-center gap-2">
                            <Lightbulb size={16} className="text-gold" />
                            {view.targets.map((t, i) => view.hinted.includes(t.id)
                                ? <span key={t.id} className="rounded-full bg-accent-soft px-3 py-1 text-[13px] text-ink">{t.text}{t.meaningZh ? `（${t.meaningZh}）` : ''}</span>
                                : <button key={t.id} type="button" aria-label={`看第 ${i + 1} 個句型的提示`} className="rounded-full border border-line px-3 py-1 text-[13px] text-accent" onClick={() => game.hint(t.id)}>看提示</button>)}
                        </div>
                    )}

                    {phase === 'ready' && <Button size="lg" icon={<Mic size={18} />} onClick={() => game.record()}>開始說</Button>}
                    {phase === 'listening' && (
                        <div className="flex flex-col items-center gap-2">
                            <p className="flex items-center gap-2 text-sm text-accent"><Mic size={16} />聆聽中…（講完自動停止）</p>
                            <Button size="sm" variant="secondary" onClick={() => recorder.stopNow()}>說完了</Button>
                        </div>
                    )}
                    {phase === 'judging' && <p aria-live="polite" className="flex items-center justify-center gap-2 text-sm text-muted"><Loader2 size={16} className="animate-spin text-accent" />判斷中…</p>}
                    {phase === 'paused' && (
                        <div className="flex flex-col gap-2">
                            <p className="text-sm text-danger">{view.notice}</p>
                            <Button icon={<RotateCcw size={16} />} onClick={handleResume}>繼續</Button>
                        </div>
                    )}
                    {phase === 'feedback' && view.lastTurn && (
                        <div className="flex flex-col gap-3">
                            <TurnFeedback turn={view.lastTurn} />
                            <Button icon={<ChevronRight size={16} />} onClick={() => game.next()}>{view.auto ? '立即下一句' : '下一句'}</Button>
                        </div>
                    )}
                </div>
            )}

            {view && phase === 'summary' && (
                <Summary view={view} starting={starting} newBadges={patterns.filter(p => {
                    const before = tiersAtStartRef.current[p.id];
                    const now = effectiveTier(p);
                    return p.id in tiersAtStartRef.current && now && now !== before;
                }).map(p => ({ id: p.id, text: p.text, tier: effectiveTier(p)! }))} onSave={(t, pid, text) => { void game.saveUsage(t, pid, text); }} onRetry={(t) => { void game.retrySave(t); }} onAgain={handleStart} />
            )}
        </div>
    );
}

function TurnFeedback({ turn }: { turn: TurnLog }) {
    return (
        <div className="flex flex-col gap-1.5 border-l border-line py-2 pl-4">
            {turn.transcript && <p className="text-sm text-ink">你說：{turn.transcript}</p>}
            {turn.noContent && <p className="text-sm text-muted">這一輪沒有開口</p>}
            {turn.recognitionSuspect && <p className="text-[13px] text-muted">語音辨識可能聽錯了，這一輪不判用錯</p>}
            {turn.used.length === 0 && !turn.noContent && turn.transcript && <p className="text-[13px] text-muted">這句沒有用到正在練習的句型</p>}
            {turn.used.map(u => (
                <div key={u.patternId} className="flex flex-col">
                    <span className={`text-sm ${VERDICT_LABEL[u.verdict]?.cls || 'text-ink'}`}>{VERDICT_LABEL[u.verdict]?.text}：{u.text}{u.hinted ? '（看過提示）' : ''}{u.wrongType ? `・${WRONG_LABEL[u.wrongType] || ''}` : ''}</span>
                    {u.corrected && <span className="text-[13px] text-ink">更好的說法：{u.corrected}</span>}
                    {u.noteZh && <span className="text-[13px] text-muted">{u.noteZh}</span>}
                </div>
            ))}
            {!turn.replyFits && turn.replyNoteZh && <p className="text-[13px] text-warn">接不上：{turn.replyNoteZh}</p>}
            {turn.toneNoteZh && <p className="text-[13px] text-muted">語氣提醒：{turn.toneNoteZh}</p>}
            {turn.betterReplyEn && <p className="text-[13px] text-muted">更自然的回法：{turn.betterReplyEn}</p>}
            {turn.error && <p className="text-[13px] text-danger">{turn.error}</p>}
        </div>
    );
}

const TIER_ZH: Record<EarnedTier, string> = { usable: '可用', proficient: '熟練', mastered: '精通' };

function Summary({ view, starting, newBadges, onSave, onRetry, onAgain }: { view: GameView; starting: boolean; newBadges: { id: string; text: string; tier: EarnedTier }[]; onSave: (turnId: string, patternId: string, text: string) => void; onRetry: (turnId: string) => void; onAgain: () => void }) {
    const ok = view.turns.flatMap(t => t.used.filter(u => u.verdict !== 'wrong')).length;
    return (
        <div className="flex flex-col gap-4 pb-10">
            <h2 className="text-[26px] font-bold tracking-wide text-ink">這一局結束了</h2>
            <p className="text-sm text-muted">共 {view.turns.length} 句，用對 {ok} 次句型</p>
            {view.notice && <p className="text-sm text-danger">{view.notice}</p>}
            {newBadges.length > 0 && (
                <div className="flex flex-col gap-1.5 rounded-2xl border border-gold/35 bg-gold/12 p-4">
                    <p className="text-sm font-bold text-gold">這局拿到新勳章</p>
                    {newBadges.map(b => <p key={b.id} className="text-[13px] text-ink"><span lang="en" className="font-reading">{b.text}</span>：{TIER_ZH[b.tier]}</p>)}
                </div>
            )}
            {view.turns.map(t => (
                <div key={t.turnId} className="flex flex-col gap-1.5 rounded-2xl border border-line bg-surface p-4">
                    <p className="text-[13px] text-muted">對方：{t.partnerEn}</p>
                    <TurnFeedback turn={t} />
                    {t.saveFailed && <Button size="sm" variant="secondary" icon={<RotateCcw size={14} />} onClick={() => onRetry(t.turnId)}>進度沒有存到，重新儲存</Button>}
                    {t.used.length > 1 && <p className="text-[13px] text-muted">這句用到 {t.used.length} 個句型，選一個存進句庫</p>}
                    {t.used.map(u => {
                        const key = `${t.turnId}_${u.patternId}`;
                        // 用錯又沒有修正句時不存（不把錯的句子當成範例）
                        const text = u.verdict === 'correct' ? t.transcript : (u.corrected || (u.verdict === 'better' ? t.transcript : ''));
                        const saved = view.savedUsages.includes(key);
                        const saving = view.savingUsages.includes(key);
                        const otherTaken = [...view.savedUsages, ...view.savingUsages].some(k => k !== key && k.startsWith(`${t.turnId}_`));
                        if (!text || (otherTaken && !saved)) return null;
                        return (
                            <Button key={key} size="sm" variant="secondary" disabled={saved || saving}
                                icon={saved ? <Check size={14} /> : saving ? <Loader2 size={14} className="animate-spin" /> : <BookmarkPlus size={14} />}
                                onClick={() => onSave(t.turnId, u.patternId, text)}>
                                {saved ? '已存進句庫' : `存進「${u.text}」的句庫`}
                            </Button>
                        );
                    })}
                </div>
            ))}
            {view.dueNotUsed.length > 0 && (
                <div className="flex flex-col gap-1.5">
                    <p className="text-sm font-medium text-ink">到期但這局沒用到</p>
                    {view.dueNotUsed.map(d => <p key={d.id} className="text-[13px] text-muted">{d.text}</p>)}
                </div>
            )}
            <Button size="lg" icon={starting ? <Loader2 size={16} className="animate-spin" /> : <RotateCcw size={16} />} disabled={starting} onClick={onAgain}>再玩一局</Button>
        </div>
    );
}
