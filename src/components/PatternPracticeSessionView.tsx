import React, { useState, useRef, useEffect } from 'react';
import { LanguagePattern, PatternExampleSentence } from '../types';
import { getSupportedMimeType } from '../utils/mediaRecorder';
import { transcribeRecordingDetailed } from '../services/gemini';
import { shouldStopForSilence } from '../utils/silenceDetection';
import { transcriberLabel } from '../utils/transcriber';
import { practiceDurationSec } from '../utils/recordingTiming';
import { calculateFinalScores, canAccumulatePattern, compareWords, PATTERN_STRICT_MAX_WORDS, PracticeScores } from '../utils/scoring';
import { useMicSession, waitForMicLive, micSampler, logMicLive, MicReleasedError, KEEP_MIC_OPEN } from '../utils/micSession';
import { needsNewCue, cueDisplay, buildWordBank, canAccumulateWithHint, PracticeCue } from '../utils/practiceCue';
import WordDiffView from './WordDiffView';
import { generateAndSavePracticeCue } from '../services/practicePrompts';
import { requestPracticeImages } from '../services/practiceImage';
import { getSpeechUrl, prefetchSpeech } from '../services/speech';
import { auth } from '../firebase';
import { updatePatternSentences } from '../services/sentenceWrites';
import { Mic, Loader2, RefreshCw, ChevronRight, Check, ChevronLeft, Volume2, RotateCcw, AlertCircle, Lightbulb, Eye } from 'lucide-react';
import Button from './ui/Button';
import IconButton from './ui/IconButton';
import ProgressBar from './ui/ProgressBar';
import { countUpValue } from '../utils/countUp';
import { isSydneyDateReached, addSydneyCalendarDays, getSydneyCalendarDaysDiff } from '../utils/sydneyTime';
import { SILENT_AUDIO } from '../utils';
import { SILENT_VOICED_MS } from '../utils/autoShadowing';
import { AUTO_REVIEW_CUE_TIMEOUT_MS, AUTO_REVIEW_MAX_RECORD_MS, AUTO_REVIEW_SCORE_TIMEOUT_MS, AutoReviewPhase } from '../utils/autoReview';
import { Square, SkipForward, Play } from 'lucide-react';
import { isMicSignal, isSameCommittedMastery } from '../utils/autoReviewGuards';

/** 自動模式：題目語音沒有正常結束時最多等多久就開始錄音（docs/plans/auto-review-fixes.md #12） */
const AUTO_PROMPT_FALLBACK_MS = 15000;

/** 自動練習（docs/plans/review-auto-and-proverb.md A 段）：練習畫面回報給今日複習的事件 */
export type AutoReviewEvent =
  | { type: 'submitted' }
  | { type: 'scored'; passed: boolean; total: number; gained: number }
  | { type: 'scoreFailed' }
  | { type: 'silent' }
  | { type: 'cueFailed' }
  | { type: 'micFailed'; denied?: boolean }
  | { type: 'playbackDone' };

/** 今日複習傳給練習畫面的自動練習狀態；流程控制在 utils/autoReview.ts */
export interface AutoReviewBridge {
  /** 顯示開始畫面（第一次「開始」或停止後「繼續」）：iPhone 要在這一下解鎖播放器與麥克風 */
  showIntro: boolean;
  introLabel: string;
  title: string;
  total: number;
  /** 目前作答的編號；換成新的編號就開始這一句，null＝停止 */
  token: string | null;
  phase: AutoReviewPhase;
  countdown: number;
  onStart: () => void;
  onStop: () => void;
  onSkip: () => void;
  onEvent: (token: string, event: AutoReviewEvent) => void;
  /** 產生題目交給今日複習統一管理：同一句進行中的請求跨場次共用，不重複呼叫 AI（docs/plans/auto-review-fixes.md #14） */
  requestCue?: (patternId: string, sentenceId: string, sentenceText: string, patternText: string) => Promise<PracticeCue & { cueVerified: boolean }>;
}

interface Props {
  pattern: LanguagePattern;
  sentenceIndex: number;
  groupIndex?: number;
  onBack: () => void;
  onNext: () => void;
  isLastSentence: boolean;
  progressLabel?: string;
  onScored?: (sentenceId: string, total: number, isExact: boolean) => void; // 每次評分完成時回報（維持複習用）；isExact＝一字不差
  /** 進度（今日複習用）：畫在頁首下方的細線 */
  progress?: { done: number; total: number };
  /** 熟練度真的寫入後回報（今日複習的完成畫面用）；只在寫入成功時呼叫 */
  onMasteryUpdated?: (sentenceId: string, before: number, after: number) => void;
  /** 自動練習（今日複習）；沒有＝手動練習，行為不變 */
  auto?: AutoReviewBridge;
}

/** 系統是否開啟「減少動態效果」（分數跑動是 JS，全域 CSS 規則管不到，要自己判斷） */
const prefersReducedMotion = () => {
    try { return !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches; } catch { return false; }
};

type SessionState = 'idle' | 'recording' | 'scoring' | 'scored' | 'scoreError';


function calculateMasteryAfterAttempt(
  currentMastery: number,
  nextAvailableAt: number | undefined,
  scoreTotal: number,
  now: number
): {
  newMastery: number;
  newNextAvailableAt: number | undefined;
  isBlockedByTier: boolean;
} {
  let currentTierLimit = 1000;
  let waitDays = 0;

  if (currentMastery < 250) {
    currentTierLimit = 250;
    waitDays = 2;
  } else if (currentMastery === 250) {
    if (nextAvailableAt === undefined || isSydneyDateReached(nextAvailableAt, now)) {
      currentTierLimit = 500;
      waitDays = 4;
    } else {
      currentTierLimit = 250;
    }
  } else if (currentMastery < 500) {
    currentTierLimit = 500;
    waitDays = 4;
  } else if (currentMastery === 500) {
    if (nextAvailableAt === undefined || isSydneyDateReached(nextAvailableAt, now)) {
      currentTierLimit = 750;
      waitDays = 8;
    } else {
      currentTierLimit = 500;
    }
  } else if (currentMastery < 750) {
    currentTierLimit = 750;
    waitDays = 8;
  } else if (currentMastery === 750) {
    if (nextAvailableAt === undefined || isSydneyDateReached(nextAvailableAt, now)) {
      currentTierLimit = 1000;
    } else {
      currentTierLimit = 750;
    }
  }

  const theoreticalScore = currentMastery + scoreTotal;

  if (theoreticalScore <= currentTierLimit) {
    return {
      newMastery: theoreticalScore,
      newNextAvailableAt: undefined,
      isBlockedByTier: false
    };
  } else {
    if (currentTierLimit === 1000) {
      return {
        newMastery: 1000,
        newNextAvailableAt: undefined,
        isBlockedByTier: false
      };
    }
    
    // hit limit
    const isAlreadyAtLimit = currentMastery === currentTierLimit;
    return {
      newMastery: currentTierLimit,
      newNextAvailableAt: isAlreadyAtLimit ? undefined : addSydneyCalendarDays(now, waitDays),
      isBlockedByTier: true
    };
  }
}

export default function PatternPracticeSessionView({ pattern, sentenceIndex, groupIndex, onBack, onNext, isLastSentence, progressLabel, onScored, progress, onMasteryUpdated, auto }: Props) {
    const [sessionState, setSessionState] = useState<SessionState>('idle');
    // 共用麥克風：進練習就暖機，離開練習才關（docs/plans/mic-warmup.md）
    const mic = useMicSession('語言模型練習');
    const [micPreparing, setMicPreparing] = useState(false);   // 按下錄音 → 麥克風確認收音之間
    const startingRef = useRef(false);                         // 防連按
    const [errorMsg, setErrorMsg] = useState<string | null>(null);
    const [scoreResult, setScoreResult] = useState<PracticeScores | null>(null);
    const [userText, setUserText] = useState<string>('');
    // 這次由哪個模型轉錄（結果頁小字顯示，診斷用）
    const [transcriber, setTranscriber] = useState('');
    const [currentMastery, setCurrentMastery] = useState<number>(0);
    const [tierBlockInfo, setTierBlockInfo] = useState<{ blocked: boolean, waitDays: number } | null>(null);
    const [isPromptReady, setIsPromptReady] = useState<boolean>(true);
    const [promptStatus, setPromptStatus] = useState<'idle' | 'generating' | 'error'>('idle');
    const [promptError, setPromptError] = useState<string | null>(null);
    const [generatedCue, setGeneratedCue] = useState<(PracticeCue & { cueVerified: boolean }) | null>(null);
    // 題目顯示依「開始練這一句時」的熟練度決定（念完分數上升也不會換題型）
    const [cueMastery, setCueMastery] = useState(0);
    const [showHint, setShowHint] = useState(false);        // 看提示：句型、中文意思（不影響熟練度）
    const [showWords, setShowWords] = useState(false);      // 看單字提示：看過這一句這次不加熟練度
    const [showEnText, setShowEnText] = useState(false);    // 英文題目「對方說」的文字（預設只播語音；「你想表達」一律顯示）
    const usedWordHintRef = useRef(false);
    const autoGeneratedForRef = useRef<string | null>(null);
    /** 正在產生題目的句子（patternId::sentenceId） */
    const generatingCueForRef = useRef<string | null>(null);
    const imageRequestedForRef = useRef<string | null>(null);
    const speechAudioRef = useRef<HTMLAudioElement>(null);
    const answerAudioUrlRef = useRef<string | null>(null);
    const sessionStateRef = useRef<SessionState>('idle');
    const [promptAudioUrls, setPromptAudioUrls] = useState<string[] | null>(null);
    const [promptAudioLoading, setPromptAudioLoading] = useState(false);
    /** promptAudioUrls 是哪一段題目文字的語音（自動練習要確定是這一句的才播） */
    const [promptAudioKey, setPromptAudioKey] = useState<string | null>(null);
    const [hasAnswerAudio, setHasAnswerAudio] = useState(false);
    // 結果畫面：這次真的寫入的熟練度增加量（>0 才顯示）、是否一字不差、總分跑動
    const [masteryGain, setMasteryGain] = useState<number | null>(null);
    const [lastExact, setLastExact] = useState(false);
    const [displayTotal, setDisplayTotal] = useState(0);
    const [showGain, setShowGain] = useState(false);

    const mediaRecorderRef = useRef<MediaRecorder | null>(null);
    const analyserRef = useRef<AnalyserNode | null>(null);
    const silenceTimerRef = useRef<number>(0);
    // 是否已經偵測到開口：開口前給較長的等待時間（回想句子），開口後中途停頓也不會太快被切斷
    const heardSpeechRef = useRef(false);
    const lastSoundAtRef = useRef(0);
    const requestAnimationFrameRef = useRef<number>(0);
    const audioChunksRef = useRef<Blob[]>([]);
    const recordingStartTimeRef = useRef<number>(0);
    const recordedAudioRef = useRef<HTMLAudioElement>(null);
    const playbackUrlRef = useRef<string | null>(null);
    const lastRecordingRef = useRef<{ blob: Blob; durationSec: number } | null>(null);
    /** 有這句的錄音可以重播（評分前一定先存下 lastRecordingRef） */
    const hasRecording = !!lastRecordingRef.current;
    /** 拿掉「麥克風音軌中斷」的監聽（docs/plans/auto-review-fixes.md #1） */
    const micLostCleanupRef = useRef<(() => void) | null>(null);
    /** 這次錄音的「麥克風中斷」處理（音量偵測發現 AudioContext 被系統暫停時呼叫；PR #60 審查） */
    const micLostRef = useRef<(() => void) | null>(null);
    /** 這次錄音是不是自動練習 */
    const recordingAutoRef = useRef(false);
    // 這次錄音「有聲音」累計的毫秒數（自動練習判斷沒有聲音）
    const voicedMsRef = useRef(0);
    const lastFrameAtRef = useRef(0);

    // ── 自動練習（docs/plans/review-auto-and-proverb.md A 段）──
    const isAuto = !!auto;
    const isAutoRef = useRef(isAuto);
    isAutoRef.current = isAuto;
    const autoRef = useRef(auto);
    autoRef.current = auto;
    /** 目前在跑的作答編號（auto.token 的鏡像，給非同步回呼核對） */
    const autoTokenRef = useRef<string | null>(null);
    const [autoStage, setAutoStage] = useState<{ token: string; stage: 'cue' | 'prompt' | 'recording' | 'done' } | null>(null);
    const autoStageRef = useRef(autoStage);
    autoStageRef.current = autoStage;
    const autoTimersRef = useRef<number[]>([]);
    const cueRetriedForRef = useRef<string | null>(null);
    const playbackDoneForRef = useRef<string | null>(null);
    const [autoNotice, setAutoNotice] = useState<string | null>(null);
    /** 題目語音播放失敗（被擋或網址失效）：自動練習改成顯示對方的話、等 1 秒再錄音（auto-review-fixes #8） */
    const speechFailedRef = useRef(false);
    /** 按「開始」時的靜音解鎖播放：播題目前要等它結束（否則它的 pause 會把題目停掉） */
    const autoUnlockRef = useRef<Promise<unknown>>(Promise.resolve());
    const clearAutoTimers = () => {
        autoTimersRef.current.forEach(id => window.clearTimeout(id));
        autoTimersRef.current = [];
    };
    const autoEmit = (token: string, event: AutoReviewEvent) => autoRef.current?.onEvent(token, event);

    const sentences = pattern.exampleSentences || [];
    const sentenceObj = sentences[sentenceIndex];
    // 目前這一句的鍵：非同步結果（題目、評分）回來時核對，晚到的不覆蓋新的一句
    const currentCueKeyRef = useRef('');
    currentCueKeyRef.current = sentenceObj ? `${pattern.id}::${sentenceObj.id}` : '';

    // 目前的題目（v2）：舊題目不用，等重新產生
    const cue: PracticeCue | null = generatedCue
        || (sentenceObj && !needsNewCue(sentenceObj)
            ? { situationZh: sentenceObj.situationZh || '', meaningZh: sentenceObj.meaningZh || '', partnerLineZh: sentenceObj.partnerLineZh, partnerLineEn: sentenceObj.partnerLineEn, meaningEn: sentenceObj.meaningEn }
            : null);
    // 當場產生的題目優先（Firestore 更新可能還沒回來）
    const cueVerified = generatedCue ? generatedCue.cueVerified : sentenceObj?.cueVerified;
    const hasEnglish = !!(cue?.partnerLineEn && cue?.meaningEn);
    const display = cueDisplay(cueMastery, hasEnglish);
    const wordBank = sentenceObj?.text ? buildWordBank(sentenceObj.text) : [];
    // 原句 3 個字以內要一字不差（docs/plans/whisper-reference.md）
    const strictSentence = !!sentenceObj?.text && compareWords('', sentenceObj.text).targetCount <= PATTERN_STRICT_MAX_WORDS;
    // 要朗讀的題目：只念「對方的話」（中文題目用中文、英文題目用英文）
    // 擁有者 2026-11-28：「你想說的意思」中英文都不播放，改成直接顯示在畫面上
    const promptTexts: string[] = (!cue ? [] : display.lang === 'en' ? [cue.partnerLineEn || ''] : [cue.partnerLineZh || '']).filter(Boolean);
    const hasPromptAudio = promptTexts.some(Boolean);
    const promptKey = promptTexts.join('\n');

    const stopSpeech = () => {
        const el = speechAudioRef.current;
        if (!el) return;
        el.onended = null;
        el.pause();
    };

    // 播放一段語音；播放失敗或播完時呼叫 onEnded（播放失敗會記在 speechFailedRef）
    const playSpeech = (url: string, onEnded?: () => void) => {
        const el = speechAudioRef.current;
        if (!el) {
            speechFailedRef.current = true;
            onEnded?.();
            return;
        }
        el.onended = onEnded ? () => { el.onended = null; onEnded(); } : null;
        el.src = url;
        el.currentTime = 0;
        el.play().catch(() => {
            speechFailedRef.current = true;
            el.onended = null;
            onEnded?.();
        });
    };

    // 依序播放多段語音（英文題目：對方的話 → 英文改寫）
    const playSequence = (urls: string[], onEnded?: () => void) => {
        const [first, ...rest] = urls;
        if (!first) { onEnded?.(); return; }
        playSpeech(first, rest.length ? () => playSequence(rest, onEnded) : onEnded);
    };

    // retry＝同一句「再念一次」：沿用剛產生的題目與題目難度，不重新決定
    const initPrompt = (retry = false) => {
        if (!sentenceObj) return;
        setIsPromptReady((retry && !!generatedCue) || !needsNewCue(sentenceObj));
        if (!retry) setCueMastery(sentenceObj.mastery || 0);
        setCurrentMastery(sentenceObj.mastery || 0);
        setMasteryGain(null);
    };

    const resetHints = () => {
        setShowHint(false);
        setShowWords(false);
        setShowEnText(false);
        usedWordHintRef.current = false;
    };

    const generatePrompts = async () => {
        if (!sentenceObj) return;
        // 晚到的題目（已經換到別句）不可覆蓋新的一句（Codex）；「產生中」也依句子判斷，
        // 上一句還在產生時，新的一句照樣可以開始產生（Codex 審查第 1 輪）
        const cueRequestKey = `${pattern.id}::${sentenceObj.id}`;
        if (generatingCueForRef.current === cueRequestKey) return;
        generatingCueForRef.current = cueRequestKey;
        setPromptStatus('generating'); setPromptError(null);
        try {
            const request = autoRef.current?.requestCue;
            const next = await (request
                ? request(pattern.id, sentenceObj.id, sentenceObj.text, pattern.text)
                : generateAndSavePracticeCue(pattern.id, sentenceObj.id, sentenceObj.text, pattern.text));
            if (currentCueKeyRef.current !== cueRequestKey) return;
            setGeneratedCue(next);
            setIsPromptReady(true);
            setPromptStatus('idle');
        } catch (err: any) {
            console.error('產生題目失敗:', err);
            if (currentCueKeyRef.current !== cueRequestKey) return;
            setPromptError(err?.message || '產生題目失敗，請稍後再試');
            setPromptStatus('error');
        } finally {
            if (generatingCueForRef.current === cueRequestKey) generatingCueForRef.current = null;
        }
    };

    useEffect(() => {
        stopSpeech();
        if (recordedAudioRef.current) {
            recordedAudioRef.current.pause();
            recordedAudioRef.current.currentTime = 0;
        }
        lastRecordingRef.current = null;
        if (playbackUrlRef.current) {
            URL.revokeObjectURL(playbackUrlRef.current);
            playbackUrlRef.current = null;
        }
        setSessionState('idle');
        setScoreResult(null);
        setUserText('');
        setErrorMsg(null);
        setTierBlockInfo(null);
        setPromptStatus('idle'); setPromptError(null); setGeneratedCue(null);
        resetHints();
        initPrompt();
    }, [pattern.id, sentenceIndex]);

    const cleanupAudio = () => {
        if (requestAnimationFrameRef.current) {
            cancelAnimationFrame(requestAnimationFrameRef.current);
            requestAnimationFrameRef.current = 0;
        }
        // 共用麥克風（docs/plans/mic-warmup.md）：只拆掉這次錄音的音量偵測，麥克風留到離開練習
        analyserRef.current = null;
        if (!KEEP_MIC_OPEN) mic.release();
    };

    useEffect(() => {
        return () => {
            // 離開頁面時若仍在錄音，先移除 onstop 再停止，避免離開後仍在背景評分並寫入分數
            if (mediaRecorderRef.current && mediaRecorderRef.current.state === 'recording') {
                mediaRecorderRef.current.onstop = null;
                mediaRecorderRef.current.stop();
            }
            recordedAudioRef.current?.pause();
            if (speechAudioRef.current) {
                speechAudioRef.current.onended = null;
                speechAudioRef.current.pause();
            }
            if (playbackUrlRef.current) {
                URL.revokeObjectURL(playbackUrlRef.current);
                playbackUrlRef.current = null;
            }
            cleanupAudio();
            clearAutoTimers();
            micLostCleanupRef.current?.();
        };
    }, []);

    useEffect(() => {
        sessionStateRef.current = sessionState;
    }, [sessionState]);

    // 題目朗讀：題目文字變了就取得語音，取得後在待機狀態自動播放一次（英文題目依序播放兩段）
    // （iPhone 在使用者點擊畫面前會擋下自動播放，第一題可能需要手動按「播放題目」）
    useEffect(() => {
        let cancelled = false;
        const key = promptKey;
        setPromptAudioUrls(null);
        const texts = promptKey ? promptKey.split('\n').filter(Boolean) : [];
        if (texts.length === 0) {
            setPromptAudioLoading(false);
            setPromptAudioKey(key);
            return;
        }
        setPromptAudioLoading(true);
        Promise.all(texts.map(t => getSpeechUrl(t))).then(results => {
            if (cancelled) return;
            setPromptAudioLoading(false);
            const urls = results.filter((u): u is string => !!u);
            setPromptAudioUrls(urls.length ? urls : null);
            setPromptAudioKey(key);
            // 自動練習：由流程控制播完才錄音，這裡不自己播（否則會播兩次）
            if (!isAutoRef.current && urls.length && sessionStateRef.current === 'idle') {
                playSequence(urls);
            }
        });
        return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [promptKey]);

    // 預先取得正確答案（原句）的語音，評分後播放
    useEffect(() => {
        let cancelled = false;
        answerAudioUrlRef.current = null;
        setHasAnswerAudio(false);
        const text = sentenceObj?.text;
        if (!text) return;
        getSpeechUrl(text).then(url => {
            if (cancelled) return;
            answerAudioUrlRef.current = url;
            setHasAnswerAudio(!!url);
        });
        return () => { cancelled = true; };
    }, [sentenceObj?.text]);

    useEffect(() => {
        // 用 patternId::sentenceId：句子 id 跨句型會重複（今日複習自動練習會連續練不同句型）
        const genKey = sentenceObj ? `${pattern.id}::${sentenceObj.id}` : '';
        if (!isPromptReady && sentenceObj && autoGeneratedForRef.current !== genKey) {
            autoGeneratedForRef.current = genKey;
            generatePrompts();
        }
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [isPromptReady, pattern.id, sentenceObj?.id]);

    // 進入練習時，幫這一組還沒有圖的句子補產看圖題圖片（同一組只觸發一次）
    useEffect(() => {
        const g = groupIndex ?? sentenceObj?.groupIndex;
        if (g === undefined || g === null) return;
        const key = `${pattern.id}::${g}`;
        if (imageRequestedForRef.current === key) return;
        imageRequestedForRef.current = key;
        const ids = (pattern.exampleSentences || []).filter(s => s.groupIndex === g).map(s => s.id);
        void requestPracticeImages(pattern.id, ids);
        // 同時預先產生這一組其他句子的題目與答案語音（目前這一句由下方當場取得）
        const others = (pattern.exampleSentences || []).filter(s => s.groupIndex === g && s.checked && s.id !== sentenceObj?.id);
        void prefetchSpeech(others.reduce<string[]>((acc, s) => acc.concat([s.partnerLineZh || '', s.partnerLineEn || '', s.text || '']), []));
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [pattern.id, groupIndex, sentenceObj?.groupIndex]);

    // ── 自動練習：一句的流程（題目 → 播對方的話 → 馬上錄音）；評分與播放在 runScoring ──
    /** 停止或換句：錄音中直接丟棄（不評分）；評分中照常完成（結果只回報、不前進） */
    const cancelAutoRecording = () => {
        const mr = mediaRecorderRef.current;
        if (mr) {
            mr.onstop = null;   // 一律先拿掉：stop() 之後、onstop 之前狀態已是 inactive（ai-lessons PR #50；auto-review-fixes #7）
            mr.onerror = null;
            if (mr.state === 'recording') mr.stop();
            cleanupAudio();
        }
        micLostCleanupRef.current?.();
        micLostCleanupRef.current = null;
        mediaRecorderRef.current = null;   // 等麥克風收音中的也一併取消（waitForMicLive 會看到）
        startingRef.current = false;
        setMicPreparing(false);
        if (sessionStateRef.current === 'recording') setSessionState('idle');
    };

    // 新的作答編號：開始這一句；null＝停止（宣告在換句重設之後，同一次更新時先重設再開始）
    useEffect(() => {
        const t = auto?.token ?? null;
        const prev = autoTokenRef.current;
        if (prev === t) return;
        clearAutoTimers();
        autoTokenRef.current = t;
        if (prev !== null) cancelAutoRecording();
        if (t === null) {
            setAutoStage(null);
            stopSpeech();
            recordedAudioRef.current?.pause();
            return;
        }
        setAutoNotice(null);
        setAutoStage({ token: t, stage: 'cue' });
        // 題目最多等 30 秒
        autoTimersRef.current.push(window.setTimeout(() => {
            const st = autoStageRef.current;
            if (autoTokenRef.current !== t || !st || st.token !== t || st.stage !== 'cue') return;
            setAutoStage({ token: t, stage: 'done' });
            setAutoNotice('題目產生失敗，這句略過');
            autoEmit(t, { type: 'cueFailed' });
        }, AUTO_REVIEW_CUE_TIMEOUT_MS));
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [auto?.token]);

    // 題目：準備好就去播題目；產生失敗 → 再試 1 次，仍失敗就略過
    useEffect(() => {
        if (!autoStage || autoStage.stage !== 'cue') return;
        if (autoStage.token !== autoTokenRef.current) return;   // 已換成別的作答（#9）
        const t = autoStage.token;
        if (isPromptReady && cue) { setAutoStage({ token: t, stage: 'prompt' }); return; }
        if (promptStatus === 'error') {
            if (cueRetriedForRef.current !== t) {
                cueRetriedForRef.current = t;
                void generatePrompts();
                return;
            }
            setAutoStage({ token: t, stage: 'done' });
            setAutoNotice('題目產生失敗，這句略過');
            autoEmit(t, { type: 'cueFailed' });
        }
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [autoStage, isPromptReady, promptStatus, !!cue]);

    // 播「對方的話」，播完馬上錄音（擁有者決定）；沒有語音或播放失敗 → 等 1 秒再錄
    useEffect(() => {
        if (!autoStage || autoStage.stage !== 'prompt') return;
        if (autoStage.token !== autoTokenRef.current) return;   // 已換成別的作答（#9）
        if (promptAudioLoading || promptAudioKey !== promptKey) return;   // 等這一句的語音
        const t = autoStage.token;
        setAutoStage({ token: t, stage: 'recording' });
        speechFailedRef.current = false;   // 不殘留上一句答案語音的播放失敗（PR #60 審查）
        let fired = false;
        const record = () => {
            if (fired) return;
            fired = true;
            if (autoTokenRef.current === t) void startRecording(t);
        };
        // 播完（或保險時間到）就錄音；播放失敗 → 顯示對方的話、等 1 秒再錄音（#8）
        const go = () => {
            if (fired) return;
            if (speechFailedRef.current) {
                speechFailedRef.current = false;
                setShowEnText(true);
                autoTimersRef.current.push(window.setTimeout(record, 1000));
                return;
            }
            record();
        };
        const urls = promptAudioUrls;
        if (urls && urls.length) {
            // 保險：播放沒有正常結束（#12）；先停掉題目語音，不要邊播邊錄（PR #60 審查）
            autoTimersRef.current.push(window.setTimeout(() => { if (!fired) { stopSpeech(); record(); } }, AUTO_PROMPT_FALLBACK_MS));
            void autoUnlockRef.current.then(() => {
                if (autoTokenRef.current === t && !fired) playSequence(urls, go);
            });
        } else {
            autoTimersRef.current.push(window.setTimeout(go, 1000));
        }
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [autoStage, promptAudioKey, promptAudioLoading, promptKey]);

    // 自動練習沒有「顯示文字」按鈕：這一句的題目語音無法播放時，直接顯示對方的話
    useEffect(() => {
        if (isAuto && promptKey && promptAudioKey === promptKey && !promptAudioLoading && !promptAudioUrls) setShowEnText(true);
    }, [isAuto, promptKey, promptAudioKey, promptAudioLoading, promptAudioUrls]);

    /** 看結果或倒數時「立即下一句」：先停掉答案與錄音的播放（auto-review-fixes #4） */
    const handleAutoSkip = () => {
        stopSpeech();
        const rec = recordedAudioRef.current;
        if (rec) { rec.onended = null; rec.pause(); }
        autoRef.current?.onSkip();
    };

    /** 「開始」／「繼續」：iPhone 只允許點擊當下解鎖播放與麥克風（之後的句子都沒有點擊） */
    const handleAutoStartClick = () => {
        const unlocks: Promise<unknown>[] = [];
        for (const el of [recordedAudioRef.current, speechAudioRef.current]) {
            if (!el) continue;
            el.onended = null;
            el.src = SILENT_AUDIO;
            unlocks.push(el.play().then(() => el.pause()).catch(() => {}));
        }
        autoUnlockRef.current = Promise.all(unlocks);
        mic.resume();
        void mic.acquire().then(() => mic.resume()).catch(() => { /* 開始錄音時再回報 */ });
        setErrorMsg(null);
        autoRef.current?.onStart();
    };

    const monitorVolume = () => {
        if (!analyserRef.current) return;
        
        const analyser = analyserRef.current;
        // 錄音中被 Siri、來電打斷：AudioContext 會變成 interrupted／suspended，Analyser 只剩舊資料 → 當成麥克風中斷（PR #60 審查）
        // 只限自動模式：手動模式收音確認逾時時本來就照常錄音（擁有者決定），AudioContext 可能還沒 running（PR #60 第 2 輪）
        if (recordingAutoRef.current && analyser.context.state !== 'running') {
            micLostRef.current?.();
            return;
        }
        const bufferLength = analyser.frequencyBinCount;
        const dataArray = new Uint8Array(bufferLength);
        analyser.getByteFrequencyData(dataArray);

        let sum = 0;
        for (let i = 0; i < bufferLength; i++) {
            sum += dataArray[i];
        }
        const averageVolume = sum / bufferLength;
        const frameNow = performance.now();
        const frameMs = lastFrameAtRef.current ? Math.min(100, frameNow - lastFrameAtRef.current) : 0;
        lastFrameAtRef.current = frameNow;
        if (averageVolume >= 20) voicedMsRef.current += frameMs;

        if (averageVolume < 20) {
            if (silenceTimerRef.current === 0) {
                silenceTimerRef.current = Date.now();
            }
            if (shouldStopForSilence({
                now: Date.now(),
                startedAt: recordingStartTimeRef.current,
                heardSpeech: heardSpeechRef.current,
                silentSince: silenceTimerRef.current,
            })) {
                if (mediaRecorderRef.current && mediaRecorderRef.current.state === 'recording') {
                    mediaRecorderRef.current.stop();
                }
                return;
            }
        } else {
            heardSpeechRef.current = true;
            lastSoundAtRef.current = Date.now();
            silenceTimerRef.current = 0;
        }

        requestAnimationFrameRef.current = requestAnimationFrame(monitorVolume);
    };

    // autoToken：自動練習的作答編號（手動為 undefined）；retried：自動練習評分失敗時已自動重試過 1 次
    const runScoring = async (blob: Blob, durationSec: number, autoToken?: string, retried = false) => {
        // 這次評分是哪一句的：換句後（例如停止再繼續）晚到的結果只回報，不覆蓋新句的畫面
        const scoringKey = currentCueKeyRef.current;
        const stale = () => currentCueKeyRef.current !== scoringKey;
        setSessionState('scoring');
        setErrorMsg(null);
        
        const file = new File([blob], 'record.webm', { type: blob.type });

        try {
            // 參考原句轉文字（docs/plans/whisper-reference.md）：伺服器同時跑一次不帶原句的防補字
            const transcribing = transcribeRecordingDetailed(file, { reference: sentenceObj.text });
            // 自動練習：轉文字最多等 AUTO_REVIEW_SCORE_TIMEOUT_MS，逾時算評分失敗（照規則重試 1 次；#11）
            const { text: transcribedText, model, referenced } = autoToken
                ? await Promise.race([
                    transcribing,
                    new Promise<never>((_, reject) => window.setTimeout(() => reject(new Error('評分逾時')), AUTO_REVIEW_SCORE_TIMEOUT_MS)),
                ])
                : await transcribing;
            const scores = calculateFinalScores(transcribedText, sentenceObj.text, durationSec);
            // 【2026-11-07】錯 1 個字以內算通過（原句 3 字以內要全對）；看過單字提示這次不算（維持複習也視為沒有通過）
            const isExact = canAccumulateWithHint(scores, usedWordHintRef.current);
            if (!stale()) {
                setUserText(transcribedText);
                setTranscriber(transcriberLabel(model, referenced));
                setScoreResult(scores);
                setLastExact(isExact);
                setMasteryGain(null);
            }
            onScored?.(sentenceObj.id, scores.total, isExact);
            let gained = 0;

            if (isExact) {
                const uid = auth.currentUser?.uid;
                if (uid) {
                    const now = Date.now();
                    let outcome: { oldMastery: number; newMastery: number; newNextAvailableAt?: number; isBlockedByTier: boolean; oldNextAvailableAt?: number } | null = null;
                    // 熟練度存檔失敗只重試存檔 1 次，不重新轉文字（docs/plans/auto-review-fixes.md #6）
                    // 只重試網路類錯誤；第一次其實已提交（回應遺失）時，重試讀到的就是自己寫的值 → 不再寫一次（PR #60 審查）
                    let firstTry: typeof outcome = null;
                    let alreadyCommitted = false;
                    const retryable = (err: any) => ['unavailable', 'aborted', 'deadline-exceeded', 'internal', 'resource-exhausted'].includes(String(err?.code || '').replace(/^firestore\//, ''));
                    const saveMasteryWithRetry = async () => {
                        for (let attempt = 0; ; attempt++) {
                            try {
                                const written = await updatePatternSentences(pattern.id, (sentences) => {
                                    outcome = null; // 交易可能重試：每次先清空，只留最後一次（真正提交）的結果
                                    alreadyCommitted = false;
                                    const idx = sentences.findIndex(s => s.id === sentenceObj.id);
                                    if (idx < 0) return null;
                                    const s = sentences[idx];
                                    const prev = firstTry as NonNullable<typeof outcome> | null;
                                    // 比對「實際寫進去的值」：沒有新的 nextAvailableAt 時，寫入保留的是舊值（PR #60 第 2 輪，🔴）
                                    if (attempt > 0 && prev && isSameCommittedMastery(s, prev)) {
                                        outcome = prev;
                                        alreadyCommitted = true;
                                        return null;
                                    }
                                    const oldMastery = s.mastery || 0;
                                    const oldNextAvailableAt = s.nextAvailableAt;
                                    const r = calculateMasteryAfterAttempt(oldMastery, oldNextAvailableAt, scores.total, now);
                                    sentences[idx] = { ...s, mastery: r.newMastery, ...(r.newNextAvailableAt !== undefined ? { nextAvailableAt: r.newNextAvailableAt } : {}) };
                                    outcome = { oldMastery, newMastery: r.newMastery, newNextAvailableAt: r.newNextAvailableAt, isBlockedByTier: r.isBlockedByTier, oldNextAvailableAt };
                                    return sentences;
                                });
                                return written;
                            } catch (err) {
                                if (attempt >= 1 || !retryable(err)) throw err;
                                firstTry = outcome;
                                console.warn('[熟練度] 存檔失敗，重試一次:', err);
                            }
                        }
                    };
                    let written: unknown = null;
                    try {
                        written = await saveMasteryWithRetry();
                    } catch (err) {
                        console.error('[熟練度] 存檔失敗:', err);
                        outcome = null;
                        if (!stale()) setErrorMsg('分數已算好，但熟練度沒有存到，這次不計入');
                    }
                    const committed = written !== null || alreadyCommitted ? (outcome as typeof outcome) : null;
                    if (committed) {
                        const o = committed as NonNullable<typeof outcome>;
                        gained = Math.max(0, o.newMastery - o.oldMastery);
                        onMasteryUpdated?.(sentenceObj.id, o.oldMastery, o.newMastery);
                        if (!stale()) {
                            setCurrentMastery(o.newMastery);
                            setMasteryGain(gained > 0 ? gained : null);
                            if (o.isBlockedByTier) {
                                const targetDate = o.newNextAvailableAt || o.oldNextAvailableAt || now;
                                const waitDays = getSydneyCalendarDaysDiff(now, targetDate);
                                setTierBlockInfo({ blocked: true, waitDays: waitDays > 0 ? waitDays : 1 });
                            } else {
                                setTierBlockInfo(null);
                            }
                        }
                    }
                }
            }
            // 自動練習的「作答完成」：熟練度交易結束後才回報（倒數不會早於寫入，Codex）
            if (autoToken) autoEmit(autoToken, { type: 'scored', passed: isExact, total: scores.total, gained });
            if (stale()) return;
            setSessionState('scored');

            // 自動練習：已經停止或換句 → 不播放
            if (autoToken && autoTokenRef.current !== autoToken) return;
            const playbackDone = () => {
                if (!autoToken || playbackDoneForRef.current === autoToken) return;
                playbackDoneForRef.current = autoToken;
                autoEmit(autoToken, { type: 'playbackDone' });
            };
            if (autoToken) {
                // 保險：答案語音或自己的錄音沒有正常結束，最多等「錄音長度 × 2 ＋ 5 秒」就開始倒數（#12）
                autoTimersRef.current.push(window.setTimeout(playbackDone, Math.round(durationSec * 2000) + 5000));
            }

            if (recordedAudioRef.current) {
                if (playbackUrlRef.current) {
                    URL.revokeObjectURL(playbackUrlRef.current);
                }
                const url = URL.createObjectURL(blob);
                playbackUrlRef.current = url;
                const rec = recordedAudioRef.current;
                rec.src = url;
                rec.currentTime = 0;
                // 先播放正確答案，播完再播放自己的錄音；沒有答案語音時直接播錄音
                const playRecording = () => {
                    if (autoToken) {
                        if (autoTokenRef.current !== autoToken) return;
                        rec.onended = () => { rec.onended = null; playbackDone(); };
                    }
                    rec.play().catch(() => { rec.onended = null; playbackDone(); });
                };
                const answerUrl = answerAudioUrlRef.current;
                if (answerUrl) {
                    playSpeech(answerUrl, playRecording);
                } else {
                    playRecording();
                }
            } else {
                playbackDone();
            }
        } catch (err: any) {
            console.error("Scoring error:", err);
            // 自動練習：自動重試 1 次，仍失敗就略過（擁有者決定）
            if (autoToken && !retried && autoTokenRef.current === autoToken && !stale()) {
                return runScoring(blob, durationSec, autoToken, true);
            }
            if (autoToken) autoEmit(autoToken, { type: 'scoreFailed' });
            if (stale()) return;
            setErrorMsg(autoToken ? "語音辨識或評分失敗（已重試 1 次），這句略過" : "語音辨識或評分失敗，可以重試評分或重新錄一次");
            setSessionState('scoreError');
        }
    };

    // autoToken：自動練習（題目播完自動開始，沒有點擊）；手動為 undefined
    const startRecording = async (autoToken?: string) => {
        // iPhone 只允許「使用者點擊當下」啟動播放，所以必須在任何 await 之前先解鎖錄音播放器
        // （自動練習已在按「開始」時解鎖，這裡不再播靜音，以免打斷）
        if (!autoToken && recordedAudioRef.current) {
            recordedAudioRef.current.src = SILENT_AUDIO;
            recordedAudioRef.current.play().then(() => recordedAudioRef.current?.pause()).catch(() => {});
        }
        if (!autoToken && speechAudioRef.current) {
            const speechEl = speechAudioRef.current;
            speechEl.onended = null;
            speechEl.src = SILENT_AUDIO;
            speechEl.play().then(() => speechEl.pause()).catch(() => {});
        }
        setErrorMsg(null);
        mic.resume();   // iPhone：喚醒 AudioContext 要在點擊當下、任何 await 之前
        if (startingRef.current) return;
        startingRef.current = true;
        setMicPreparing(true);
        const pressedAt = performance.now();
        try {
            const h = await mic.acquire();
            mic.resume();
            // 自動練習：等麥克風期間已停止或換句 → 不開始
            if (autoToken && autoTokenRef.current !== autoToken) {
                startingRef.current = false;
                setMicPreparing(false);
                return;
            }
            // 自動練習：這一句沒有點擊，麥克風被系統暫停（AudioContext 不是 running）時最多等 1 秒恢復；
            // 恢復不了就停止、請使用者按「繼續」（照搬自動跟讀；docs/plans/auto-review-fixes.md #1）
            const micRunning = () => h.ctx.state === 'running';
            if (autoToken && !micRunning()) {
                await Promise.race([
                    h.ctx.resume().catch(() => { /* 被拒：下面判斷 */ }),
                    new Promise((r) => setTimeout(r, 1000)),
                ]);
                if (autoTokenRef.current !== autoToken) {
                    startingRef.current = false;
                    setMicPreparing(false);
                    return;
                }
                if (!micRunning()) {
                    startingRef.current = false;
                    setMicPreparing(false);
                    autoEmit(autoToken, { type: 'micFailed' });
                    return;
                }
            }

            const mimeType = getSupportedMimeType();
            const mediaRecorder = new MediaRecorder(h.stream, mimeType ? { mimeType } : undefined);
            mediaRecorderRef.current = mediaRecorder;
            audioChunksRef.current = [];
            silenceTimerRef.current = 0;
            heardSpeechRef.current = false;
            lastSoundAtRef.current = 0;
            voicedMsRef.current = 0;
            lastFrameAtRef.current = 0;
            recordingAutoRef.current = !!autoToken;
            analyserRef.current = h.analyser;

            mediaRecorder.ondataavailable = (e) => {
                if (e.data.size > 0) {
                    audioChunksRef.current.push(e.data);
                }
            };

            // 錄音中麥克風音軌意外結束（來電、AirPods 切換、被系統收走）：中止、不評分（照搬自動跟讀；#1）
            const micTrack = h.stream.getAudioTracks()[0];
            let micLost = false;
            const onMicLost = () => {
                if (micLost || mediaRecorderRef.current !== mediaRecorder) return;
                micLost = true;
                mediaRecorder.onstop = null;
                mediaRecorder.onerror = null;
                if (mediaRecorder.state === 'recording') mediaRecorder.stop();
                cleanupAudio();
                micLostCleanupRef.current?.();
                micLostCleanupRef.current = null;
                mediaRecorderRef.current = null;
                startingRef.current = false;
                setMicPreparing(false);
                setSessionState('idle');
                if (autoToken) autoEmit(autoToken, { type: 'micFailed' });
                else setErrorMsg('麥克風中斷了，請再試一次');
            };
            micTrack?.addEventListener('ended', onMicLost);
            // 自動模式：被其他 App 或系統搶走麥克風（音軌 muted）也算中斷；手動模式不加，避免誤判（PR #60 審查）
            if (autoToken) micTrack?.addEventListener('mute', onMicLost);
            mediaRecorder.onerror = onMicLost;
            micLostRef.current = onMicLost;
            micLostCleanupRef.current = () => {
                micTrack?.removeEventListener('ended', onMicLost);
                micTrack?.removeEventListener('mute', onMicLost);
                if (micLostRef.current === onMicLost) micLostRef.current = null;
            };

            mediaRecorder.onstop = () => {
                // 錄音器先收到停止、音軌 ended 還沒送到：一樣當成麥克風中斷
                if (micTrack && (micTrack.readyState === 'ended' || (autoToken && micTrack.muted))) { onMicLost(); return; }
                micLostCleanupRef.current?.();
                micLostCleanupRef.current = null;
                cleanupAudio();
                // 評分時長＝最後出聲 + 1.5 秒（等同舊版自動停止的長度），不因新的 2.5 秒等待而降低流暢度
                const durationSec = practiceDurationSec(recordingStartTimeRef.current, lastSoundAtRef.current, Date.now());
                const blob = new Blob(audioChunksRef.current, { type: mediaRecorder.mimeType || 'audio/webm' });
                lastRecordingRef.current = { blob, durationSec };
                if (autoToken) {
                    // 自動練習：整段錄音有聲音的時間不到 SILENT_VOICED_MS → 沒有聲音，不送評分（Grok）
                    if (voicedMsRef.current < SILENT_VOICED_MS) {
                        setSessionState('idle');
                        setAutoNotice('沒有偵測到聲音，這句不評分');
                        autoEmit(autoToken, { type: 'silent' });
                        return;
                    }
                    autoEmit(autoToken, { type: 'submitted' });
                }
                runScoring(blob, durationSec, autoToken);
            };

            mediaRecorder.start();
            // 麥克風真的收音後才開始計時與靜音偵測（iPhone 暖機期間錄到的是零，馬上開口的第一個字會被吃掉）
            const live = await waitForMicLive({ sample: micSampler(h), isCancelled: () => mediaRecorderRef.current !== mediaRecorder || mediaRecorder.state !== 'recording' });
            logMicLive('語言模型練習', live, pressedAt);
            startingRef.current = false;
            setMicPreparing(false);
            if (live === 'cancelled') return;
            // 自動練習：收音確認逾時＝麥克風沒有在收音 → 丟棄這段、停止（不會被誤判成「沒有聲音」；#1）
            // 但 AudioContext 在執行、時間有前進（例如藍牙耳機暖機較慢）就照常錄音，避免誤判（PR #60 審查）
            // 只看「時間前進」會放過數位零（麥克風沒在收音）：再取樣 500ms，要真的收到訊號才照常錄音（PR #60 第 2 輪，Codex）
            if (live === 'timeout' && autoToken) {
                const sample = micSampler(h);
                const t0 = h.ctx.currentTime;
                let gotSignal = false;
                for (let i = 0; i < 10 && !gotSignal; i++) {
                    await new Promise((r) => setTimeout(r, 50));
                    if (mediaRecorderRef.current !== mediaRecorder || mediaRecorder.state !== 'recording') return;
                    gotSignal = isMicSignal(sample().db);
                }
                if (!(micRunning() && h.ctx.currentTime > t0 && gotSignal)) {
                    onMicLost();
                    return;
                }
            }
            recordingStartTimeRef.current = Date.now();
            setSessionState('recording');
            monitorVolume();
            // 自動練習：最長錄音時間，到了照常送出評分（環境一直有聲音也不會卡住；#5）
            if (autoToken) {
                autoTimersRef.current.push(window.setTimeout(() => {
                    if (mediaRecorderRef.current === mediaRecorder && mediaRecorder.state === 'recording') mediaRecorder.stop();
                }, AUTO_REVIEW_MAX_RECORD_MS));
            }

        } catch (err: any) {
            startingRef.current = false;
            setMicPreparing(false);
            if (err instanceof MicReleasedError) return;
            console.error("Recording error:", err);
            setErrorMsg("無法取得麥克風權限");
            setSessionState('idle');
            // 權限被拒：另外標示（繼續也沒用，要到設定開啟；PR #60 審查）
            if (autoToken) autoEmit(autoToken, { type: 'micFailed', denied: err?.name === 'NotAllowedError' || err?.name === 'SecurityError' });
        }
    };

    // 結果畫面：總分從 0 跑上去，跑完再出現金色 +N；減少動態效果時直接顯示
    useEffect(() => {
        if (sessionState !== 'scored' || !scoreResult) return;
        const target = scoreResult.total;
        if (prefersReducedMotion()) {
            setDisplayTotal(target);
            setShowGain(true);
            return;
        }
        setDisplayTotal(0);
        setShowGain(false);
        const duration = 700;
        const start = performance.now();
        let raf = 0;
        const tick = (now: number) => {
            const p = (now - start) / duration;
            setDisplayTotal(countUpValue(0, target, p));
            if (p < 1) raf = requestAnimationFrame(tick);
        };
        raf = requestAnimationFrame(tick);
        const gainTimer = window.setTimeout(() => setShowGain(true), duration + 300);
        return () => {
            cancelAnimationFrame(raf);
            window.clearTimeout(gainTimer);
        };
    }, [sessionState, scoreResult]);

    const handleReplayPrompt = () => {
        if (promptAudioUrls) {
            recordedAudioRef.current?.pause();
            playSequence(promptAudioUrls);
        }
    };

    const handleReplayAnswer = () => {
        recordedAudioRef.current?.pause();
        if (answerAudioUrlRef.current) {
            playSpeech(answerAudioUrlRef.current);
        }
    };

    const handleReplayRecording = () => {
        stopSpeech();
        if (recordedAudioRef.current) {
            recordedAudioRef.current.currentTime = 0;
            recordedAudioRef.current.play().catch(() => {});
        }
    };

    const handleRetry = () => {
        stopSpeech();
        if (recordedAudioRef.current) {
            recordedAudioRef.current.pause();
        }
        lastRecordingRef.current = null;
        if (playbackUrlRef.current) {
            URL.revokeObjectURL(playbackUrlRef.current);
            playbackUrlRef.current = null;
        }
        setErrorMsg(null);
        setScoreResult(null);
        setUserText('');
        setTierBlockInfo(null);
        setMasteryGain(null);
        setSessionState('idle');
        initPrompt(true);
    };

    const revealWords = () => {
        usedWordHintRef.current = true;
        setShowWords(true);
    };
    const scored = sessionState === 'scored' && !!scoreResult;
    const gainShown = scored && masteryGain !== null && masteryGain > 0;
    const progressPct = progress && progress.total > 0 ? Math.min(100, (progress.done / progress.total) * 100) : null;

    return (
        <div className="@container flex h-full min-h-0 flex-col overflow-y-auto">
            <audio ref={recordedAudioRef} className="hidden" preload="auto" />
            <audio ref={speechAudioRef} className="hidden" preload="auto" />

            <header className="flex items-center gap-2 px-2 pt-2 sm:px-5 lg:px-9 lg:pt-6">
                <IconButton aria-label="返回" onClick={onBack}>
                    <ChevronLeft size={22} aria-hidden="true" />
                </IconButton>
                <div className="min-w-0 flex-1">
                    <h2 className="truncate text-[15px] font-medium tracking-wide text-ink">{auto ? auto.title : '念出來練習'}</h2>
                    {progressLabel && <p className="text-[13px] text-muted">{progressLabel}</p>}
                </div>
            </header>
            {progressPct !== null && (
                <div className="mx-6 mt-4 h-0.5 rounded-full bg-line sm:mx-8 lg:mx-12" aria-hidden="true">
                    <div className="h-full rounded-full bg-accent transition-[width] duration-[var(--dur-base)]" style={{ width: `${progressPct}%` }} />
                </div>
            )}

            <main className="flex flex-1 flex-col px-7 pt-8 pb-6 sm:px-10 lg:px-14 lg:pt-10">
                {auto?.showIntro ? (
                    <div className="mx-auto flex w-full max-w-md flex-1 flex-col justify-center gap-7">
                        <div className="flex flex-col gap-2">
                            <h1 className="text-[26px] font-bold tracking-wide text-ink">{auto.title}</h1>
                            <p className="text-[15px] text-muted">共 {auto.total} 句</p>
                        </div>
                        <ul className="flex flex-col gap-2 border-y border-line py-5 text-[15px] leading-relaxed text-ink">
                            <li>題目播完馬上開始錄音：5 秒內開口，講完停 2.5 秒自動送出</li>
                            <li>評分後播正確答案和你的錄音，倒數 5 秒換下一句</li>
                            <li>照常計算熟練度；連續 2 句沒有聲音會自動停止</li>
                            <li>鎖定螢幕或切到其他 App 會停止，可以再按「繼續」</li>
                        </ul>
                        <div className="flex flex-col gap-3">
                            <Button size="lg" fullWidth onClick={handleAutoStartClick} icon={<Play size={18} aria-hidden="true" />}>{auto.introLabel}</Button>
                            <Button variant="secondary" size="lg" fullWidth onClick={onBack}>返回</Button>
                        </div>
                    </div>
                ) : !isPromptReady ? (
                    <div className="flex flex-1 flex-col items-center justify-center gap-4 py-10 text-center" aria-live="polite">
                        {promptStatus === 'error' && !isAuto ? (
                            <>
                                <p role="alert" className="flex items-start gap-2 text-[15px] font-medium text-danger">
                                    <AlertCircle size={18} className="mt-0.5 shrink-0" aria-hidden="true" />
                                    {promptError || '產生題目失敗，請稍後再試'}
                                </p>
                                <div className="flex flex-wrap justify-center gap-3">
                                    <Button onClick={generatePrompts}>再試一次</Button>
                                    <Button variant="secondary" onClick={isLastSentence ? onBack : onNext}>跳過這題</Button>
                                    <Button variant="secondary" onClick={onBack}>返回</Button>
                                </div>
                            </>
                        ) : (
                            <>
                                <Loader2 size={28} className="animate-spin text-accent" aria-hidden="true" />
                                <p className="text-lg font-bold text-ink">正在準備題目…</p>
                                <p className="text-[13px] text-muted">第一次練習這句需要幾秒鐘</p>
                            </>
                        )}
                    </div>
                ) : (
                    <div className="grid w-full max-w-[680px] flex-1 grid-cols-1 content-start gap-8 @[60rem]:max-w-none @[60rem]:grid-cols-[minmax(0,1fr)_440px] @[60rem]:gap-x-14">
                        {/* 題目 */}
                        <section className="flex min-w-0 flex-col gap-4 @[60rem]:col-start-1 @[60rem]:row-start-1 @[60rem]:gap-5">
                            <span className="flex items-center gap-2 text-[13px] text-muted">
                                <span className="h-px w-[18px] bg-muted" aria-hidden="true" />
                                {display.lang === 'en' ? '聽對方說，再用英文回答' : '用英文說出這個意思'}
                            </span>
                            {sentenceObj.imageUrl && (
                                <img src={sentenceObj.imageUrl} alt="情境插圖" className={`w-full max-w-sm rounded-2xl object-cover ${scored ? 'max-h-32' : 'max-h-48'}`} referrerPolicy="no-referrer" />
                            )}
                            {cue && display.lang === 'zh' && (
                                <>
                                    {cue.partnerLineZh ? (
                                        <p className="text-[16px] leading-relaxed text-ink break-words"><span className="mr-2 text-[13px] font-medium text-muted">對方說</span>「{cue.partnerLineZh}」</p>
                                    ) : cue.situationZh && (
                                        <p className="text-[15px] leading-relaxed text-muted"><span className="mr-2 font-medium text-ink/70">情境</span>{cue.situationZh}</p>
                                    )}
                                    <p className={`break-words ${scored
                                        ? 'text-[15px] leading-relaxed text-muted @[60rem]:text-[22px] @[60rem]:leading-[1.5] @[60rem]:text-ink'
                                        : 'text-[24px] leading-[1.55] text-ink lg:text-[28px]'}`}>
                                        {cue.partnerLineZh && <span className="mr-2 align-middle text-[13px] font-medium text-muted">你想說</span>}
                                        {cue.meaningZh}
                                    </p>
                                </>
                            )}
                            {cue && display.lang === 'en' && (
                                <div className="flex flex-col gap-3">
                                    {showEnText || scored ? (
                                        <p className="text-[15px] leading-relaxed text-ink break-words">
                                            <span className="mr-2 text-[13px] font-medium text-muted">對方說</span>
                                            <span lang="en" className="font-reading text-[19px]">{cue.partnerLineEn}</span>
                                        </p>
                                    ) : (
                                        <p className="text-[15px] leading-relaxed text-muted">{isAuto ? '先聽對方說的話，播完馬上用你造的那句話回答。' : '先聽對方說的話，再用你造的那句話回答。聽不清楚可以按「顯示文字」。'}</p>
                                    )}
                                    {/* 擁有者 2026-11-28：「你想表達」不播語音，直接顯示 */}
                                    <p className="leading-relaxed text-ink break-words">
                                        <span className="mr-2 text-[13px] font-medium text-muted">你想表達</span>
                                        <span lang="en" className={`font-reading ${scored ? 'text-[19px]' : 'text-[24px] lg:text-[28px]'}`}>{cue.meaningEn}</span>
                                    </p>
                                </div>
                            )}
                            {cue && (display.pattern || showHint) && (
                                <p className="text-[15px] text-muted"><span className="mr-2 font-medium text-ink/70">句型</span><span lang="en" className="font-reading text-[17px] text-ink">{pattern.text}</span></p>
                            )}
                            {cue && showHint && display.lang === 'en' && (
                                <p className="text-[15px] leading-relaxed text-muted"><span className="mr-2 font-medium text-ink/70">中文意思</span>{cue.meaningZh}</p>
                            )}
                            {!isAuto && cueVerified === false && !scored && (
                                <p className="text-[12px] text-muted">這題可能不夠明確，可以按下方「換一組題目」</p>
                            )}
                            {!scored && (
                                <div className="flex flex-wrap gap-2">
                                    {/* 沒有「對方的話」可念（舊題目）就不顯示 */}
                                    {!isAuto && hasPromptAudio && (
                                    <Button
                                        variant="secondary"
                                        size="sm"
                                        onClick={handleReplayPrompt}
                                        disabled={!promptAudioUrls}
                                        icon={promptAudioLoading ? <Loader2 size={15} className="animate-spin" aria-hidden="true" /> : <Volume2 size={16} aria-hidden="true" />}
                                    >
                                        {promptAudioLoading ? '語音準備中…' : promptAudioUrls ? '播放題目' : '語音暫時無法使用'}
                                    </Button>
                                    )}
                                    {!isAuto && display.lang === 'en' && !showEnText && (
                                        <Button variant="secondary" size="sm" onClick={() => setShowEnText(true)} icon={<Eye size={16} aria-hidden="true" />}>顯示文字</Button>
                                    )}
                                    {!isAuto && (display.lang === 'en' || !display.pattern) && !showHint && (
                                        <Button variant="secondary" size="sm" onClick={() => setShowHint(true)} icon={<Lightbulb size={16} aria-hidden="true" />}>看提示</Button>
                                    )}
                                    {!isAuto && !showWords && wordBank.length > 0 && (
                                        <Button variant="secondary" size="sm" onClick={revealWords}>看單字提示</Button>
                                    )}
                                </div>
                            )}
                            {showWords && !scored && (
                                <div className="flex flex-col gap-2">
                                    <ul className="flex flex-wrap gap-2" aria-label="單字提示">
                                        {wordBank.map((w, i) => (
                                            <li key={`${w}-${i}`} lang="en" className="rounded-full bg-surface-2 px-3 py-1.5 font-reading text-[16px] text-ink dark:bg-surface">{w}</li>
                                        ))}
                                    </ul>
                                    <p className="text-[12px] text-warn">看過單字提示，這次熟練度不增加</p>
                                </div>
                            )}

                            {!scored && (
                                <div className="mt-4 flex max-w-[280px] flex-col gap-2.5">
                                    <div className="flex items-baseline justify-between">
                                        <span className="text-[13px] text-muted">目前熟練度</span>
                                        <span className="font-reading text-[17px] text-ink tabular-nums">
                                            {currentMastery}<span className="font-sans text-[13px] text-muted"> / 1000</span>
                                        </span>
                                    </div>
                                    <ProgressBar value={Math.min(currentMastery, 1000)} max={1000} label="目前熟練度" tone={currentMastery >= 1000 ? 'gold' : 'accent'} />
                                    <span className="text-[13px] leading-relaxed text-muted">{strictSentence ? '這句較短，要一字不差' : '說出你造的那句話，錯 1 個字以內算通過'}</span>
                                </div>
                            )}

                        </section>

                        {/* 狀態與結果 */}
                        <section aria-live="polite" className="flex min-w-0 flex-col gap-6 @[60rem]:col-start-2 @[60rem]:row-start-1">
                            {errorMsg && (
                                <div role="alert" className="flex items-start gap-3 rounded-xl bg-danger/10 px-4 py-3.5 text-sm text-danger">
                                    <AlertCircle size={18} className="mt-0.5 shrink-0" aria-hidden="true" />
                                    <span className="font-medium leading-relaxed break-words">{errorMsg}</span>
                                </div>
                            )}

                            {scored && scoreResult && (
                                <>
                                    <div className="flex items-end gap-7">
                                        <div className="relative flex flex-col">
                                            {lastExact && (
                                                <svg width="148" height="40" viewBox="0 0 148 40" aria-hidden="true" className="pointer-events-none absolute -top-[18px] -left-3.5 animate-sparkle">
                                                    <circle cx="8" cy="22" r="2" className="fill-gold" />
                                                    <circle cx="132" cy="10" r="2.5" className="fill-gold" />
                                                    <path d="M118 30 l3 -6 l3 6 l-3 6 z" className="fill-gold" opacity="0.8" />
                                                    <circle cx="40" cy="4" r="1.5" className="fill-accent" />
                                                </svg>
                                            )}
                                            <span className="font-reading text-[88px] leading-[0.9] tracking-[-0.03em] text-ink tabular-nums lg:text-[96px]" aria-hidden="true">{displayTotal}</span>
                                            <span className="sr-only">總分 {scoreResult.total}</span>
                                            <span className="mt-2.5 text-[13px] text-muted">{lastExact && scoreResult.errors === 0 ? '總分・一字不差' : lastExact ? '總分・通過' : '總分'}</span>
                                        </div>
                                        <div className="flex flex-1 flex-col gap-3.5 pb-1.5">
                                            {([['內容', scoreResult.content], ['流暢', scoreResult.fluency]] as const).map(([label, v]) => (
                                                <div key={label} className="flex flex-col gap-1.5">
                                                    <div className="flex justify-between text-[13px]"><span className="text-muted">{label}</span><span className="text-ink tabular-nums">{v}</span></div>
                                                    <ProgressBar value={Number(v) || 0} max={100} label={label} size="sm" />
                                                </div>
                                            ))}
                                        </div>
                                    </div>

                                    {canAccumulatePattern(scoreResult) && usedWordHintRef.current && (
                                        <p className="flex items-center gap-2 rounded-xl bg-warn/10 px-3.5 py-3 text-sm font-medium text-warn">
                                            <AlertCircle size={16} className="shrink-0" aria-hidden="true" />
                                            看過單字提示，這次熟練度不增加
                                        </p>
                                    )}

                                    {scoreResult.errors > 0 && canAccumulatePattern(scoreResult) && !usedWordHintRef.current && (
                                        <p className="flex items-center gap-2 rounded-xl bg-accent-soft px-3.5 py-3 text-sm font-medium text-accent">
                                            <Check size={16} className="shrink-0" aria-hidden="true" />
                                            差 1 個字，算通過
                                        </p>
                                    )}
                                    {scoreResult.errors > 0 && !canAccumulatePattern(scoreResult) && (
                                        <p className="flex items-center gap-2 rounded-xl bg-warn/10 px-3.5 py-3 text-sm font-medium text-warn">
                                            <AlertCircle size={16} className="shrink-0" aria-hidden="true" />
                                            有 {scoreResult.errors} 個字不一致，熟練度未增加
                                        </p>
                                    )}

                                    <div className="flex flex-col gap-2.5 rounded-[14px] bg-surface-2 px-[18px] py-4 dark:bg-surface">
                                        <div className="flex items-baseline justify-between gap-3">
                                            <span className="text-[13px] text-muted">目前熟練度</span>
                                            <span className="text-sm">
                                                {gainShown && (
                                                    <span className={`mr-2.5 font-medium text-gold transition-opacity duration-500 ${showGain ? 'opacity-100' : 'opacity-0'}`}>+{masteryGain}</span>
                                                )}
                                                <span className="font-reading text-[17px] text-ink tabular-nums">{currentMastery}</span>
                                                <span className="text-muted"> / 1000</span>
                                            </span>
                                        </div>
                                        <ProgressBar
                                            value={Math.min(currentMastery, 1000)}
                                            max={1000}
                                            gain={gainShown && showGain ? masteryGain! : 0}
                                            label="目前熟練度"
                                            tone={currentMastery >= 1000 ? 'gold' : 'accent'}
                                        />
                                        {tierBlockInfo?.blocked && (
                                            <p className="mt-1 text-[13px] leading-relaxed text-warn">
                                                已到目前階段練習上限，{tierBlockInfo.waitDays}天後可以繼續往上練習到更高分
                                            </p>
                                        )}
                                    </div>

                                </>
                            )}
                        </section>

                        {/* 目標原句（手機排在分數之後；桌機在左欄下方） */}
                            {scored && (
                                <div className="flex min-w-0 flex-col gap-2.5 @[60rem]:col-start-1 @[60rem]:row-start-2 @[60rem]:self-end @[60rem]:border-t @[60rem]:border-line @[60rem]:pt-7">
                                    <span className="text-xs text-muted">目標原句</span>
                                    <p lang="en" className="font-reading text-[22px] leading-[1.45] text-ink break-words @[60rem]:text-[30px] @[60rem]:leading-[1.35]">{sentenceObj.text}</p>
                                    {/* 自動模式不提供重播：按了會打斷「答案 → 錄音 → 倒數」（auto-review-fixes #4） */}
                                    {!isAuto && hasAnswerAudio && (
                                        <button
                                            type="button"
                                            onClick={handleReplayAnswer}
                                            className="mt-1 flex min-h-10 items-center gap-2 self-start rounded-full bg-accent-soft px-3.5 text-[13px] text-ink transition-[filter] hover:brightness-[0.97] dark:hover:brightness-110 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                                        >
                                            <Volume2 size={15} aria-hidden="true" />
                                            重播正確答案
                                        </button>
                                    )}
                                </div>
                            )}

                        {/* 您念的內容與逐字比對 */}
                        {scored && scoreResult && (
                                    <div className="flex min-w-0 flex-col gap-2 @[60rem]:col-start-2 @[60rem]:row-start-2">
                                        <span className="flex flex-wrap items-baseline justify-between gap-x-3 text-xs text-muted">
                                            <span>您念的內容 (語音辨識)</span>
                                            {transcriber && <span className="text-[11px] text-muted/80">語音辨識：{transcriber}</span>}
                                        </span>
                                        <p lang="en" className="text-[15px] leading-relaxed text-ink break-words">{userText}</p>
                                        <WordDiffView diff={scoreResult.diff} />
                                        {!isAuto && hasRecording && (
                                        <button
                                            type="button"
                                            onClick={handleReplayRecording}
                                            className="flex min-h-10 items-center gap-2 self-start rounded-full px-1 text-sm text-accent transition-opacity hover:opacity-80 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                                        >
                                            <RotateCcw size={17} aria-hidden="true" />
                                            重播我的錄音
                                        </button>
                                        )}
                                    </div>
                        )}
                    </div>
                )}
            </main>

            {/* 動作列：手機固定在練習畫面捲動區底部，題目很長也按得到 */}
            {(isPromptReady || (isAuto && !auto?.showIntro)) && (
                <div className="sticky bottom-0 z-10 border-t border-line/70 bg-ground/95 @[60rem]:static px-6 pt-4 pb-[max(1.25rem,env(safe-area-inset-bottom))] backdrop-blur-md sm:px-10 lg:px-14 @[60rem]:border-t-0 @[60rem]:bg-transparent @[60rem]:backdrop-blur-none">
                    <div className={`max-w-[680px] ${scored || sessionState === 'scoreError'
                        // 有結果時按鈕在右欄結果下方；待錄音、錄音中、評分中時錄音鈕在左欄題目下方
                        ? '@[60rem]:ml-auto @[60rem]:w-[440px] @[60rem]:max-w-none'
                        : '@[60rem]:mr-auto @[60rem]:w-[min(100%,560px)]'}`}>
                        {auto && !auto.showIntro ? (
                            <div className="flex flex-col items-center gap-3">
                                {/* 螢幕閱讀器：只宣告狀態變化，倒數數字不逐秒朗讀（#15） */}
                                <p className="sr-only" aria-live="polite">{autoNotice || (auto.phase === 'countdown' ? '倒數後自動下一句'
                                    : sessionState === 'recording' ? '開始錄音，請說'
                                    : sessionState === 'scoring' ? '評分中'
                                    : scored ? '評分完成' : '')}</p>
                                {autoNotice && <p className="text-center text-sm font-medium text-warn" aria-hidden="true">{autoNotice}</p>}
                                {auto.phase === 'countdown' || scored ? (
                                    <>
                                        {auto.phase === 'countdown'
                                            ? <p className="text-sm text-muted tabular-nums" aria-hidden="true">{auto.countdown} 秒後下一句</p>
                                            : <p className="text-sm text-muted">播放正確答案和你的錄音…</p>}
                                        <div className="grid w-full grid-cols-2 gap-3">
                                            <Button variant="secondary" size="lg" onClick={auto.onStop} icon={<Square size={16} aria-hidden="true" />} className="px-4">停止</Button>
                                            <Button size="lg" onClick={handleAutoSkip} icon={<SkipForward size={18} aria-hidden="true" />} className="px-4">立即下一句</Button>
                                        </div>
                                    </>
                                ) : (
                                    <>
                                        {sessionState === 'recording' ? (
                                            <span className="flex items-center gap-2.5 text-sm font-medium text-ink">
                                                <span className="size-3 rounded-full bg-danger animate-breathe" aria-hidden="true" />聆聽中…（講完自動送出）
                                            </span>
                                        ) : sessionState === 'scoring' ? (
                                            <span className="flex items-center gap-2 text-sm font-medium text-ink"><Loader2 size={16} className="animate-spin text-accent" aria-hidden="true" />分析語音與評分中…</span>
                                        ) : !autoNotice && sessionState !== 'scoreError' ? (
                                            <span className="flex items-center gap-2 text-sm text-muted">
                                                {micPreparing || !isPromptReady || promptAudioLoading ? <Loader2 size={15} className="animate-spin" aria-hidden="true" /> : <Volume2 size={16} aria-hidden="true" />}
                                                {!isPromptReady ? '準備題目中…' : micPreparing ? '麥克風準備中…' : '播放題目，播完就開始錄音'}
                                            </span>
                                        ) : null}
                                        <Button variant="secondary" size="lg" fullWidth onClick={auto.onStop} icon={<Square size={16} aria-hidden="true" />}>停止自動練習</Button>
                                    </>
                                )}
                            </div>
                        ) : <>
                        {sessionState === 'idle' && (
                            <div className="flex flex-col items-center gap-2">
                                <button
                                    type="button"
                                    onClick={() => { void startRecording(); }}
                                    disabled={micPreparing}
                                    aria-label={micPreparing ? '準備中…' : '開始錄音'}
                                    className="flex size-20 items-center justify-center rounded-full bg-accent text-on-accent shadow-[0_12px_28px_-10px_rgb(31_122_92/0.6)] transition-[filter,transform] hover:brightness-110 active:scale-95 disabled:opacity-70 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent dark:shadow-none"
                                >
                                    {micPreparing ? <Loader2 size={28} className="animate-spin" aria-hidden="true" /> : <Mic size={30} aria-hidden="true" />}
                                </button>
                                {micPreparing && <p className="text-[13px] text-muted" aria-live="polite">準備中…</p>}
                                <button
                                    type="button"
                                    onClick={generatePrompts}
                                    disabled={promptStatus === 'generating'}
                                    className="flex min-h-10 items-center gap-1.5 rounded-full px-3 text-[13px] text-muted transition-colors hover:text-ink disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-accent"
                                >
                                    {promptStatus === 'generating'
                                        ? <><Loader2 size={14} className="animate-spin" aria-hidden="true" /><span>產生中…</span></>
                                        : <><RefreshCw size={14} aria-hidden="true" /><span>換一組題目</span></>}
                                </button>
                                {promptStatus === 'error' && promptError && (
                                    <p className="text-center text-xs font-medium text-danger">{promptError}</p>
                                )}
                            </div>
                        )}

                        {sessionState === 'recording' && (
                            <div className="flex min-h-[124px] flex-col items-center justify-center gap-3" aria-live="polite">
                                <span className="flex size-20 items-center justify-center rounded-full border-2 border-danger/60" aria-hidden="true">
                                    <span className="size-4 rounded-full bg-danger animate-breathe" />
                                </span>
                                <p className="text-sm font-medium text-ink">聆聽中... (講完自動停止)</p>
                            </div>
                        )}

                        {sessionState === 'scoring' && (
                            <div className="flex min-h-[124px] flex-col items-center justify-center gap-3" aria-live="polite">
                                <Loader2 size={30} className="animate-spin text-accent" aria-hidden="true" />
                                <p className="text-sm font-medium text-ink">分析語音與評分中...</p>
                            </div>
                        )}

                        {sessionState === 'scoreError' && (
                            <div className="grid grid-cols-2 gap-3">
                                <Button variant="secondary" size="lg" onClick={handleRetry} icon={<RefreshCw size={17} aria-hidden="true" />} className="px-4">
                                    重新錄一次
                                </Button>
                                <Button
                                    size="lg"
                                    onClick={() => {
                                        if (lastRecordingRef.current) {
                                            runScoring(lastRecordingRef.current.blob, lastRecordingRef.current.durationSec);
                                        }
                                    }}
                                    icon={<RefreshCw size={17} aria-hidden="true" />}
                                    className="px-4"
                                >
                                    重試評分
                                </Button>
                            </div>
                        )}

                        {scored && (
                            <div className="grid grid-cols-2 gap-3">
                                <Button variant="secondary" size="lg" onClick={handleRetry} className="px-4">
                                    再念一次
                                </Button>
                                {isLastSentence ? (
                                    <Button size="lg" onClick={onNext} icon={<Check size={18} aria-hidden="true" />} className="px-4">
                                        完成練習
                                    </Button>
                                ) : (
                                    <Button size="lg" onClick={onNext} className="px-4">
                                        下一句
                                        <ChevronRight size={18} aria-hidden="true" />
                                    </Button>
                                )}
                            </div>
                        )}
                        </>}
                    </div>
                </div>
            )}
        </div>
    );
}
