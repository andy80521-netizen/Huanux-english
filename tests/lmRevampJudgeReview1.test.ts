import { describe, it, expect } from 'vitest';
import { matchPattern } from '../netlify/shared/patternMatch';
import { normalizeSceneTurn, findLeakingTargets } from '../netlify/shared/sceneDialogue';

// 第 ③a 批審查第 1 輪補充（子代理實測的誤判）
describe('佔位詞只用規劃清單：time／place／person／number 是固定字', () => {
  it.each([
    ['on time', 'I put it on the shelf'],
    ['take place', 'I will take it'],
    ["it's time to V", "It's nice to see you"],
    ['in person', 'I am in the office'],
    ['from time to time', 'from here to there'],
    ['a number of sth', 'a lot of boxes'],
    ['Time flies', 'flies everywhere'],
  ])('%s ← %s 不是 full', (p, u) => {
    expect(matchPattern(p, u)).not.toBe('full');
  });
  it('諺語 Time is money 不因只有 money 就算 proverb', () => {
    expect(matchPattern('Time is money', 'I have no money', 'proverb')).toBe('none');
  });
  it('正確用法仍是 full', () => {
    expect(matchPattern('on time', 'the truck arrived on time')).toBe('full');
    expect(matchPattern("it's time to V", "it's time to go home")).toBe('full');
  });
});

describe('詞形還原不可讓不相干的字相符', () => {
  it.each([
    ['used to V', 'Let us go to the shop'],
    ['be used to V-ing', 'Is he taking us to the store?'],
    ['even if', 'see you this evening if you want'],
    ['shed light on sth', 'she turned the light on'],
    ['not at all', 'I noted that at all'],
    ['get on with sb', 'get the blue ones with you'],
    ['have to V', "It's nice to see you"],
    ['have to V', "Tom's going to work"],
    ['have to V', "There's a lot to do"],
  ])('%s ← %s 不是 full', (p, u) => {
    expect(matchPattern(p, u)).not.toBe('full');
  });
  it("'s 後面接過去分詞仍可當 has", () => {
    expect(matchPattern('have got sth', "she's got a new job")).toBe('full');
  });
});

describe('相鄰固定字之間只能插入少數副詞', () => {
  it.each([
    ['had better V', 'I had a better idea'],
    ['how come', 'how did you come'],
    ['what if', 'what did you do if'],
    ["I'm afraid that", "I'm not afraid of that"],
    ['as soon as', 'as you know, soon as'],
    ['in case', 'in this case'],
  ])('%s ← %s 不是 full', (p, u) => {
    expect(matchPattern(p, u)).not.toBe('full');
  });
  it('副詞插入與佔位之間的任意字仍算', () => {
    expect(matchPattern('be used to doing sth', "I'm not really used to working nights")).toBe('full');
    expect(matchPattern('take sth with a grain of salt', 'take everything he says with a grain of salt')).toBe('full');
    expect(matchPattern('had better V', "you'd better go")).toBe('full');
  });
  it('do sb a favor 的 do 是固定字（後面接 sb 不是動詞位置）', () => {
    expect(matchPattern('could you do sb a favor', 'could you give me a favor')).not.toBe('full');
  });
});

describe('判定整理補充', () => {
  const candidates = [{ code: 'P1', id: 'bird', text: 'The early bird catches the worm.', category: 'proverb' }, { code: 'P2', id: 'help', text: "can't help V-ing", category: 'structural' }];
  it('易混淆字降級：evidence 是片段、corrected 是整句也要判得出', () => {
    const r = normalizeSceneTurn({ used: [{ code: 'P1', verdict: 'wrong', wrongType: 'structure', evidence: 'the early bird catches a worm', corrected: 'I think the early bird catches the worm.' }] },
      { candidates: candidates as any, transcript: 'I think the early bird catches a worm' });
    expect(r.used).toEqual([expect.objectContaining({ verdict: 'better' })]);
  });
  it('AI 回的 code 大小寫不同仍對得上', () => {
    const r = normalizeSceneTurn({ used: [{ code: 'p2', verdict: 'correct', evidence: "can't help laughing" }] }, { candidates: candidates as any, transcript: "I can't help laughing" });
    expect(r.used).toHaveLength(1);
  });
  it('對方說不會因為一般句子就被當成洩漏', () => {
    expect(findLeakingTargets('Can you put these boxes on the pallet?', [{ code: 'P1', text: 'on time' }])).toEqual([]);
    expect(findLeakingTargets("It's hard to say, mate.", [{ code: 'P1', text: 'have to V' }])).toEqual([]);
    expect(findLeakingTargets('Could you give us a hand to lift this?', [{ code: 'P1', text: 'used to V' }])).toEqual([]);
  });
});

// ── 後端：重產失敗、契約驗證、空逐字稿 ──
import { vi, beforeEach } from 'vitest';
import { signPartnerLine } from '../netlify/shared/sceneDialogue';
vi.mock('../netlify/shared/auth', () => ({ verifyRealUser: async () => ({ uid: 'u1' }), verifyRealUserToken: async () => ({ uid: 'u1' }) }));
const ai = vi.hoisted(() => ({ queue: [] as (string | Error)[], calls: 0 }));
vi.mock('../netlify/shared/aiKeys', async (orig) => {
  const real = await orig<any>();
  return {
    ...real,
    callFreeQualityTextTimed: async (_l: string, _p: string, _t: number, opts: any) => {
      ai.calls++;
      const next = ai.queue.shift();
      if (next instanceof Error) throw next;
      opts?.validate?.(next ?? '');
      return { text: next, model: 'groq' };
    },
  };
});
const post = (body: any) => new Request('https://x', { method: 'POST', headers: { Authorization: 'Bearer t' }, body: JSON.stringify(body) });
const scene = { titleZh: '倉庫', settingZh: '交接', category: '職場工作' };

describe('後端補充', () => {
  beforeEach(() => { ai.queue = []; ai.calls = 0; process.env.SCENE_LINE_SECRET = 'k'; });
  it('sceneOpener：第一次洩漏、重產失敗 → 回第一次的句子並移出洩漏的目標', async () => {
    const busy: any = new Error('busy'); busy.status = 503;
    ai.queue = [JSON.stringify({ partnerEn: 'I broke the ice with the new guy.', partnerZh: '我跟新人破冰了', lineType: 'news' }), busy];
    const { default: handler } = await import('../netlify/functions/ai-text');
    const d = await (await handler(post({ task: 'sceneOpener', payload: { scene, targets: [{ code: 'P1', text: 'break the ice' }], lineType: 'news' } }))).json();
    expect(d.removedTargets).toEqual(['P1']);
  });
  it('sceneOpener：沒被指定問句時，回報的類型不會變成 question', async () => {
    ai.queue = [JSON.stringify({ partnerEn: 'Busy day, huh?', partnerZh: '今天很忙吧？', lineType: 'question' })];
    const { default: handler } = await import('../netlify/functions/ai-text');
    const d = await (await handler(post({ task: 'sceneOpener', payload: { scene, targets: [], lineType: 'statement' } }))).json();
    expect(d.lineType).toBe('statement');
  });
  it('sceneTurn：{} 或缺下一句 → 不當成正常結果（validate 擋下，回錯誤與「請再試一次」）', async () => {
    ai.queue = ['{}'];
    const { default: handler } = await import('../netlify/functions/ai-text');
    const base = { scene, history: [], partnerEn: 'Hi', sig: signPartnerLine('Hi', 'k'), transcript: 'hello there', candidates: [], isLastTurn: false };
    const r = await handler(post({ task: 'sceneTurn', payload: base }));
    expect(r.status).toBe(500);
    expect((await r.json()).error).toMatch(/再試一次/);
    ai.queue = [JSON.stringify({ used: [], replyFits: true })];
    expect((await handler(post({ task: 'sceneTurn', payload: base }))).status).toBe(500);
  });
  it('sceneTurn：逐字稿空白 → noContent，不呼叫 AI', async () => {
    const { default: handler } = await import('../netlify/functions/ai-text');
    const d = await (await handler(post({ task: 'sceneTurn', payload: { scene, history: [], partnerEn: 'Hi', sig: signPartnerLine('Hi', 'k'), transcript: '   ', candidates: [], isLastTurn: false } }))).json();
    expect(d.noContent).toBe(true);
    expect(ai.calls).toBe(0);
  });
});

describe('審查第 2 輪補充（Codex、Gemini）', () => {
  it('不規則表確認的原形保留：went → go；sheds → shed', () => {
    expect(matchPattern('go ahead', 'I went ahead')).toBe('full');
    expect(matchPattern('shed light on sth', 'This sheds light on the problem')).toBe('full');
  });
  it("句型端的 's 保留 is／has 兩義；逐字稿端跳過副詞看完成式", () => {
    expect(matchPattern("it's been ages", 'it has been ages')).toBe('full');
    expect(matchPattern('have got sth', "she's already got a new job")).toBe('full');
    expect(matchPattern('It has been ages since [...]', "it's really been ages since we talked")).toBe('full');
    expect(matchPattern('have arrived', "he's just arrived")).toBe('full');
  });
});
