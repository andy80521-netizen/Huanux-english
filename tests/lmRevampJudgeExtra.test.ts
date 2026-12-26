import { describe, it, expect, vi } from 'vitest';
import { signPartnerLine } from '../netlify/shared/sceneDialogue';

// 第 ③a 批補充：免費額度用完時回 503 與提示（擁有者決定：不落到付費）
vi.mock('../netlify/shared/auth', () => ({ verifyRealUser: async () => ({ uid: 'u1' }), verifyRealUserToken: async () => ({ uid: 'u1' }) }));
vi.mock('../netlify/shared/aiKeys', async (orig) => {
  const real = await orig<any>();
  return { ...real, callFreeQualityTextTimed: async () => { const e: any = new Error('AI 服務暫時忙碌'); e.status = 503; throw e; } };
});

describe('sceneTurn／sceneOpener 免費額度用完', () => {
  it('回 503，訊息提到今天的免費額度', async () => {
    process.env.SCENE_LINE_SECRET = 'k';
    const { default: handler } = await import('../netlify/functions/ai-text');
    const scene = { titleZh: '倉庫', settingZh: '交接', category: '職場工作' };
    const post = (body: any) => new Request('https://x', { method: 'POST', headers: { Authorization: 'Bearer t' }, body: JSON.stringify(body) });
    const r1 = await handler(post({ task: 'sceneOpener', payload: { scene, targets: [], lineType: 'statement' } }));
    expect(r1.status).toBe(503);
    expect((await r1.json()).error).toMatch(/免費/);
    const r2 = await handler(post({ task: 'sceneTurn', payload: { scene, history: [], partnerEn: 'Hi', sig: signPartnerLine('Hi', 'k'), transcript: 'hello', candidates: [], isLastTurn: true } }));
    expect(r2.status).toBe(503);
  });
});
