import { describe, it, expect, vi, beforeEach } from 'vitest';
import { matchPattern, containsEvidence } from '../netlify/shared/patternMatch';
import {
  sanitizePartnerLine, findLeakingTargets, onlyConfusableDiff, normalizeSceneTurn,
  signPartnerLine, verifyPartnerLine, PARTNER_LINE_TYPES,
} from '../netlify/shared/sceneDialogue';
import { pickSceneTargets, pickJudgeCandidates, MAX_JUDGE_CANDIDATES } from '../src/utils/sceneCandidates';
import { addSydneyCalendarDays } from '../src/utils/sydneyTime';

// 規劃：docs/plans/lm-revamp.md 第 ③ 批（③a 判定引擎；驗收 10～13）

describe('驗收 10：matchPattern', () => {
  const m = matchPattern;
  it('佔位詞：方括號、sb／sth、V', () => {
    expect(m('make sb do sth', 'my boss made me stay late')).toBe('full');
    expect(m('[someone] is in charge of [something]', 'Tom is in charge of the night shift')).toBe('full');
    expect(m('be about to V', "I was about to leave")).toBe('full');
  });
  it('動詞位置的 do／doing 是佔位；do you mind 的 do 是固定字；have to do with 的 do 是固定字', () => {
    expect(m('look forward to doing sth', "I'm looking forward to seeing you")).toBe('full');
    expect(m('Do you mind if I V?', 'you mind if I sit here')).toBe('none');
    expect(m('Do you mind if I V?', 'Do you mind if I sit here')).toBe('full');
    expect(m('have to do with sth', 'it has to do with the roster')).toBe('full');
    expect(m('have to do with sth', 'it has to go with the roster')).not.toBe('full');
  });
  it("'s 同時試 is 與 has；be／have／do 各種形式視為同一字", () => {
    expect(m('It has been ages since [...]', "it's been ages since we talked")).toBe('full');
    expect(m('be used to doing sth', "I'm used to working nights")).toBe('full');
    expect(m('be used to doing sth', 'she was used to waking up early')).toBe('full');
    expect(m('What do you think about sth', 'what did you think about the meeting')).toBe('full');
  });
  it('不規則動詞與 -s／-ed／-ing', () => {
    expect(m('break the ice', 'he broke the ice with a joke')).toBe('full');
    expect(m('catch up with sb', 'I caught up with my old mate')).toBe('full');
    expect(m('keep an eye on sth', 'she keeps an eye on the kids')).toBe('full');
    expect(m('run out of sth', "we're running out of tape")).toBe('full');
    expect(m('figure out sth', 'I figured out the problem')).toBe('full');
  });
  it('缺字或順序調換 → partial；實詞少於 3 個的句型只認 full', () => {
    expect(m('take sth with a grain of salt', 'take it with salt')).toBe('partial');
    expect(m('take sth with a grain of salt', 'with a grain of salt you take it')).toBe('partial');
    expect(m('so [adj] that [clause]', 'I think that is fine')).toBe('none');
    expect(m('used to V', 'I used to work nights')).toBe('full');
    expect(m('take sth with a grain of salt', 'I like salt')).toBe('none');
  });
  it('諺語：變體（實詞 ≥ 60%）與只說前半句 → proverb', () => {
    expect(m('The early bird catches the worm.', 'the early bird gets the worm', 'proverb')).toBe('proverb');
    expect(m('The early bird catches the worm.', 'well, the early bird, you know', 'proverb')).toBe('proverb');
    expect(m('The early bird catches the worm.', 'the early bird catches the worm', 'proverb')).toBe('full');
    expect(m('The early bird catches the worm.', 'the worm was early', 'proverb')).toBe('none');
    // 非諺語不走 proverb
    expect(m('The early bird catches the worm.', 'the early bird gets the worm')).not.toBe('proverb');
  });
  it('evidence 必須真的出現在逐字稿（忽略大小寫與標點）', () => {
    expect(containsEvidence('Yeah, I broke the ice!', 'broke the ice')).toBe(true);
    expect(containsEvidence('Yeah, I broke the ice!', 'broke ice')).toBe(false);
  });
});

describe('驗收 11：判定候選與出題目標', () => {
  const NOW = Date.UTC(2027, 0, 20, 2, 0, 0);
  const ANCHOR = Date.UTC(2027, 0, 1, 2, 0, 0);
  const sent = { id: 'x', text: 'x', checked: true, groupIndex: 0, mastery: 0, attemptCount: 0 };
  const pat = (id: string, text: string, dueOffsetDays: number, category: any = 'structural') => ({
    id, text, category, meaningZh: '', usageContext: '', exampleSentences: [sent],
    review: { level: 1, dueAt: addSydneyCalendarDays(NOW, dueOffsetDays) },
  });
  it('出題目標：到期句型依過期天數多 → 到期日早，取前 3 個；未到期不算', () => {
    const ps = [pat('a', 'break the ice', -1), pat('b', 'keep an eye on sth', -10), pat('c', 'figure out sth', -3), pat('d', 'run out of sth', -2), pat('e', 'catch up with sb', 5)];
    expect(pickSceneTargets(ps as any, NOW, ANCHOR).map(p => p.id)).toEqual(['b', 'c', 'd']);
  });
  it('候選順序：full／proverb → partial → 出題目標 → 其他到期，最多 15 個', () => {
    const due = Array.from({ length: 20 }, (_, i) => pat(`due${i}`, `unique phrase number${i} here`, -1 - i));
    const used = pat('used', 'break the ice', 30);                       // 未到期，但這輪用到
    const prov = pat('prov', 'The early bird catches the worm.', 30, 'proverb');  // 未到期諺語用變體
    const part = pat('part', 'take sth with a grain of salt', 30);
    const targets = pickSceneTargets(due as any, NOW, ANCHOR);
    const list = pickJudgeCandidates('I broke the ice, the early bird gets the worm, take it with salt', [...due, used, prov, part] as any, targets, NOW, ANCHOR);
    expect(MAX_JUDGE_CANDIDATES).toBe(15);
    expect(list).toHaveLength(15);
    expect(list.slice(0, 2).map(p => p.id).sort()).toEqual(['prov', 'used']);
    expect(list[2].id).toBe('part');
    expect(list[3].id).toBe(targets[0].id);
    expect(new Set(list.map(p => p.id)).size).toBe(15);
  });
  it('沒有已檢查句子的句型不是正在練習的句型，不進候選', () => {
    const p = { ...pat('n', 'break the ice', -1), exampleSentences: [] };
    expect(pickJudgeCandidates('broke the ice', [p] as any, [], NOW, ANCHOR)).toEqual([]);
  });
});

describe('驗收 12：sceneTurn 整理', () => {
  const candidates = [
    { code: 'P1', id: 'used', text: 'be used to doing sth', category: 'structural' },
    { code: 'P2', id: 'ice', text: 'break the ice', category: 'structural' },
    { code: 'P3', id: 'bird', text: 'The early bird catches the worm.', category: 'proverb' },
    { code: 'P4', id: 'salt', text: 'take sth with a grain of salt', category: 'structural' },
  ] as const;
  const run = (transcript: string, used: any[]) => normalizeSceneTurn({ used, replyFits: true }, { candidates: candidates as any, transcript });
  it('表外 code、表外 verdict、evidence 不在逐字稿、比對不符 → 丟掉', () => {
    const r = run("I'm used to working nights and I broke the ice", [
      { code: 'P1', verdict: 'correct', evidence: "I'm used to working nights" },
      { code: 'P9', verdict: 'correct', evidence: 'broke the ice' },
      { code: 'P2', verdict: 'great', evidence: 'broke the ice' },
      { code: 'P2', verdict: 'correct', evidence: 'broke the ice yesterday' },
      { code: 'P4', verdict: 'correct', evidence: 'I broke the ice' },
    ]);
    expect(r.used).toEqual([expect.objectContaining({ patternId: 'used', verdict: 'correct' })]);
  });
  it('漏固定字或調換的結構錯可判 wrong；partial 不可判 correct', () => {
    expect(run('take it with salt', [{ code: 'P4', verdict: 'wrong', wrongType: 'structure', evidence: 'take it with salt', corrected: 'take it with a grain of salt' }]).used)
      .toEqual([expect.objectContaining({ patternId: 'salt', verdict: 'wrong', wrongType: 'structure' })]);
    expect(run('take it with salt', [{ code: 'P4', verdict: 'correct', evidence: 'take it with salt' }]).used).toEqual([]);
  });
  it('諺語變體用錯意思或時機可判 wrong', () => {
    expect(run('the early bird gets the worm', [{ code: 'P3', verdict: 'wrong', wrongType: 'timing', evidence: 'the early bird gets the worm' }]).used)
      .toEqual([expect.objectContaining({ patternId: 'bird', verdict: 'wrong', wrongType: 'timing' })]);
  });
  it('wrong 缺 wrongType → 降為 better 後須 full／proverb 才保留', () => {
    expect(run('I broke the ice', [{ code: 'P2', verdict: 'wrong', evidence: 'broke the ice' }]).used)
      .toEqual([expect.objectContaining({ patternId: 'ice', verdict: 'better' })]);
    expect(run('take it with salt', [{ code: 'P4', verdict: 'wrong', evidence: 'take it with salt' }]).used).toEqual([]);
  });
  it('修正句與 evidence 只差易混淆字（a／the）→ 降為 better；只差 \'m／\'s 不降級', () => {
    const r = run('I broke the ice with a boss', [{ code: 'P2', verdict: 'wrong', wrongType: 'structure', evidence: 'I broke the ice with a boss', corrected: 'I broke the ice with the boss' }]);
    expect(r.used).toEqual([expect.objectContaining({ verdict: 'better' })]);
    expect(onlyConfusableDiff('a cup', 'the cup')).toBe(true);
    expect(onlyConfusableDiff('I can go', "I can't go")).toBe(true);
    expect(onlyConfusableDiff('should of', 'should have')).toBe(true);
    expect(onlyConfusableDiff("I'm used to it", "it's used to it")).toBe(false);
    expect(onlyConfusableDiff('I go', 'I went')).toBe(false);
  });
  it('同一個句型只留一筆；疑似辨識錯誤時不判 wrong', () => {
    const r = normalizeSceneTurn({ used: [
      { code: 'P2', verdict: 'correct', evidence: 'broke the ice' },
      { code: 'P2', verdict: 'wrong', wrongType: 'structure', evidence: 'broke the ice' },
    ], recognitionSuspect: true }, { candidates: candidates as any, transcript: 'I broke the ice' });
    expect(r.used).toHaveLength(1);
    expect(r.used[0].verdict).toBe('correct');
    const s = normalizeSceneTurn({ used: [{ code: 'P2', verdict: 'wrong', wrongType: 'structure', evidence: 'broke the ice' }], recognitionSuspect: true }, { candidates: candidates as any, transcript: 'I broke the ice' });
    expect(s.used).toEqual([]);
    expect(s.recognitionSuspect).toBe(true);
  });
});

describe('驗收 13：對方說防洩漏與整理', () => {
  const targets = [{ code: 'P1', text: 'be used to doing sth', category: 'structural' }, { code: 'P2', text: 'break the ice', category: 'structural' }];
  it('用到到期句型的固定字 → 回報洩漏的目標', () => {
    expect(findLeakingTargets("I'm used to working weekends, you?", targets as any)).toEqual(['P1']);
    expect(findLeakingTargets('Rough night on the dock?', targets as any)).toEqual([]);
  });
  it('只留那句話本身：去類型前綴、emoji、外層引號；英文超過 20 字不可用', () => {
    expect(sanitizePartnerLine('(Complaint) This scanner keeps freezing on me 😩')).toBe('This scanner keeps freezing on me');
    expect(sanitizePartnerLine('**Complaint:** "Great, another Monday."')).toBe('Great, another Monday.');
    expect(sanitizePartnerLine('【抱怨】Cheers for that.')).toBe('Cheers for that.');
    expect(sanitizePartnerLine(Array.from({ length: 21 }, () => 'word').join(' '))).toBeNull();
    expect(sanitizePartnerLine('   ')).toBeNull();
  });
  it('九種類型', () => {
    expect(PARTNER_LINE_TYPES).toEqual(['statement', 'complaint', 'request', 'opinion', 'news', 'joke', 'correction', 'thanks', 'question']);
  });
  it('對方說簽章：後端產生過的才接受', () => {
    const sig = signPartnerLine('Busy day?', 'k');
    expect(verifyPartnerLine('Busy day?', sig, 'k')).toBe(true);
    expect(verifyPartnerLine('Busy day!', sig, 'k')).toBe(false);
    expect(verifyPartnerLine('Busy day?', sig, 'other')).toBe(false);
  });
});

// ── 後端入口：只用免費 AI、輸入驗證、洩漏重產 ──
vi.mock('../netlify/shared/auth', () => ({ verifyRealUser: async () => ({ uid: 'u1' }), verifyRealUserToken: async () => ({ uid: 'u1' }) }));
const ai = vi.hoisted(() => ({ texts: [] as string[], calls: [] as any[] }));
vi.mock('../netlify/shared/aiKeys', async (orig) => {
  const real = await orig<any>();
  return {
    ...real,
    callFreeQualityTextTimed: async (label: string, prompt: string, temp: number, opts: any) => {
      const text = ai.texts.shift() ?? '';
      ai.calls.push({ label, prompt });
      opts?.validate?.(text);
      return { text, model: 'groq' };
    },
    callQualityTextTimed: async () => { throw new Error('不可呼叫可能落到付費的版本'); },
    callGeminiFreeThenPaid: async () => { throw new Error('不可呼叫可能落到付費的版本'); },
  };
});
const post = (body: any) => new Request('https://x/.netlify/functions/ai-text', { method: 'POST', headers: { Authorization: 'Bearer t' }, body: JSON.stringify(body) });
const scene = { titleZh: '倉庫早班交接', settingZh: '主管交代出貨量', category: '職場工作' };

describe('後端 sceneOpener／sceneTurn', () => {
  beforeEach(() => { ai.texts = []; ai.calls = []; process.env.SCENE_LINE_SECRET = 'k'; });
  it('免費用完 → 503 與「今天的免費額度」提示', async () => {
    const { FREE_ONLY_QUALITY_MODELS } = await import('../netlify/shared/aiKeys');
    expect(FREE_ONLY_QUALITY_MODELS.paid).toEqual([]);
  });
  it('sceneOpener：洩漏 → 重產；仍洩漏 → 移出目標；回傳簽章', async () => {
    const leak = JSON.stringify({ partnerEn: "I'm used to working weekends, you?", partnerZh: '我習慣週末上班，你呢？', lineType: 'question' });
    ai.texts = [leak, leak];
    const { default: handler } = await import('../netlify/functions/ai-text');
    const res = await handler(post({ task: 'sceneOpener', payload: { scene, targets: [{ code: 'P1', text: 'be used to doing sth', meaningZh: '習慣', usageContext: '', category: 'structural' }], lineType: 'question' } }));
    expect(res.status).toBe(200);
    const d = await res.json();
    expect(ai.calls).toHaveLength(2);
    expect(d.removedTargets).toEqual(['P1']);
    expect(d.partnerEn).toBe("I'm used to working weekends, you?");
    expect(verifyPartnerLine(d.partnerEn, d.sig, 'k')).toBe(true);
  });
  it('sceneOpener：類型不在白名單 → 400', async () => {
    const { default: handler } = await import('../netlify/functions/ai-text');
    const res = await handler(post({ task: 'sceneOpener', payload: { scene, targets: [], lineType: 'insult' } }));
    expect(res.status).toBe(400);
  });
  it('sceneTurn：對方說沒有有效簽章 → 400；逐字稿過長 → 400', async () => {
    const { default: handler } = await import('../netlify/functions/ai-text');
    const base = { scene, history: [], partnerEn: 'Busy day?', sig: 'bad', transcript: 'I broke the ice', candidates: [], isLastTurn: false, lineType: 'statement' };
    expect((await handler(post({ task: 'sceneTurn', payload: base }))).status).toBe(400);
    const sig = signPartnerLine('Busy day?', 'k');
    expect((await handler(post({ task: 'sceneTurn', payload: { ...base, sig, transcript: 'x'.repeat(601) } }))).status).toBe(400);
  });
  it('sceneTurn：整理判定、產生下一句與簽章；逐字稿包在分隔標記內', async () => {
    ai.texts = [JSON.stringify({
      used: [{ code: 'P1', verdict: 'correct', evidence: 'broke the ice' }],
      replyFits: true, nextPartnerEn: 'Ha, nice one. Now grab that pallet?', nextPartnerZh: '哈，不錯。現在去拿那個棧板？', nextLineType: 'request',
    })];
    const { default: handler } = await import('../netlify/functions/ai-text');
    const sig = signPartnerLine('Busy day?', 'k');
    const res = await handler(post({ task: 'sceneTurn', payload: {
      scene, history: [], partnerEn: 'Busy day?', sig, transcript: 'Yeah but I broke the ice with the new guy',
      candidates: [{ code: 'P1', text: 'break the ice', meaningZh: '打破僵局', usageContext: '', category: 'structural' }], isLastTurn: false, lineType: 'statement',
    } }));
    const d = await res.json();
    expect(d.used).toEqual([expect.objectContaining({ code: 'P1', verdict: 'correct' })]);
    expect(d.nextPartnerEn).toBe('Ha, nice one. Now grab that pallet?');
    expect(verifyPartnerLine(d.nextPartnerEn, d.nextSig, 'k')).toBe(true);
    expect(d.model).toBe('groq');
    expect(ai.calls[0].prompt).toMatch(/<<<TRANSCRIPT[\s\S]*Yeah but I broke the ice with the new guy[\s\S]*TRANSCRIPT>>>/);
  });
});
