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
}

export type GamePhase = 'idle' | 'loading' | 'partner' | 'ready' | 'listening' | 'judging' | 'feedback' | 'paused' | 'summary' | 'stopped' | 'error';
export interface GameView {
  phase: GamePhase; auto: boolean; imageIndex: number; turnIndex: number; imageCount: number;
  scene?: Scene; textOnly: boolean;
  partnerEn: string; partnerZh: string; showPartnerText: boolean; thinking: boolean;
  targets: { id: string; text: string; meaningZh?: string }[]; hinted: string[];
  turns: TurnLog[]; lastTurn?: TurnLog; notice?: string; error?: string;
  dueNotUsed: { id: string; text: string }[]; savedUsages: string[]; savingUsages: string[];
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

  const computeDueNotUsed = () => {
    const usedOk = new Set(view.turns.flatMap(t => t.used.filter(u => u.verdict !== 'wrong').map(u => u.patternId)));
    return dueSnapshot.filter(d => !usedOk.has(d.id));
  };
  const persist = (finished = false) => {
    deps.saveSession(sessionId, { startedAt, auto: view.auto, turns: view.turns, finished }).catch(err => console.warn('[情境接話] 紀錄寫入失敗:', err));
  };

  const targetsFor = (): Pat[] => pickSceneTargets(deps.patterns().filter(p => !removedTargets.has(p.id)), deps.now(), deps.anchor);
  const asReq = (list: Pat[], prefix = 'P'): PromptPatternReq[] => list.map((p, i) => ({
    code: `${prefix}${i + 1}`, id: p.id, text: p.text.slice(0, 200), category: p.category,
    ...(p.meaningZh ? { meaningZh: p.meaningZh.slice(0, 300) } : {}), ...(p.usageContext ? { usageContext: p.usageContext.slice(0, 300) } : {}),
  }));
  const lineTypeFor = (image: number, turn: number) => LINE_TYPES[(image * 3 + turn + sessionId.length) % LINE_TYPES.length];

  /** 下一張圖的對方說：播目前這張圖時才產生（盤點 P-8）；下一張的到期清單等上一張結束再取（盤點 F-8） */
  const requestOpener = (i: number) => {
    if (openers.has(i) || i >= images.length) return;
    const g = gen;
    const p = (async () => {
      const tg = targetsFor();
      const req = asReq(tg);
      const res = await deps.opener({ scene: sceneInfo(images[i].scene), targets: req, lineType: lineTypeFor(i, 0) });
      if (g === gen) res.removedTargets?.forEach(code => { const t = req.find(r => r.code === code); if (t) removedTargets.add(t.id); });
      return res;
    })().catch(err => { console.warn('[情境接話] 對方說產生失敗:', err?.message || err); throw err; });
    openers.set(i, p as Promise<OpenerRes | null>);
  };

  const fail = (message: string) => {
    clearTimers();
    deps.cancelListen();
    deps.stopPlay();
    emit({ phase: 'paused', notice: message, thinking: false });
  };

  /** 播對方說；語音太慢或失敗 → 直接顯示文字，1 秒後開始錄音 */
  const playPartner = (g: number) => {
    emit({ phase: 'partner', partnerEn: current.partnerEn, partnerZh: current.partnerZh, showPartnerText: false, thinking: false, hinted: [] });
    let done = false;
    const afterSpeech = (showText: boolean) => {
      if (done || g !== gen) return;
      done = true;
      speechEndedAt = deps.now();
      if (showText) emit({ showPartnerText: true });
      if (view.auto) {
        if (showText) later(g, () => startListening(g, false), TEXT_ONLY_LEAD_MS);
        else startListening(g, false);
      } else {
        emit({ phase: 'ready' });
      }
    };
    later(g, () => { deps.stopPlay(); afterSpeech(true); }, SPEECH_SLOW_MS);
    deps.speechUrl(current.partnerEn).then(url => {
      if (done || g !== gen) return;
      if (!url) { afterSpeech(true); return; }
      deps.play(url, () => {
        // 播完才清掉「語音太慢」的計時
        clearTimers();
        afterSpeech(false);
      });
    }).catch(() => afterSpeech(true));
  };

  const startListening = (g: number, byTap: boolean) => {
    if (g !== gen) return;
    const id = turnId();
    emit({ phase: 'listening' });
    const startedByTap = byTap || firstListen;
    firstListen = false;
    deps.listen({ turnId: id, speechEndedAt: speechEndedAt || deps.now(), preSpeechMs: PRE_SPEECH_MS, startedByTap }).then(res => {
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
        persist();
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
  const addTurn = (log: TurnLog) => emit({ turns: [...view.turns.filter(t => t.turnId !== log.turnId), log], lastTurn: log });
  const updateTurn = (log: TurnLog, g: number) => {
    const turns = view.turns.map(t => (t.turnId === log.turnId ? log : t));
    // 晚到的結果：只更新紀錄與摘要，不改畫面（盤點 F-4）
    emit(g === gen ? { turns, lastTurn: log, dueNotUsed: computeDueNotUsed() } : { turns });
    if (g !== gen) emit({ dueNotUsed: computeDueNotUsed() });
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
    updateTurn(log, g);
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
    // 寫入（停止後晚到也照樣寫入）
    if (used.length) {
      deps.recordResults(used.map(u => ({ patternId: u.patternId, result: mapUseResult(u.verdict, u.hinted) })), id)
        .catch(err => console.warn('[情境接話] 判定寫入失敗:', err));
    }
    updateTurn(log, g);
    persist();
    if (g !== gen) return;
    // 對方說洩漏 → 移出目標
    (res.removedTargets || []).forEach(code => {
      const t = targetsNow[Number(code.replace(/\D/g, '')) - 1];
      if (t) removedTargets.add(t.id);
    });
    history = [...histNow, { role: 'partner' as const, text: partnerNow.partnerEn, sig: partnerNow.sig }, { role: 'user' as const, text: (transcript || '…').slice(0, 300) }].slice(-6);
    const hasNext = !isLast && res.nextPartnerEn && res.nextSig;
    emit({ phase: 'feedback', thinking: false });
    const advance = () => {
      if (hasNext) {
        current = { partnerEn: res.nextPartnerEn!, partnerZh: res.nextPartnerZh || '', sig: res.nextSig!, lineType: res.nextLineType || 'statement' };
        emit({ turnIndex: view.turnIndex + 1 });
        playPartner(g);
      } else {
        finishImage(g);
      }
    };
    pendingAdvance = advance;
    if (view.auto) later(g, () => { pendingAdvance = null; advance(); }, AUTO_FEEDBACK_MS);
  };

  let pendingAdvance: (() => void) | null = null;

  const finishImage = (g: number) => {
    if (g !== gen) return;
    const next = view.imageIndex + 1;
    if (next >= images.length) {
      clearTimers();
      emit({ phase: 'summary', thinking: false, dueNotUsed: computeDueNotUsed() });
      persist(true);
      return;
    }
    if (view.phase !== 'feedback') emit({ phase: 'feedback' });
    const go = () => { pendingAdvance = null; void beginImage(g, next); };
    pendingAdvance = go;
    if (view.auto) later(g, go, AUTO_FEEDBACK_MS);
  };

  const beginImage = async (g: number, i: number) => {
    if (g !== gen) return;
    history = [];
    imageTargets = targetsFor();
    emit({ phase: 'loading', imageIndex: i, turnIndex: 0, scene: images[i].scene, textOnly: images[i].textOnly, thinking: true,
      targets: imageTargets.map(p => ({ id: p.id, text: p.text, meaningZh: p.meaningZh })), hinted: [] });
    requestOpener(i);
    let res: OpenerRes | null = null;
    try {
      res = await openers.get(i)!;
    } catch (err: any) {
      if (g === gen) fail(err?.message || '對方說產生失敗，按「繼續」再試一次');
      openers.delete(i);
      return;
    }
    if (g !== gen || !res) return;
    // 出題目標在開場句產生後才扣掉被移出的（與 opener 用的清單一致）
    imageTargets = imageTargets.filter(p => !removedTargets.has(p.id));
    emit({ targets: imageTargets.map(p => ({ id: p.id, text: p.text, meaningZh: p.meaningZh })) });
    deps.markSceneUsed(images[i].scene.id).catch(() => {});
    current = { partnerEn: res.partnerEn, partnerZh: res.partnerZh, sig: res.sig, lineType: res.lineType };
    requestOpener(i + 1);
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
      fn();
    },

    /** 暫停後繼續：從這一輪的對方說重新開始 */
    resume() {
      if (view.phase !== 'paused') return;
      gen++;
      firstListen = true;
      const g = gen;
      emit({ notice: undefined });
      if (current.partnerEn && images[view.imageIndex]) playPartner(g);
      else void beginImage(g, view.imageIndex);
    },

    setAuto(auto: boolean) { emit({ auto }); },

    /** 停止：清掉計時與回呼、取消錄音與播放；已送出的判定晚到時只寫入 */
    stop() {
      gen++;
      clearTimers();
      pendingAdvance = null;
      deps.cancelListen();
      deps.stopPlay();
      emit({ phase: view.turns.length ? 'summary' : 'stopped', thinking: false, dueNotUsed: computeDueNotUsed() });
      if (sessionId) persist(true);
    },

    /** 存進句庫：存的期間鎖住；同一輪同一句型只存一筆（盤點 F-7） */
    async saveUsage(turnIdArg: string, patternId: string, text: string) {
      const key = `${turnIdArg}_${patternId}`;
      if (usageDone.has(key)) return;
      const inflight = usageInFlight.get(key);
      if (inflight) return inflight;
      const turn = view.turns.find(t => t.turnId === turnIdArg);
      emit({ savingUsages: [...view.savingUsages, key] });
      const p = deps.saveUsage({ turnId: turnIdArg, patternId, text: text.trim().slice(0, 300), sceneId: turn?.sceneId || '' })
        .then(() => { usageDone.add(key); emit({ savedUsages: [...view.savedUsages, key] }); })
        .finally(() => { usageInFlight.delete(key); emit({ savingUsages: view.savingUsages.filter(k => k !== key) }); });
      usageInFlight.set(key, p);
      return p;
    },
  };
}

export type SceneGame = ReturnType<typeof createSceneGame>;
