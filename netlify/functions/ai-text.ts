import { ThinkingLevel } from '@google/genai';
import { verifyRealUser } from '../shared/auth';
import { callGeminiFreeThenPaid, callQualityText, callQualityTextMeta, callQualityTextTimed, EXTRACT_GROQ_TIMEOUT_MS, TRANSCRIBE_GEMINI_MODELS } from '../shared/aiKeys';
import {
    ANALYSIS_VERSION, ANALYSIS_DEADLINE_MS, ANALYSIS_GROQ_TIMEOUT_MS, ANALYSIS_MAX_TOKENS,
    buildAnalyzeSentencePrompt, normalizeSentenceAnalysis, validAnalyzePayload
} from '../shared/sentenceAnalysis';
import { validCuePayload, validCueCheckPayload, sanitizePracticeCue, sanitizeCueCheckAnswer } from '../shared/practiceCue';
import { transcriptFromGeminiResponse } from '../shared/transcribe';
import { PATTERN_CATEGORIES, isAcceptablePatternText, normalizeExtractedPatterns } from '../shared/extractNormalize';
import { enforceCategoryRelations } from '../shared/patternRelation';
import { normalizeCollocationText, normalizeCollocationResult, buildCollocationCheckAddon } from '../shared/collocationCheck';
import { normalizeLearnerLevel } from '../shared/learnerLevel';
import { buildMaterialScenesPrompt, normalizeMaterialScenes } from '../shared/sceneImage';
import {
    buildSceneOpenerPrompt, buildSceneTurnPrompt, normalizeSceneTurn, sanitizePartnerLine, sanitizePartnerZh,
    findLeakingTargets, signPartnerLine, verifyPartnerLine, partnerLineSecret, isPartnerLineType,
    MAX_TRANSCRIPT_CHARS, type PromptPattern, type HistoryLine, type SceneInfo,
} from '../shared/sceneDialogue';
import { callFreeQualityTextTimed } from '../shared/aiKeys';
import {
    buildCheckSentencePrompt,
    buildPracticeCuePrompt,
    buildPracticeCueCheckPrompt,
    buildRegenerateSeedsPrompt,
    buildExtractFromSentencePrompt,
    buildExtractFromTextPrompt,
    buildClassifyPatternsPrompt,
    buildSegmentMaterialPrompt,
    buildReviewRetellPrompt,
    buildReviewExtractionPrompt,
    normalizePrimaryCategories,
    TRANSCRIBE_PROMPT,
    cleanAndParseJSON,
    buildLevelCheckAddon
} from '../shared/prompts';


// ── 情境接話（語言模型改版 D）：輸入驗證 ──
const SCENE_FREE_EXHAUSTED = '今天的免費 AI 額度可能用完了（或 AI 暫時忙碌），請稍後或明天再試';
const SCENE_BAD_OUTPUT = 'AI 這次的回覆格式不對，請再試一次';
/** 免費模型都失敗（503）→ 額度用完的提示；其他（格式一直不合格）→ 請再試一次（審查 🟡） */
const sceneAiError = (e: any) => {
    const err: any = new Error(e?.status === 503 ? SCENE_FREE_EXHAUSTED : SCENE_BAD_OUTPUT);
    if (e?.status === 503) err.status = 503;
    return err;
};
const str = (v: any, max: number) => typeof v === 'string' && v.trim().length > 0 && v.length <= max;
const validScene = (s: any): s is SceneInfo => !!s && str(s.titleZh, 40) && str(s.settingZh, 200) && str(s.category, 20);
const validPromptPatterns = (list: any, max: number): list is PromptPattern[] =>
    Array.isArray(list) && list.length <= max && list.every((p: any) => p && typeof p.code === 'string' && /^P\d{1,2}$/.test(p.code)
        && str(p.text, 200) && (p.meaningZh === undefined || (typeof p.meaningZh === 'string' && p.meaningZh.length <= 300))
        && (p.usageContext === undefined || (typeof p.usageContext === 'string' && p.usageContext.length <= 300))
        && (p.category === undefined || typeof p.category === 'string'))
        && new Set(list.map((p: any) => p.code)).size === list.length;

const json = (status: number, body: Record<string, any>) =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

// 造句檢查用：把句子拆成小寫單字（忽略標點）
const toWords = (s: string): string[] =>
    s.toLowerCase().replace(/[^a-z0-9'\s]/g, ' ').split(/\s+/).filter(Boolean);

const sameWords = (a: string, b: string): boolean => toWords(a).join(' ') === toWords(b).join(' ');

// 修改範圍：建議句與原句相同的單字（依順序）佔一半以上＝部分調整，否則＝整句重寫
function revisionScope(original: string, revised: string): 'partial' | 'whole' {
    const a = toWords(original);
    const b = toWords(revised);
    if (a.length === 0 || b.length === 0) return 'whole';
    const dp: number[][] = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
    for (let i = 1; i <= a.length; i++) {
        for (let j = 1; j <= b.length; j++) {
            dp[i][j] = a[i - 1] === b[j - 1] ? dp[i - 1][j - 1] + 1 : Math.max(dp[i - 1][j], dp[i][j - 1]);
        }
    }
    return dp[a.length][b.length] / Math.max(a.length, b.length) >= 0.5 ? 'partial' : 'whole';
}

// 句型的固定字中，不算「有內容」的基本文法字
export default async (req: Request) => {
    if (req.method !== 'POST') return json(405, { error: 'Method Not Allowed' });

    const authResult = await verifyRealUser(req);
    if ('error' in authResult) {
        return json(authResult.status, { error: authResult.error });
    }

    let body: any;
    try {
        body = await req.json();
    } catch {
        return json(400, { error: '輸入格式不正確' });
    }

    const { task, payload } = body || {};
    // 英文程度（docs/plans/learner-level.md）：與 task、payload 同層；不認得 → B1。提示詞只用對照表文字
    const level = normalizeLearnerLevel(body?.learnerLevel);
    const ALLOWED_TASKS = [
        'checkSentence',
        'practiceCue',
        'practiceCueCheck',
        'regenerateSeeds',
        'extractFromSentence',
        'extractFromText',
        'transcribe',
        'classifyPatterns',
        'segmentMaterial',
        'reviewRetell',
        'reviewExtraction',
        'analyzeSentence',
        'materialScenes',
        'sceneOpener',
        'sceneTurn'
    ];
    if (!task || typeof task !== 'string' || !ALLOWED_TASKS.includes(task)) {
        return json(400, { error: '不支援的工作' });
    }

    const startTime = Date.now();
    try {
        let result: any;
        if (task === 'checkSentence') {
            if (
                !payload ||
                typeof payload.patternText !== 'string' ||
                typeof payload.userSentence !== 'string' ||
                payload.patternText.length < 1 ||
                payload.patternText.length > 500 ||
                payload.userSentence.length < 1 ||
                payload.userSentence.length > 500
            ) {
                return json(400, { error: '輸入格式不正確' });
            }
            // 類別選填：諺語有額外規則；不認得的值當作沒傳（docs/plans/review-auto-and-proverb.md ①）
            const category = typeof payload.category === 'string' && PATTERN_CATEGORIES.includes(payload.category) ? payload.category : undefined;
            // 語組選填（②）：語組本身不單獨造句，所以語組句型不帶語組
            const collocationText = category === 'collocation' ? undefined : normalizeCollocationText(payload.collocationText);
            const prompt = buildCheckSentencePrompt(payload.patternText, payload.userSentence, category)
                + (collocationText ? buildCollocationCheckAddon(collocationText) : '')
                + buildLevelCheckAddon(level);
            const config = { temperature: 0.2 };
            const text = await callQualityText(task, prompt, config.temperature);
            if (!text) {
                throw new Error('無法從 Gemini 取得內容');
            }
            const parsed = cleanAndParseJSON(text);
            // 整理格式：三項判斷一律是布林值；沒有建議時不回傳建議欄位（不可出現 undefined 或空字串）
            let revision = typeof parsed?.suggestedRevision === 'string' ? parsed.suggestedRevision.trim().slice(0, 500) : '';
            // 建議跟原句只差標點或大小寫時，視為沒有建議
            if (revision && sameWords(revision, payload.userSentence)) {
                revision = '';
            }
            const revisionNotes = (Array.isArray(parsed?.revisionNotes) ? parsed.revisionNotes : [])
                .filter((n: any) => typeof n === 'string' && n.trim())
                .map((n: string) => n.trim().slice(0, 300))
                .slice(0, 3);
            result = {
                natural: parsed?.natural === true,
                grammar: parsed?.grammar === true,
                spelling: parsed?.spelling === true,
                comment: String(parsed?.comment || '').trim().slice(0, 1000),
                ...(revision ? {
                    suggestedRevision: revision,
                    // 修改範圍由程式依單字差異判斷，不採用 AI 的判斷
                    suggestedRevisionScope: revisionScope(payload.userSentence, revision),
                    ...(revisionNotes.length > 0 ? { revisionNotes } : {})
                } : {}),
                ...normalizeCollocationResult(parsed, collocationText)
            };
        } else if (task === 'practiceCue') {
            if (!validCuePayload(payload)) {
                return json(400, { error: '輸入格式不正確' });
            }
            const prompt = buildPracticeCuePrompt(payload.sentenceText, payload.patternText);
            const text = await callQualityText(task, prompt, 0.4);
            if (!text) {
                throw new Error('無法從 Gemini 取得內容');
            }
            const cue = sanitizePracticeCue(cleanAndParseJSON(text));
            if (!cue) {
                throw new Error('產生的題目格式不正確');
            }
            result = cue;
        } else if (task === 'practiceCueCheck') {
            if (!validCueCheckPayload(payload)) {
                return json(400, { error: '輸入格式不正確' });
            }
            const prompt = buildPracticeCueCheckPrompt({ situationZh: payload.situationZh, partnerLineZh: typeof payload.partnerLineZh === 'string' ? payload.partnerLineZh : undefined, meaningZh: payload.meaningZh, patternText: payload.patternText });
            const text = await callQualityText(task, prompt, 0);
            result = { answer: sanitizeCueCheckAnswer(text || '') };
        } else if (task === 'regenerateSeeds') {
            const pattern = payload?.pattern;
            const avoidSentences = payload?.avoidSentences;
            if (
                !pattern ||
                typeof pattern.text !== 'string' ||
                typeof pattern.meaningZh !== 'string' ||
                typeof pattern.usageContext !== 'string' ||
                typeof pattern.category !== 'string' ||
                pattern.text.length > 1000 ||
                pattern.meaningZh.length > 1000 ||
                pattern.usageContext.length > 1000 ||
                pattern.category.length > 1000 ||
                !Array.isArray(avoidSentences) ||
                avoidSentences.length > 300 ||
                !avoidSentences.every((s: any) => typeof s === 'string' && s.length <= 500)
            ) {
                return json(400, { error: '輸入格式不正確' });
            }
            const prompt = buildRegenerateSeedsPrompt(pattern, avoidSentences, level);
            const config = { temperature: 0.8 };
            const text = await callQualityText(task, prompt, config.temperature);
            if (!text) {
                throw new Error('無法從 Gemini 取得內容');
            }
            const parsed = cleanAndParseJSON(text);
            if (!Array.isArray(parsed)) {
                throw new Error('產生的例句格式不正確，請再試一次');
            }
            const validExamples = parsed
                .filter(
                    (item: any) =>
                        item &&
                        typeof item.en === 'string' &&
                        typeof item.zh === 'string' &&
                        item.en.trim() !== '' &&
                        item.zh.trim() !== ''
                )
                .map((item: any) => ({
                    en: item.en.trim(),
                    zh: item.zh.trim()
                }));
            if (validExamples.length < 3) {
                throw new Error('產生的例句格式不正確，請再試一次');
            }
            result = { examples: validExamples };
        } else if (task === 'extractFromSentence') {
            if (
                !payload ||
                typeof payload.sentenceText !== 'string' ||
                typeof payload.sentenceTranslation !== 'string' ||
                payload.sentenceText.length < 1 ||
                payload.sentenceText.length > 1000 ||
                payload.sentenceTranslation.length > 1000 ||
                (payload.existingPatterns !== undefined && (
                    !Array.isArray(payload.existingPatterns) ||
                    payload.existingPatterns.length > 20 ||
                    !payload.existingPatterns.every((t: any) => typeof t === 'string' && t.length >= 1 && t.length <= 300)
                ))
            ) {
                return json(400, { error: '輸入格式不正確' });
            }
            const prompt = buildExtractFromSentencePrompt(payload.sentenceText, payload.sentenceTranslation, payload.existingPatterns || [], level);
            const config = { temperature: 0.2 };
            const { text, model: extractModel, groqFailed: extractGroqFailed, ms: extractMs } = await callQualityTextMeta(task, prompt, config.temperature, 'medium', { groqTimeoutMs: EXTRACT_GROQ_TIMEOUT_MS });
            if (!text) {
                throw new Error('無法從 Gemini 取得內容');
            }
            try {
                const patterns = normalizeExtractedPatterns(cleanAndParseJSON(text), 3);
                result = { patterns, meta: { model: extractModel, groqFailed: extractGroqFailed, ms: extractMs, level } };
            } catch (e: any) {
                throw new Error('解析語言模型句型失敗：' + e.message);
            }
        } else if (task === 'extractFromText') {
            if (
                !payload ||
                typeof payload.sourceText !== 'string' ||
                payload.sourceText.length < 1 ||
                payload.sourceText.length > 30000
            ) {
                return json(400, { error: '輸入格式不正確' });
            }
            const prompt = buildExtractFromTextPrompt(payload.sourceText, level);
            const config = { temperature: 0.2 };
            const startedAt = Date.now();
            let usedModel = '';
            const response = await callGeminiFreeThenPaid(task, (ai, model) => {
                usedModel = model;
                return ai.models.generateContent({ model, contents: prompt, config });
            });
            const text = response.text;
            if (!text) {
                throw new Error('無法從 Gemini 取得內容');
            }
            try {
                const patterns = normalizeExtractedPatterns(cleanAndParseJSON(text), 12);
                result = { patterns, meta: { model: usedModel, groqFailed: false, ms: Date.now() - startedAt, level } };
            } catch (e: any) {
                throw new Error('解析語言模型句型失敗：' + e.message);
            }
        } else if (task === 'classifyPatterns') {
            const candidates = payload?.candidates;
            const existing = payload?.existing;
            if (
                !Array.isArray(candidates) || candidates.length < 1 || candidates.length > 50 ||
                !Array.isArray(existing) || existing.length > 2000 ||
                // 類別選填（擁有者 2026-11-29）：有傳就必須是四類之一
                !candidates.every((c: any) => c && typeof c.text === 'string' && c.text.length >= 1 && c.text.length <= 300 && typeof c.meaningZh === 'string' && c.meaningZh.length <= 500 && (c.category === undefined || PATTERN_CATEGORIES.includes(c.category))) ||
                !existing.every((e: any) => e && typeof e.id === 'string' && e.id.length >= 1 && e.id.length <= 100 && typeof e.text === 'string' && e.text.length <= 300 && typeof e.meaningZh === 'string' && e.meaningZh.length <= 500 && (e.category === undefined || PATTERN_CATEGORIES.includes(e.category)))
            ) {
                return json(400, { error: '輸入格式不正確' });
            }
            const prompt = buildClassifyPatternsPrompt(candidates, existing);
            const config = { temperature: 0.1 };
            const response = await callGeminiFreeThenPaid(task, (ai, model) =>
                ai.models.generateContent({ model, contents: prompt, config })
            );
            const text = response.text;
            if (!text) {
                throw new Error('無法從 Gemini 取得內容');
            }
            const parsed = cleanAndParseJSON(text);
            const rawResults = Array.isArray(parsed?.results) ? parsed.results : [];
            const existingIds = new Set(existing.map((e: any) => e.id));
            // 逐筆檢查 AI 回傳的關係，對不上的一律視為新的
            const results = candidates.map((_: any, i: number) => {
                const r = rawResults.find((x: any) => x && x.index === i);
                const relation = r?.relation;
                if ((relation === 'duplicate' || relation === 'variant' || relation === 'synonym') && typeof r.matchId === 'string' && existingIds.has(r.matchId)) {
                    return { index: i, relation, matchId: r.matchId };
                }
                if (relation === 'duplicate' && Number.isInteger(r.matchCandidateIndex) && r.matchCandidateIndex >= 0 && r.matchCandidateIndex < i) {
                    return { index: i, relation, matchCandidateIndex: r.matchCandidateIndex };
                }
                return { index: i, relation: 'new' };
            });
            // 類別不同、文字不同不可算重複（不完全信任 AI 的判斷）
            result = { results: enforceCategoryRelations(results, candidates, existing) };
        } else if (task === 'materialScenes') {
            // 語言模型改版 C：從最近的跟讀教材產生 1～2 個情境（docs/plans/lm-revamp.md）
            const materials = payload?.materials;
            const existingTitles = payload?.existingTitles;
            if (
                !Array.isArray(materials) || materials.length < 1 || materials.length > 3 ||
                !materials.every((m: any) => m && typeof m.id === 'string' && m.id.length <= 100 && typeof m.title === 'string' && m.title.length <= 200 && typeof m.excerpt === 'string' && m.excerpt.length <= 2000) ||
                !Array.isArray(existingTitles) || existingTitles.length > 300 || !existingTitles.every((t: any) => typeof t === 'string' && t.length <= 40)
            ) {
                return json(400, { error: '輸入格式不正確' });
            }
            const prompt = buildMaterialScenesPrompt(materials, existingTitles);
            const ids = materials.map((m: any) => m.id);
            let scenes: ReturnType<typeof normalizeMaterialScenes> = [];
            // 產出的描述有文字類字或格式不合就丟掉；全部被丟掉時重產一次（盤點 P-9）
            for (let attempt = 0; attempt < 2 && scenes.length === 0; attempt++) {
                const response = await callGeminiFreeThenPaid(task, (ai, model) =>
                    ai.models.generateContent({ model, contents: prompt, config: { temperature: 0.7, responseMimeType: 'application/json' } })
                );
                try {
                    scenes = normalizeMaterialScenes(cleanAndParseJSON(response.text || ''), existingTitles, ids);
                } catch {
                    scenes = [];
                }
            }
            result = { scenes };
        } else if (task === 'sceneOpener') {
            const { scene, targets, lineType } = payload || {};
            if (!validScene(scene) || !validPromptPatterns(targets, 3) || !isPartnerLineType(lineType)) {
                return json(400, { error: '輸入格式不正確' });
            }
            const secret = partnerLineSecret();
            if (!secret) throw new Error('伺服器缺少設定');
            let activeTargets: PromptPattern[] = targets;
            let line: { en: string; zh: string; type: string } | null = null;
            let model = '';
            let avoid: string[] = [];
            const removed: string[] = [];
            // 防洩漏：用到目標句型的固定字 → 重產一次；仍用到 → 把那些句型移出這次目標（盤點 P-6）
            for (let attempt = 0; attempt < 2; attempt++) {
                let parsed: any = null;
                try {
                    const r = await callFreeQualityTextTimed(task, buildSceneOpenerPrompt(scene, activeTargets, lineType, avoid), 0.8, {
                        deadlineMs: 15000, groqTimeoutMs: 7000, minRemainingMs: 5000, maxTokens: 1500,
                        validate: (t) => { parsed = cleanAndParseJSON(t); if (!sanitizePartnerLine(parsed?.partnerEn)) throw new Error('對方說不合格'); },
                    });
                    model = r.model;
                } catch (e: any) {
                    if (line) {
                        // 重產失敗：保留第一次的句子，但它洩漏的目標要移出（審查 🟠）
                        removed.push(...avoid);
                        activeTargets = activeTargets.filter(t => !avoid.includes(t.code));
                        break;
                    }
                    throw sceneAiError(e);
                }
                const en = sanitizePartnerLine(parsed?.partnerEn)!;
                // 沒被指定問句時不可改成問句（PR #69 規則）
                const reported = isPartnerLineType(parsed?.lineType) ? parsed.lineType : lineType;
                line = { en, zh: sanitizePartnerZh(parsed?.partnerZh), type: reported === 'question' && lineType !== 'question' ? lineType : reported };
                const leaks = findLeakingTargets(en, activeTargets);
                if (leaks.length === 0) break;
                if (attempt === 0) { avoid = leaks; continue; }
                removed.push(...leaks);
                activeTargets = activeTargets.filter(t => !leaks.includes(t.code));
            }
            if (!line) throw sceneAiError({ status: 503 });
            result = { partnerEn: line.en, partnerZh: line.zh, lineType: line.type, sig: signPartnerLine(line.en, secret), removedTargets: removed, model };
        } else if (task === 'sceneTurn') {
            const { scene, history, partnerEn, sig, transcript, candidates, isLastTurn, lineType, targets } = payload || {};
            const secret = partnerLineSecret();
            if (!secret) throw new Error('伺服器缺少設定');
            // 前端送來的歷史限制輪數與字數；對方說只接受後端產生過的（簽章）
            const validHistory = Array.isArray(history) && history.length <= 6 && history.every((h: any) =>
                h && (h.role === 'user' || (h.role === 'partner' && verifyPartnerLine(String(h.text || ''), h.sig, secret))) && str(h.text, 300));
            if (
                !validScene(scene) || !validHistory || typeof partnerEn !== 'string' || !verifyPartnerLine(partnerEn, sig, secret) ||
                typeof transcript !== 'string' || transcript.length > MAX_TRANSCRIPT_CHARS ||
                !validPromptPatterns(candidates, 15) || (targets !== undefined && !validPromptPatterns(targets, 3)) ||
                typeof isLastTurn !== 'boolean' || (lineType !== undefined && !isPartnerLineType(lineType))
            ) {
                return json(400, { error: '輸入格式不正確' });
            }
            const hist: HistoryLine[] = history.map((h: any) => ({ role: h.role, text: String(h.text).replace(/\s+/g, ' ').trim() }));
            const clean = transcript.replace(/<<<|>>>/g, ' ').replace(/\s+/g, ' ').trim();
            if (!clean) {
                // 沒有說話：不呼叫 AI（節省免費額度）
                result = { used: [], replyFits: false, recognitionSuspect: false, noContent: true, model: '' };
                return json(200, result);
            }
            const tgts: PromptPattern[] = targets || [];
            const prompt = buildSceneTurnPrompt(scene, hist, partnerEn, clean, candidates, { isLastTurn, nextLineType: lineType, targets: tgts });
            let parsed: any = null;
            let model = '';
            try {
                const r = await callFreeQualityTextTimed(task, prompt, 0.2, {
                    deadlineMs: 15000, groqTimeoutMs: 8000, minRemainingMs: 5000, maxTokens: 3000,
                    // 完整契約：used 是陣列、replyFits 是布林、不是最後一輪要有合格的下一句；不合格就改用下一個免費模型（Codex 🟠）
                    validate: (t) => {
                        const p = cleanAndParseJSON(t);
                        if (!p || typeof p !== 'object' || Array.isArray(p) || !Array.isArray(p.used) || typeof p.replyFits !== 'boolean') throw new Error('格式不符');
                        if (!isLastTurn && !sanitizePartnerLine(p.nextPartnerEn)) throw new Error('缺少下一句');
                        normalizeSceneTurn(p, { candidates, transcript: clean });
                        parsed = p;
                    },
                });
                model = r.model;
            } catch (e: any) {
                throw sceneAiError(e);
            }
            const judged = normalizeSceneTurn(parsed, { candidates, transcript: clean });
            const out: Record<string, any> = { ...judged, used: judged.used.map(({ match, ...u }) => u), model };
            if (!isLastTurn) {
                const next = sanitizePartnerLine(parsed?.nextPartnerEn);
                if (next) {
                    out.nextPartnerEn = next;
                    out.nextPartnerZh = sanitizePartnerZh(parsed?.nextPartnerZh);
                    out.nextLineType = isPartnerLineType(parsed?.nextLineType) ? parsed.nextLineType : (lineType || 'statement');
                    out.nextSig = signPartnerLine(next, secret);
                    // 下一句仍用到目標句型 → 移出目標（不為下一句再呼叫一次，節省免費額度）
                    out.removedTargets = findLeakingTargets(next, tgts);
                }
            }
            result = out;
        } else if (task === 'segmentMaterial') {
            const sentences = payload?.sentences;
            if (
                !Array.isArray(sentences) || sentences.length < 1 || sentences.length > 400 ||
                !sentences.every((s: any) => typeof s === 'string' && s.length >= 1 && s.length <= 1000)
            ) {
                return json(400, { error: '輸入格式不正確' });
            }
            const n = sentences.length;
            // AI 結果不合規則時，改為每 8 句一段
            const fallbackSegments = () => {
                const segs: { title: string; start: number; end: number }[] = [];
                for (let s = 0; s < n; s += 8) {
                    segs.push({ title: `第 ${segs.length + 1} 段`, start: s, end: Math.min(n - 1, s + 7) });
                }
                return segs;
            };
            let segments = fallbackSegments();
            if (n >= 3) {
                const prompt = buildSegmentMaterialPrompt(sentences);
                const config = { temperature: 0.2 };
                const response = await callGeminiFreeThenPaid(task, (ai, model) =>
                    ai.models.generateContent({ model, contents: prompt, config })
                );
                const text = response.text;
                if (!text) {
                    throw new Error('無法從 Gemini 取得內容');
                }
                const parsed = cleanAndParseJSON(text);
                const raw = (Array.isArray(parsed?.segments) ? parsed.segments : [])
                    .filter((x: any) => x && Number.isInteger(x.start) && Number.isInteger(x.end))
                    .map((x: any) => ({ title: String(x.title || '').trim().slice(0, 30), start: x.start, end: x.end }))
                    .sort((a: any, b: any) => a.start - b.start);
                let expected = 0;
                let valid = raw.length > 0;
                for (const seg of raw) {
                    if (seg.start !== expected || seg.end < seg.start || seg.end >= n) {
                        valid = false;
                        break;
                    }
                    expected = seg.end + 1;
                }
                if (valid && expected === n) {
                    segments = raw.map((seg: any, i: number) => ({ ...seg, title: seg.title || `第 ${i + 1} 段` }));
                }
            } else {
                segments = [{ title: '第 1 段', start: 0, end: n - 1 }];
            }
            result = { segments };
        } else if (task === 'reviewExtraction') {
            const sentenceText = payload?.sentenceText;
            const candidates = payload?.candidates;
            if (
                typeof sentenceText !== 'string' || sentenceText.length < 1 || sentenceText.length > 1000 ||
                !Array.isArray(candidates) || candidates.length < 1 || candidates.length > 3 ||
                !candidates.every((c: any) => c &&
                    PATTERN_CATEGORIES.includes(c.category) &&
                    typeof c.text === 'string' && c.text.length >= 1 && c.text.length <= 300 &&
                    typeof c.meaningZh === 'string' && c.meaningZh.length <= 500 &&
                    typeof c.learningPoint === 'string' && c.learningPoint.length <= 300)
            ) {
                return json(400, { error: '輸入格式不正確' });
            }
            const prompt = buildReviewExtractionPrompt(
                sentenceText,
                candidates.map((c: any, i: number) => ({ index: i, category: c.category, text: c.text, meaningZh: c.meaningZh, learningPoint: c.learningPoint })), level
            );
            const config = { temperature: 0.1 };
            const { text, model: reviewModel, groqFailed: reviewGroqFailed, ms: reviewMs } = await callQualityTextMeta(task, prompt, config.temperature, 'low', { groqTimeoutMs: EXTRACT_GROQ_TIMEOUT_MS });
            if (!text) {
                throw new Error('無法從 Gemini 取得內容');
            }
            const parsed = cleanAndParseJSON(text);
            const raw = Array.isArray(parsed?.results) ? parsed.results : [];
            // 每個候選都要有結果；AI 沒回的一律保留。修正後的寫法也要通過品質把關，否則刪除
            const results = candidates.map((c: any, i: number) => {
                const r = raw.find((x: any) => x && x.index === i);
                const reason = String(r?.reason || '').trim().slice(0, 200);
                if (r?.action === 'drop') return { index: i, action: 'drop', reason };
                if (r?.action === 'fix' && typeof r.text === 'string' && r.text.trim()) {
                    const fixed = r.text.trim().slice(0, 300);
                    if (fixed === c.text) return { index: i, action: 'keep' };
                    return isAcceptablePatternText(c.category, fixed)
                        ? { index: i, action: 'fix', text: fixed, reason }
                        : { index: i, action: 'drop', reason: reason || '修正後的寫法仍不合格' };
                }
                return { index: i, action: 'keep' };
            });
            result = { results, meta: { model: reviewModel, groqFailed: reviewGroqFailed, ms: reviewMs, level } };
        } else if (task === 'reviewRetell') {
            const segmentText = payload?.segmentText;
            const transcript = payload?.transcript;
            const targetPatterns = payload?.targetPatterns;
            if (
                typeof segmentText !== 'string' || segmentText.length < 1 || segmentText.length > 8000 ||
                typeof transcript !== 'string' || transcript.trim().length < 1 || transcript.length > 5000 ||
                !Array.isArray(targetPatterns) || targetPatterns.length > 5 ||
                !targetPatterns.every((p: any) => p && typeof p.id === 'string' && p.id.length >= 1 && p.id.length <= 100 && typeof p.text === 'string' && p.text.length <= 300 && typeof p.meaningZh === 'string' && p.meaningZh.length <= 500
                    && (p.category === undefined || (typeof p.category === 'string' && p.category.length <= 30))
                    && (p.usageContext === undefined || (typeof p.usageContext === 'string' && p.usageContext.length <= 500)))
            ) {
                return json(400, { error: '輸入格式不正確' });
            }
            const prompt = buildReviewRetellPrompt(segmentText, transcript, targetPatterns);
            const config = { temperature: 0.3 };
            const text = await callQualityText(task, prompt, config.temperature);
            if (!text) {
                throw new Error('無法從 Gemini 取得內容');
            }
            const parsed = cleanAndParseJSON(text);
            const strList = (v: any, max: number) => (Array.isArray(v) ? v : [])
                .filter((x: any) => typeof x === 'string' && x.trim())
                .map((x: string) => x.trim().slice(0, 300))
                .slice(0, max);
            const clampScore = (v: any) => {
                const num = Math.round(Number(v));
                return Number.isFinite(num) ? Math.min(100, Math.max(0, num)) : 0;
            };
            const corrections = (Array.isArray(parsed?.corrections) ? parsed.corrections : [])
                .filter((c: any) => c && typeof c.original === 'string' && typeof c.better === 'string' && c.better.trim())
                .map((c: any) => ({
                    original: c.original.trim().slice(0, 300),
                    better: c.better.trim().slice(0, 300),
                    note: String(c.note || '').trim().slice(0, 300)
                }))
                .slice(0, 5);
            // 每個建議句型都要有一筆；判定以情境接話同一套規則驗證（語言模型改版 F、驗收 21）：
            // evidence 要在複述逐字稿裡、比對得到句型；用錯要有 wrongType；只差易混淆字或缺 wrongType 降為用對（須完整比對）
            const rawUsage = Array.isArray(parsed?.patternUsage) ? parsed.patternUsage : [];
            const candidates = targetPatterns.map((p: any, i: number) => ({ code: `P${i + 1}`, id: p.id, text: p.text, category: p.category }));
            const judged = normalizeSceneTurn({
                recognitionSuspect: parsed?.recognitionSuspect === true,   // 疑似辨識錯誤時不判用錯（與情境接話相同；Codex）
                noContent: parsed?.noContent === true,
                used: rawUsage.map((u: any) => {
                    const c = candidates.find((x: any) => x.id === u?.id);
                    if (!c || (u?.status !== 'correct' && u?.status !== 'incorrect')) return null;
                    return { code: c.code, verdict: u.status === 'incorrect' ? 'wrong' : 'correct', evidence: u.evidence, wrongType: u.wrongType, corrected: u.corrected, noteZh: u.note };
                }).filter(Boolean),
            }, { candidates, transcript });
            const patternUsage = targetPatterns.map((p: any) => {
                const j = judged.used.find(x => x.patternId === p.id);
                const u = rawUsage.find((x: any) => x && x.id === p.id && (!j || String(x.evidence || '').trim() === j.evidence)) || rawUsage.find((x: any) => x && x.id === p.id);
                const status = !j ? 'unused' : j.verdict === 'wrong' ? 'incorrect' : 'correct';
                // 判定被後端改掉時，不沿用 AI 原本的說明（避免標籤與說明矛盾；子代理 🟠）
                const changed = String(u?.status || 'unused') !== status;
                const note = !changed ? String(u?.note || '').trim().slice(0, 300)
                    : status === 'unused' && u?.status === 'correct' ? '系統沒有在你的複述裡找到這個句型的完整用法'
                    : status === 'correct' && u?.status === 'incorrect' ? '這裡的差異可能是語音辨識造成的，不算用錯'
                    : '';
                return {
                    id: p.id, status, note,
                    ...(j ? { evidence: j.evidence } : {}), ...(j?.wrongType ? { wrongType: j.wrongType } : {}), ...(j?.corrected ? { corrected: j.corrected } : {}),
                };
            });
            result = {
                coverage: {
                    covered: strList(parsed?.coverage?.covered, 8),
                    missed: strList(parsed?.coverage?.missed, 4)
                },
                corrections,
                patternUsage,
                modelAnswer: String(parsed?.modelAnswer || '').trim().slice(0, 600),
                comment: String(parsed?.comment || '').trim().slice(0, 600),
                contentScore: clampScore(parsed?.contentScore),
                languageScore: clampScore(parsed?.languageScore),
                contract: 2   // 新判定契約：用錯已驗證，可以影響複習排程
            };
        } else if (task === 'analyzeSentence') {
            // 句子全面解析（docs/plans/sentence-analysis.md）：一次產生 A～G，整體 50 秒截止
            if (typeof payload?.sentenceText === 'string' && payload.sentenceText.length > 1000) {
                return json(400, { error: '句子太長，無法解析（上限 1000 字）' });
            }
            if (!validAnalyzePayload(payload)) {
                return json(400, { error: '輸入格式不正確' });
            }
            const prompt = buildAnalyzeSentencePrompt(payload);
            // 正規化當成驗證：Groq 截斷或格式不合格 → 同一個截止時間內改用 Gemini（docs/plans/review-fixes-50-51.md #1）
            const parse = (t: string) => normalizeSentenceAnalysis(cleanAndParseJSON(t), payload.sentenceText);
            let text: string;
            let model: string;
            try {
                ({ text, model } = await callQualityTextTimed(task, prompt, 0.3, {
                    deadlineMs: ANALYSIS_DEADLINE_MS,
                    groqTimeoutMs: ANALYSIS_GROQ_TIMEOUT_MS,
                    maxTokens: ANALYSIS_MAX_TOKENS,
                    validate: (t) => { if (!t) throw new Error('沒有內容'); parse(t); },
                }));
            } catch (e: any) {
                if (Number(e?.status) === 503) throw e;
                throw new Error('解析結果不完整，請再試一次（' + e.message + '）');
            }
            result = { analysis: parse(text), model, version: ANALYSIS_VERSION };
        } else if (task === 'transcribe') {
            if (
                !payload ||
                typeof payload.audioBase64 !== 'string' ||
                typeof payload.mimeType !== 'string' ||
                payload.audioBase64.length < 1 ||
                payload.audioBase64.length > 4000000 ||
                payload.mimeType.length < 1 ||
                payload.mimeType.length > 100
            ) {
                return json(400, { error: '輸入格式不正確' });
            }
            const contents = [
                TRANSCRIBE_PROMPT,
                { inlineData: { mimeType: payload.mimeType.split(';')[0], data: payload.audioBase64 } }
            ];
            const config = {
                temperature: 0.1,
                thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL }
            };
            // 記下實際成功的模型（依序嘗試，最後一次呼叫的就是成功的那個），回傳給前端顯示（診斷用）
            let usedModel = '';
            const response = await callGeminiFreeThenPaid(task, (ai, model) => {
                usedModel = model;
                return ai.models.generateContent({ model, contents, config });
            }, TRANSCRIBE_GEMINI_MODELS);
            // 空字串是合法結果（指令要求「沒有人聲就回傳空白」）；缺少文字的異常回應則當成失敗
            const transcript = transcriptFromGeminiResponse(response);
            if (transcript === null) {
                throw new Error('Gemini API 回傳格式異常');
            }
            result = { text: transcript, model: usedModel };
        }

        return json(200, result);
    } catch (err: any) {
        const status = err?.status === 503 ? 503 : 500;
        return json(status, { error: err?.message || '未知錯誤' });
    } finally {
        console.log(`[ai-text] ${task} 總耗時 ${Date.now() - startTime}ms`);
    }
};
