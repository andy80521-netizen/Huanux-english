import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// 第 ② 批審查第 1 輪補充
vi.mock('../netlify/shared/auth', () => ({
  verifyRealUser: async () => ({ uid: 'u1' }),
  verifyRealUserToken: async () => ({ uid: 'u1' }),
}));
const ai = vi.hoisted(() => ({ texts: [] as string[], calls: 0 }));
vi.mock('../netlify/shared/aiKeys', async (orig) => {
  const real = await orig<any>();
  return { ...real, callGeminiFreeThenPaid: async () => ({ text: ai.texts[ai.calls++] ?? '' }) };
});

const ok = { titleZh: '咖啡店點餐', category: '餐飲消費', settingZh: '在咖啡店點拿鐵', settingEn: 'A barista hands a cup of latte to a smiling customer across a wooden counter in a cozy cafe with warm light.', materialId: 'm1' };
const post = (body: any) => new Request('https://x/.netlify/functions/ai-text', { method: 'POST', headers: { Authorization: 'Bearer t' }, body: JSON.stringify(body) });

describe('ai-text materialScenes（Codex P1：白名單）', () => {
  beforeEach(() => { ai.texts = []; ai.calls = 0; });
  it('合法請求到得了分支並回傳整理後的情境', async () => {
    ai.texts = [JSON.stringify({ scenes: [ok] })];
    const { default: handler } = await import('../netlify/functions/ai-text');
    const res = await handler(post({ task: 'materialScenes', payload: { materials: [{ id: 'm1', title: 't', excerpt: 'e' }], existingTitles: [] } }));
    expect(res.status).toBe(200);
    expect((await res.json()).scenes).toEqual([ok]);
  });
  it('第一次全部被丟掉（有文字類字）→ 重產一次', async () => {
    ai.texts = [JSON.stringify({ scenes: [{ ...ok, settingEn: 'A woman reads a menu board on the wall of a cafe while holding a cup of coffee.' }] }), JSON.stringify({ scenes: [ok] })];
    const { default: handler } = await import('../netlify/functions/ai-text');
    const res = await handler(post({ task: 'materialScenes', payload: { materials: [{ id: 'm1', title: 't', excerpt: 'e' }], existingTitles: [] } }));
    expect((await res.json()).scenes).toHaveLength(1);
    expect(ai.calls).toBe(2);
  });
  it('格式不對 → 400', async () => {
    const { default: handler } = await import('../netlify/functions/ai-text');
    const res = await handler(post({ task: 'materialScenes', payload: { materials: [], existingTitles: [] } }));
    expect(res.status).toBe(400);
  });
});

describe('失敗分類補充', () => {
  it('401／403／404 → config（不計次、6 小時後再試）；Capacity temporarily exceeded → transient', async () => {
    const { classifyCloudflareFailure } = await import('../netlify/shared/cloudflareImage');
    expect(classifyCloudflareFailure(401, 'Authentication error')).toBe('config');
    expect(classifyCloudflareFailure(403, 'forbidden')).toBe('config');
    expect(classifyCloudflareFailure(404, 'No such model')).toBe('config');
    expect(classifyCloudflareFailure(400, 'Capacity temporarily exceeded')).toBe('transient');
    const { applySceneImageFailure, SCENE_IMAGE_CONFIG_RETRY_MS } = await import('../netlify/shared/sceneImage');
    const r = applySceneImageFailure({ imageAttempts: 2 }, 'config', 1000);
    expect(r).toEqual({ imageStatus: 'none', imageAttempts: 2, imageRetryAfter: 1000 + SCENE_IMAGE_CONFIG_RETRY_MS });
    expect(applySceneImageFailure({ imageAttempts: 2 }, 'store', 1000).imageStatus).toBe('failed');
  });
});

describe('背景補產排程（Codex P2）', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => { vi.useRealTimers(); vi.resetModules(); vi.doUnmock('../src/firebase'); });
  it('首次延遲後執行，之後每 15 分鐘再補；停止後不再執行；帳號換掉就不執行', async () => {
    const authState = { currentUser: { uid: 'u1', isAnonymous: false, getIdToken: async () => 't' } as any };
    vi.doMock('../src/firebase', () => ({ auth: authState, db: {}, appId: 'app' }));
    const getDocs = vi.fn(async () => ({ docs: [] }));
    vi.doMock('firebase/firestore', () => ({
      collection: () => ({}), doc: () => ({}), query: () => ({}), orderBy: () => ({}), limit: () => ({}),
      getDocs, runTransaction: async () => false,
      writeBatch: () => ({ set: () => {}, commit: async () => {} }),
    }));
    const lib = await import('../src/services/sceneLibrary');
    const stop = lib.startSceneLibraryBackground('u1', 1000);
    expect(getDocs).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    const afterFirst = getDocs.mock.calls.length;
    expect(afterFirst).toBeGreaterThan(0);
    await vi.advanceTimersByTimeAsync(lib.SCENE_BACKGROUND_INTERVAL_MS);
    const afterSecond = getDocs.mock.calls.length;
    expect(afterSecond).toBeGreaterThan(afterFirst);
    authState.currentUser = { uid: 'other', isAnonymous: false };
    await vi.advanceTimersByTimeAsync(lib.SCENE_BACKGROUND_INTERVAL_MS);
    expect(getDocs.mock.calls.length).toBe(afterSecond);
    authState.currentUser = { uid: 'u1', isAnonymous: false, getIdToken: async () => 't' };
    stop();
    await vi.advanceTimersByTimeAsync(lib.SCENE_BACKGROUND_INTERVAL_MS * 2);
    expect(getDocs.mock.calls.length).toBe(afterSecond);
  });
});
