// 情境接話的一局（語言模型改版 docs/plans/lm-revamp.md D）：流程與時序，不碰 DOM
// 畫面（SceneDialogueView）只負責把錄音、播放、AI 呼叫、寫入接進來，並依 onChange 的 view 畫出來
import type { LanguagePattern, Scene } from '../types';
import type { PatternUseResult } from './patternReview';
import { pickSceneTargets, pickJudgeCandidates, dueSorted, isPracticing } from './sceneCandidates';

export const IMAGES_PER_GAME = 5;
/** 對方說完後開口時限：自對方語音結束起算 */
export const PRE_SPEECH_MS = 8000;
/** 對方語音超過這個時間沒準備好 → 直接顯示文字 */
export const SPEECH_SLOW_MS = 6000;
/** 只顯示文字時，等多久開始錄音 */
export const TEXT_ONLY_LEAD_MS = 1000;
/** 自動模式：判定顯示多久後進下一輪 */
export const AUTO_FEEDBACK_MS = 2500;
/** 逐字稿上限（後端 sceneTurn 超過會拒絕） */
export const MAX_TRANSCRIPT = 600;
/** 每張圖來回幾句：2～3 句輪流（一局約 12 句，不超過 sceneTurn 15 次） */
export const turnsForImage = (i: number) => (i % 2 === 0 ? 3 : 2);
const LINE_TYPES = ['statement', 'complaint', 'request', 'opinion', 'news', 'joke', 'correction', 'thanks', 'question'] as const;

export const turnIdOf = (sessionId: string, image: number, turn: number) => `${sessionId}:${image}:${turn}`;

type Pat = Pick<LanguagePattern, 'id' | 'text' | 'category' | 'exampleSentences' | 'meaningZh' | 'usageContext'> & Partial<Pick<LanguagePattern, 'review'>>;

export const canStartGame = (patterns: Pat[]) => patterns.some(isPracticing);

/** 有圖的情境優先（最久沒用的先），不足的用只有文字的情境卡 */
export function pickGameScenes(scenes: Scene[], n: number = IMAGES_PER_GAME): { scene: Scene; textOnly: boolean }[] {
  const byLastUsed = (a: Scene, b: Scene) => (Number(a.lastUsedAt) || 0) - (Number(b.lastUsedAt) || 0) || a.id.localeCompare(b.id);
  const withImg = scenes.filter(s => s.imageUrl && s.imageStatus === 'done').sort(byLastUsed);
  const without = scenes.filter(s => !(s.imageUrl && s.imageStatus === 'done')).sort(byLastUsed);
  return [...withImg.map(scene => ({ scene, textOnly: false })), ...without.map(scene => ({ scene, textOnly: true }))].slice(0, n);
}

export function mapUseResult(verdict: 'correct' | 'better' | 'wrong', hinted: boolean): PatternUseResult {
  if (verdict === 'wrong') return 'wrong';
  return hinted ? 'hint' : verdict;
}

export type ListenResult = { kind: 'audio'; blob: Blob } | { kind: 'silent' } | { kind: 'micFailed'; denied?: boolean } | { kind: 'cancelled' };

export interface PromptPatternReq { code: string; id: string; text: string; meaningZh?: string; usageContext?: string; category?: string }
export interface OpenerRes { partnerEn: string; partnerZh: string; lineType: string; sig: string; removedTargets: string[] }
export interface JudgeRes {
  used: { code: string; verdict: 'correct' | 'better' | 'wrong'; evidence: string; wrongType?: string; corrected?: string; noteZh?: string }[];
  replyFits: boolean; replyNoteZh?: string; toneNoteZh?: string; betterReplyEn?: string; recognitionSuspect: boolean; noContent: boolean;
  nextPartnerEn?: string; nextPartnerZh?: string; nextLineType?: string; nextSig?: string; removedTargets?: string[]; model?: string;
}

export interface TurnUse { patternId: string; text: string; verdict: 'correct' | 'better' | 'wrong'; hinted: boolean; evidence: string; wrongType?: string; corrected?: string; noteZh?: string }
export interface TurnLog {
  turnId: string; imageIndex: number; turnIndex: number; sceneId: string;
  partnerEn: string; partnerZh: string; transcript: string;
  used: TurnUse[]; replyFits: boolean; replyNoteZh?: string; toneNoteZh?: string; betterReplyEn?: string;
  noContent: boolean; recognitionSuspect: boolean; hintedPatternIds: string[]; model?: string; pending: boolean; error?: string;
  /** 判定寫入（appliedCount／review）失敗：結算可重試 */
  saveFailed?: boolean;
  /** 存進句庫存到哪個句型 */
  savedTo?: string;
}

export type GamePhase = 'idle' | 'loading' | 'partner' | 'ready' | 'listening' | 'judging' | 'feedback' | 'paused' | 'summary' | 'stopped' | 'error';
export interface GameView {
  phase: GamePhase; auto: boolean; imageIndex: number; turnIndex: number; imageCount: number;
  scene?: Scene; textOnly: boolean;
  partnerEn: string; partnerZh: string; showPartnerText: boolean; thinking: boolean;
  targets: { id: string; text: string; meaningZh?: string }[]; hinted: string[];
  turns: TurnLog[]; lastTurn?: TurnLog; notice?: string; error?: string;
  dueNotUsed: { id: string; text: string }[]; savedUsages: string[]; savingUsages: string[]; starting?: boolean;
}

export interface SceneGameDeps {
  now(): number;
  anchor: number;
  patterns(): Pat[];
  scenes(): Scene[];
  opener(req: { scene: { titleZh: string; settingZh: string; category: string }; targets: PromptPatternReq[]; lineType: string }): Promise<OpenerRes>;
  judge(req: {
    scene: { titleZh: string; settingZh: string; category: string };
    history: { role: 'partner' | 'user'; text: string; sig?: string }[];
    partnerEn: string; sig: string; transcript: string; candidates: PromptPatternReq[]; targets: PromptPatternReq[];
    isLastTurn: boolean; lineType?: string;
  }): Promise<JudgeRes>;
  /** 只傳錄音，不傳句型或提示句（不交給 Whisper 的 prompt；盤點 P-5） */
  transcribe(blob: Blob): Promise<string>;
  speechUrl(text: string): Promise<string | null>;
  play(url: string, onEnded: () => void): void;
  stopPlay(): void;
  listen(req: { turnId: string; speechEndedAt: number; preSpeechMs: number; startedByTap: boolean }): Promise<ListenResult>;
  cancelListen(): void;
  recordResults(results: { patternId: string; result: PatternUseResult }[], turnId: string): Promise<string[]>;
  saveSession(sessionId: string, data: { startedAt: number; auto: boolean; turns: TurnLog[]; finished: boolean }): Promise<void>;
  saveUsage(u: { turnId: string; patternId: string; text: string; sceneId: string }): Promise<void>;
  markSceneUsed(sceneId: string): Promise<void>;
  setTimer(fn: () => void, ms: number): number;
  clearTimer(id: number): void;
  onChange(view: GameView): void;
  randomId(): string;
}

const sceneInfo = (s: Scene) => ({ titleZh: s.titleZh.slice(0, 40), settingZh: s.settingZh.slice(0, 200), category: s.category.slice(0, 20) });

export function createSceneGame(deps: SceneGameDeps) {
  let gen = 0;                 // 停止或重新開局時 +1；所有非同步回呼先核對
  let timers: number[] = [];
  let sessionId = '';
  let startedAt = 0;
  let images: { scene: Scene; textOnly: boolean }[] = [];
  let dueSnapshot: { id: string; text: string }[] = [];
  let removedTargets = new Set<string>();
  let openers = new Map<number, Promise<OpenerRes | null>>();
  let history: { role: 'partner' | 'user'; text: string; sig?: string }[] = [];
  let current = { partnerEn: '', partnerZh: '', sig: '', lineType: 'statement' };
  let imageTargets: Pat[] = [];
  let speechEndedAt = 0;
  let firstListen = true;
  const hintedByTurn = new Map<string, Set<string>>();
  /** 每一局的紀錄（晚到的結果寫回原本那一局，不碰新的一局；Codex 🔴） */
  const sessions = new Map<string, { startedAt: number; auto: boolean; turns: TurnLog[]; finished: boolean }>();
  const sessionOf = (tid: string) => tid.split(':')[0];
  const pendingWrites = new Map<string, { patternId: string; result: PatternUseResult }[]>();
  const usageInFlight = new Map<string, Promise<void>>();
  const usageDone = new Set<string>();

  let view: GameView = {
    phase: 'idle', auto: false, imageIndex: 0, turnIndex: 0, imageCount: 0, textOnly: false,
    partnerEn: '', partnerZh: '', showPartnerText: false, thinking: false, targets: [], hinted: [],
    turns: [], dueNotUsed: [], savedUsages: [], savingUsages: [],
  };
  const emit = (patch: Partial<GameView>) => { view = { ...view, ...patch }; deps.onChange(view); };
  const clearTimers = () => { timers.forEach(t => deps.clearTimer(t)); timers = []; };
  const later = (g: number, fn: () => void, ms: number) => {
    const id = deps.setTimer(() => { timers = timers.filter(t => t !== id); if (g === gen) fn(); }, ms);
    timers.push(id);
  };
  const turnId = () => turnIdOf(sessionId, view.imageIndex, view.turnIndex);

  /** 到期但沒用到：用到就算（用錯也已經影響排程），不列進來 */
  const computeDueNotUsed = () => {
    const used = new Set(view.turns.flatMap(t => t.used.map(u => u.patternId)));
    return dueSnapshot.filter(d => !used.has(d.id));
  };
  const persist = (sid: string, finished?: boolean) => {
    const sess = sessions.get(sid);
    if (!sess) return;
    if (finished) sess.finished = true;   // 結束後晚到的結果不會把 finished 改回 false
    deps.saveSession(sid, { startedAt: sess.startedAt, auto: sess.auto, turns: sess.turns, finished: sess.finished }).catch(err => console.warn('[情境接話] 紀錄寫入失敗:', err));
  };

  const targetsFor = (): Pat[] => pickSceneTargets(deps.patterns().filter(p => !removedTargets.has(p.id)), deps.now(), deps.anchor);
  const asReq = (list: Pat[], prefix = 'P'): PromptPatternReq[] => list.map((p, i) => ({
    code: `${prefix}${i + 1}`, id: p.id, text: p.text.slice(0, 200), category: p.category,
    ...(p.meaningZh ? { meaningZh: p.meaningZh.slice(0, 300) } : {}), ...(p.usageContext ? { usageContext: p.usageContext.slice(0, 300) } : {}),
  }));
  const lineTypeFor = (image: number, turn: number) => LINE_TYPES[(image * 3 + turn + sessionId.length) % LINE_TYPES.length];

  /** 下一張圖的對方說：這張圖最後一輪送出判定時才產生（盤點 P-8：不在開局一次產；F-8：到期清單等這張快結束再取） */
  const requestOpener = (i: number) => {
    if (openers.has(i) || i >= images.length) return;
    const g = gen;
    const p = (async () => {
      const tg = targetsFor();
      const req = asReq(tg);
      const res = await deps.opener({ scene: sceneInfo(images[i].scene), targets: req, lineType: lineTypeFor(i, 0) });
      if (g === gen) res.removedTargets?.forEach(code => { const t = req.find(r => r.code === code); if (t) removedTargets.add(t.id); });
      return res;
    })();
    p.catch(err => console.warn('[情境接話] 對方說產生失敗:', err?.message || err));   // 沒人等它時也不會變成未處理的錯誤
    openers.set(i, p as Promise<OpenerRes | null>);
  };

  const fail = (message: string) => {
    // 這一輪還沒送出判定（對方說、等開口、錄音、轉文字或判定失敗）→ 重播這一輪；載入中 → 重新載入這張圖
    resumeIntent = view.phase === 'loading' || !current.partnerEn ? { kind: 'image' } : { kind: 'turn' };
    pauseAfterJudge = null;
    clearTimers();
    deps.cancelListen();
    deps.stopPlay();
    emit({ phase: 'paused', notice: message, thinking: false });
  };

  /** 播對方說；語音 6 秒還沒準備好或播放失敗 → 直接顯示文字，1 秒後開始錄音（盤點 I-3） */
  const playPartner = (g: number) => {
    const tid = turnId();
    emit({ phase: 'partner', partnerEn: current.partnerEn, partnerZh: current.partnerZh, showPartnerText: false, thinking: false, hinted: [...(hintedByTurn.get(tid) || [])] });
    let done = false;
    let slowTimer: number | null = null;
    const clearSlow = () => {
      if (slowTimer !== null) { deps.clearTimer(slowTimer); timers = timers.filter(t => t !== slowTimer); slowTimer = null; }
    };
    const afterSpeech = (showText: boolean) => {
      if (done || g !== gen) return;
      done = true;
      clearSlow();
      speechEndedAt = deps.now();
      if (showText) emit({ showPartnerText: true });
      if (view.auto) {
        if (showText) later(g, () => startListening(g, false), TEXT_ONLY_LEAD_MS);
        else startListening(g, false);
      } else {
        emit({ phase: 'ready' });
      }
    };
    slowTimer = deps.setTimer(() => {
      slowTimer = null;
      if (done || g !== gen) return;
      deps.stopPlay();
      afterSpeech(true);
    }, SPEECH_SLOW_MS);
    timers.push(slowTimer);
    deps.speechUrl(current.partnerEn).then(url => {
      if (done || g !== gen) return;
      if (!url) { afterSpeech(true); return; }
      clearSlow();   // 語音準備好就不再限時（6 秒是準備時間的上限，不是播放長度；Codex、Gemini）
      deps.play(url, () => afterSpeech(false));
    }).catch(() => afterSpeech(true));
  };

  const startListening = (g: number, byTap: boolean) => {
    if (g !== gen) return;
    const id = turnId();
    emit({ phase: 'listening' });
    const startedByTap = byTap || firstListen;
    firstListen = false;
    // 手動按「開始說」：開口時限從按下時起算（否則想超過 8 秒就被判沒開口；三方審查 🔴）
    const startAt = byTap ? deps.now() : (speechEndedAt || deps.now());
    deps.listen({ turnId: id, speechEndedAt: startAt, preSpeechMs: PRE_SPEECH_MS, startedByTap }).then(res => {
      if (g !== gen) return;
      if (res.kind === 'cancelled') return;
      if (res.kind === 'micFailed') {
        fail(res.denied ? '無法使用麥克風，請到設定開啟麥克風權限' : '麥克風暫停了，按「繼續」再試一次');
        return;
      }
      if (res.kind === 'silent') {
        // 沒開口：只記為這一輪的結果，不算進連續停止（盤點 I-2）；這張圖結束、換下一張
        const log: TurnLog = baseLog(id, '');
        log.noContent = true;
        log.pending = false;
        addTurn(log);
        persist(sessionId);
        finishImage(g);
        return;
      }
      void judgeTurn(g, id, res.blob);
    }).catch(() => { if (g === gen) fail('錄音失敗，按「繼續」再試一次'); });
  };

  const baseLog = (id: string, transcript: string): TurnLog => ({
    turnId: id, imageIndex: view.imageIndex, turnIndex: view.turnIndex, sceneId: images[view.imageIndex]?.scene.id || '',
    partnerEn: current.partnerEn, partnerZh: current.partnerZh, transcript, used: [], replyFits: true,
    noContent: false, recognitionSuspect: false, hintedPatternIds: [...(hintedByTurn.get(id) || [])], pending: true,
  });
  const addTurn = (log: TurnLog) => {
    const sess = sessions.get(sessionOf(log.turnId));
    if (sess) sess.turns = [...sess.turns.filter(t => t.turnId !== log.turnId), log];
    emit({ turns: sess ? sess.turns : view.turns, lastTurn: log });
  };
  /** 更新一輪的紀錄：寫回那一輪所屬的局；晚到的結果只更新紀錄與摘要，不改畫面、不推進（盤點 F-4） */
  const updateTurn = (log: TurnLog, g: number) => {
    const sid = sessionOf(log.turnId);
    const sess = sessions.get(sid);
    if (sess) sess.turns = sess.turns.map(t => (t.turnId === log.turnId ? log : t));
    if (sid !== sessionId || !sess) return;   // 已經開了新的一局：畫面不動
    emit({ turns: sess.turns, ...(g === gen ? { lastTurn: log } : {}) });
    emit({ dueNotUsed: computeDueNotUsed() });
  };

  const findTurn = (tid: string) => sessions.get(sessionOf(tid))?.turns.find(t => t.turnId === tid);
  const writeResults = async (tid: string) => {
    const writes = pendingWrites.get(tid);
    if (!writes) return;
    try {
      await deps.recordResults(writes, tid);
      pendingWrites.delete(tid);
      const t = findTurn(tid);
      if (t?.saveFailed) updateTurn({ ...t, saveFailed: false }, gen);
    } catch (err) {
      console.warn('[情境接話] 判定寫入失敗:', err);
      const t = findTurn(tid);
      if (t) updateTurn({ ...t, saveFailed: true }, gen);
    }
    persist(sessionOf(tid));
  };

  const judgeTurn = async (g: number, id: string, blob: Blob) => {
    emit({ phase: 'judging', thinking: true });
    const hinted = new Set(hintedByTurn.get(id) || []);   // 送出錄音時就記下看過提示的句型（盤點 F-6）
    const isLast = view.turnIndex >= turnsForImage(view.imageIndex) - 1;
    const sceneNow = images[view.imageIndex].scene;
    const partnerNow = { ...current };
    const histNow = [...history];
    const targetsNow = asReq(imageTargets, 'T');
    let log = baseLog(id, '');
    log.hintedPatternIds = [...hinted];
    addTurn(log);
    let transcript = '';
    try {
      transcript = (await deps.transcribe(blob)).replace(/\s+/g, ' ').trim().slice(0, MAX_TRANSCRIPT);
    } catch {
      log = { ...log, pending: false, error: '語音辨識失敗' };
      updateTurn(log, g);
      if (g === gen) fail('語音辨識失敗，按「繼續」再試一次');
      return;
    }
    log = { ...log, transcript };
    if (g !== gen) {
      // 已停止：不再送判定（省免費額度）
      log = { ...log, pending: false, error: '已停止，這一句沒有判定' };
      updateTurn(log, g);
      persist(sessionOf(id));
      return;
    }
    updateTurn(log, g);
    if (isLast) requestOpener(view.imageIndex + 1);
    const all = deps.patterns();
    const candidates = pickJudgeCandidates(transcript, all, imageTargets, deps.now(), deps.anchor);
    const req = asReq(candidates);
    const byCode = new Map(req.map(r => [r.code, r]));
    let res: JudgeRes;
    try {
      res = await deps.judge({
        scene: sceneInfo(sceneNow), history: histNow, partnerEn: partnerNow.partnerEn, sig: partnerNow.sig, transcript,
        candidates: req, targets: targetsNow.map((t, i) => ({ ...t, code: `P${i + 1}` })), isLastTurn: isLast,
        lineType: isLast ? undefined : lineTypeFor(view.imageIndex, view.turnIndex + 1),
      });
    } catch (err: any) {
      log = { ...log, pending: false, error: err?.message || 'AI 判定失敗' };
      updateTurn(log, g);
      if (g === gen) fail(err?.message || 'AI 判定失敗，按「繼續」再試一次');
      return;
    }
    // 用前端自己的編號對照（不信任回傳的 patternId）
    const used: TurnUse[] = [];
    for (const u of res.used || []) {
      const c = byCode.get(String(u.code || '').toUpperCase());
      if (!c || used.some(x => x.patternId === c.id)) continue;
      used.push({ patternId: c.id, text: c.text, verdict: u.verdict, hinted: hinted.has(c.id), evidence: u.evidence, wrongType: u.wrongType, corrected: u.corrected, noteZh: u.noteZh });
    }
    log = {
      ...log, used, replyFits: res.replyFits !== false, replyNoteZh: res.replyNoteZh, toneNoteZh: res.toneNoteZh, betterReplyEn: res.betterReplyEn,
      noContent: !!res.noContent, recognitionSuspect: !!res.recognitionSuspect, model: res.model, pending: false,
    };
    updateTurn(log, g);
    // 寫入（停止後晚到也照樣寫入）；失敗要讓使用者看到並可重試（Codex 🟠）
    if (used.length) {
      const writes = used.map(u => ({ patternId: u.patternId, result: mapUseResult(u.verdict, u.hinted) }));
      pendingWrites.set(id, writes);
      void writeResults(id);
    }
    persist(sessionOf(id));
    if (g !== gen) return;
    // 對方說洩漏 → 移出目標
    (res.removedTargets || []).forEach(code => {
      const t = targetsNow[Number(code.replace(/\D/g, '')) - 1];
      if (t) removedTargets.add(t.id);
    });
    history = [...histNow, { role: 'partner' as const, text: partnerNow.partnerEn, sig: partnerNow.sig }, { role: 'user' as const, text: (transcript || '…').slice(0, 300) }].slice(-6);
    const hasNext = !isLast && res.nextPartnerEn && res.nextSig;
    const advance = (gg: number) => {
      if (gg !== gen) return;
      if (hasNext) {
        current = { partnerEn: res.nextPartnerEn!, partnerZh: res.nextPartnerZh || '', sig: res.nextSig!, lineType: res.nextLineType || 'statement' };
        emit({ turnIndex: view.turnIndex + 1 });
        playPartner(gg);
      } else {
        finishImage(gg);
      }
    };
    pendingAdvance = advance;
    if (pauseAfterJudge) {
      // 判定中被暫停：判定照常完成，停在回饋；繼續時走原本的下一步（不以同一個 turnId 重答；Codex 🔴）
      const msg = pauseAfterJudge;
      pauseAfterJudge = null;
      resumeIntent = { kind: 'advance' };
      emit({ phase: 'paused', notice: msg, thinking: false });
      return;
    }
    emit({ phase: 'feedback', thinking: false });
    if (view.auto) later(g, () => { const fn = pendingAdvance; pendingAdvance = null; fn?.(g); }, AUTO_FEEDBACK_MS);
  };

  let pendingAdvance: ((g: number) => void) | null = null;
  /** 暫停後按「繼續」要做什麼：重播這一輪／重新載入這張圖／走判定後的下一步 */
  let resumeIntent: { kind: 'turn' } | { kind: 'image' } | { kind: 'advance' } = { kind: 'turn' };
  let pauseAfterJudge: string | null = null;

  const finishImage = (g: number) => {
    if (g !== gen) return;
    const next = view.imageIndex + 1;
    if (next >= images.length) {
      clearTimers();
      emit({ phase: 'summary', thinking: false, dueNotUsed: computeDueNotUsed() });
      persist(sessionId, true);
      return;
    }
    requestOpener(next);   // 沒開口、或 AI 沒給下一句而提早結束這張圖時
    if (view.phase !== 'feedback') emit({ phase: 'feedback' });
    const go = (gg: number) => { if (gg === gen) void beginImage(gg, next); };
    pendingAdvance = go;
    if (view.auto) later(g, () => { const fn = pendingAdvance; pendingAdvance = null; fn?.(g); }, AUTO_FEEDBACK_MS);
  };

  const beginImage = async (g: number, i: number) => {
    if (g !== gen) return;
    history = [];
    current = { partnerEn: '', partnerZh: '', sig: '', lineType: 'statement' };   // 新的一張圖：不留上一張的句子（暫停後繼續時重新載入這張；Codex 🟠）
    imageTargets = targetsFor();
    emit({ phase: 'loading', imageIndex: i, turnIndex: 0, scene: images[i].scene, textOnly: images[i].textOnly, thinking: true,
      targets: imageTargets.map(p => ({ id: p.id, text: p.text, meaningZh: p.meaningZh })), hinted: [] });
    requestOpener(i);
    let res: OpenerRes | null = null;
    try {
      res = await openers.get(i)!;
    } catch (err: any) {
      if (g !== gen) return;   // 舊的請求失敗：不可改動目前這一局（Codex 🟠）
      openers.delete(i);
      fail(err?.message || '對方說產生失敗，按「繼續」再試一次');
      return;
    }
    if (g !== gen || !res) return;
    // 出題目標在開場句產生後才扣掉被移出的（與 opener 用的清單一致）
    imageTargets = imageTargets.filter(p => !removedTargets.has(p.id));
    emit({ targets: imageTargets.map(p => ({ id: p.id, text: p.text, meaningZh: p.meaningZh })) });
    deps.markSceneUsed(images[i].scene.id).catch(() => {});
    current = { partnerEn: res.partnerEn, partnerZh: res.partnerZh, sig: res.sig, lineType: res.lineType };
    playPartner(g);
  };

  return {
    getView: () => view,

    /** 開始一局（畫面在點擊當下先做播放與麥克風解鎖） */
    async start(auto: boolean) {
      gen++;
      clearTimers();
      const patterns = deps.patterns();
      if (!canStartGame(patterns)) {
        emit({ phase: 'error', error: '還沒有正在練習的句型：先到句型庫造一句，再來玩情境接話' });
        return;
      }
      images = pickGameScenes(deps.scenes());
      if (images.length === 0) {
        emit({ phase: 'error', error: '情境庫還在準備中，請稍後再試' });
        return;
      }
      const now = deps.now();
      sessionId = `${now}-${deps.randomId()}`;
      startedAt = now;
      dueSnapshot = dueSorted(patterns, now, deps.anchor).map(p => ({ id: p.id, text: p.text }));   // 開局快照（盤點 F-8）
      removedTargets = new Set();
      openers = new Map();
      hintedByTurn.clear();
      firstListen = true;
      current = { partnerEn: '', partnerZh: '', sig: '', lineType: 'statement' };
      history = [];
      sessions.set(sessionId, { startedAt: now, auto, turns: [], finished: false });
      emit({ phase: 'loading', auto, imageCount: images.length, turns: [], lastTurn: undefined, notice: undefined, error: undefined, dueNotUsed: dueSnapshot, savedUsages: [], savingUsages: [] });
      await beginImage(gen, 0);
    },

    /** 手動模式：按下開始錄音 */
    record() {
      if (view.phase !== 'ready') return;
      startListening(gen, true);
    },

    /** 看提示：只算看過的那個句型 */
    hint(patternId: string) {
      const id = turnId();
      const set = hintedByTurn.get(id) || new Set<string>();
      set.add(patternId);
      hintedByTurn.set(id, set);
      emit({ hinted: [...set] });
    },

    /** 判定後：下一輪／下一張（手動模式，或自動模式提早跳過） */
    next() {
      if (view.phase !== 'feedback' || !pendingAdvance) return;
      clearTimers();
      const fn = pendingAdvance;
      pendingAdvance = null;
      fn(gen);
    },

    /** 暫停後繼續：從這一輪的對方說重新開始 */
    resume() {
      if (view.phase !== 'paused') return;
      gen++;
      firstListen = true;
      const g = gen;
      emit({ notice: undefined });
      if (resumeIntent.kind === 'advance' && pendingAdvance) {
        const fn = pendingAdvance;
        pendingAdvance = null;
        fn(g);
      } else if (resumeIntent.kind === 'turn' && current.partnerEn && images[view.imageIndex]) {
        playPartner(g);
      } else {
        void beginImage(g, view.imageIndex);
      }
    },

    setAuto(auto: boolean) { emit({ auto }); },

    /** 停止：清掉計時與回呼、取消錄音與播放；已送出的判定晚到時只寫入 */
    stop() {
      gen++;
      clearTimers();
      pendingAdvance = null;
      pauseAfterJudge = null;
      deps.cancelListen();
      deps.stopPlay();
      emit({ phase: view.turns.length ? 'summary' : 'stopped', thinking: false, dueNotUsed: computeDueNotUsed() });
      if (sessionId) persist(sessionId, true);
    },

    /** 暫停（切到背景、來電）：停止錄音與播放，回來按「繼續」從這一輪的對方說重新開始 */
    pause(message = '已暫停，按「繼續」接著玩') {
      if (!['partner', 'ready', 'listening', 'judging', 'feedback', 'loading'].includes(view.phase)) return;
      if (view.phase === 'judging') {
        // 已送出判定：不中斷，判定回來後停在暫停（保留原輪次）
        pauseAfterJudge = message;
        return;
      }
      if (view.phase === 'feedback') {
        // 回饋階段：保留下一步，繼續時接著走
        gen++;
        clearTimers();
        deps.stopPlay();
        resumeIntent = { kind: 'advance' };
        emit({ phase: 'paused', notice: message, thinking: false });
        return;
      }
      gen++;
      pendingAdvance = null;
      fail(message);
    },

    /** 再聽一次：只在不錄音、不播放時（避免錄到喇叭的聲音、打斷流程）；非同步回來再確認輪次 */
    replay() {
      if (!['ready', 'feedback', 'paused'].includes(view.phase) || !view.partnerEn) return;
      const g = gen;
      const text = view.partnerEn;
      deps.speechUrl(text).then(url => {
        if (!url || g !== gen || view.partnerEn !== text || !['ready', 'feedback', 'paused'].includes(view.phase)) return;
        deps.play(url, () => {});
      }).catch(() => {});
    },

    /** 判定寫入失敗的那一輪：以相同 turnId 重試（不會重複 +1） */
    retrySave(tid: string) { return writeResults(tid); },

    /** 存進句庫：存的期間鎖住；同一輪同一句型只存一筆（盤點 F-7） */
    async saveUsage(turnIdArg: string, patternId: string, text: string) {
      const key = `${turnIdArg}_${patternId}`;
      if (usageDone.has(key)) return;
      // 一句用到多個句型時只存到使用者選的那一個（需求 4）
      if ([...usageDone, ...usageInFlight.keys()].some(k => k.startsWith(`${turnIdArg}_`))) return;
      const inflight = usageInFlight.get(key);
      if (inflight) return inflight;
      const turn = view.turns.find(t => t.turnId === turnIdArg);
      emit({ savingUsages: [...view.savingUsages, key] });
      const p = deps.saveUsage({ turnId: turnIdArg, patternId, text: text.trim().slice(0, 300), sceneId: turn?.sceneId || '' })
        .then(() => {
          usageDone.add(key);
          emit({ savedUsages: [...view.savedUsages, key], notice: undefined });
          const t = findTurn(turnIdArg);
          if (t) { updateTurn({ ...t, savedTo: patternId }, gen); persist(sessionOf(turnIdArg)); }
        })
        .catch(err => {
          console.warn('[情境接話] 存進句庫失敗:', err);
          emit({ notice: '存進句庫失敗，請再按一次' });
        })
        .finally(() => { usageInFlight.delete(key); emit({ savingUsages: view.savingUsages.filter(k => k !== key) }); });
      usageInFlight.set(key, p);
      return p;
    },
  };
}

export type SceneGame = ReturnType<typeof createSceneGame>;
