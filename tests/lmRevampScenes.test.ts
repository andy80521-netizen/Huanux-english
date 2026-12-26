import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { SCENE_CATALOG, SCENE_CATEGORIES } from '../src/utils/sceneCatalog';
import {
  hasBannedSceneWords, applySceneImageFailure, nextQuotaResetAt, MAX_SCENE_IMAGE_ATTEMPTS,
  normalizeMaterialScenes, buildScenePrompt,
} from '../netlify/shared/sceneImage';
import { needsSceneImage, pickScenesForImage, SCENE_IMAGE_LEASE_MS, SCENE_IMAGE_PER_RUN } from '../src/utils/sceneImage';

// 規劃：docs/plans/lm-revamp.md 第 ② 批（驗收 7、8）
const NOW = Date.UTC(2026, 11, 27, 2, 0, 0);

describe('驗收 7：固定情境清單', () => {
  it('至少 30 個、id 不重複', () => {
    expect(SCENE_CATALOG.length).toBeGreaterThanOrEqual(30);
    expect(new Set(SCENE_CATALOG.map(s => s.id)).size).toBe(SCENE_CATALOG.length);
    SCENE_CATALOG.forEach(s => expect(s.id).toMatch(/^[a-z0-9_-]{1,60}$/));
  });
  it('13 大類、每個情境的類別都在其中、至少涵蓋 10 類', () => {
    expect(SCENE_CATEGORIES).toHaveLength(13);
    SCENE_CATALOG.forEach(s => expect(SCENE_CATEGORIES).toContain(s.category));
    expect(new Set(SCENE_CATALOG.map(s => s.category)).size).toBeGreaterThanOrEqual(10);
  });
  it('每個情境都有中文標題、中文描述與英文 settingEn，settingEn 不含文字／招牌／螢幕類字', () => {
    SCENE_CATALOG.forEach(s => {
      expect(s.titleZh.trim().length).toBeGreaterThan(0);
      expect(s.settingZh.trim().length).toBeGreaterThan(0);
      const words = s.settingEn.trim().split(/\s+/).length;
      expect(words).toBeGreaterThanOrEqual(12);
      expect(words).toBeLessThanOrEqual(60);
      expect(hasBannedSceneWords(s.settingEn)).toBe(false);
    });
  });
  it('禁用字檢查抓得到常見文字類', () => {
    for (const t of ['a shop sign', 'price labels', 'a laptop screen', 'a menu board', 'posters', 'the logo', 'written text', 'a whiteboard with words', 'a monitor']) {
      expect(hasBannedSceneWords(t)).toBe(true);
    }
    expect(hasBannedSceneWords('a warm kitchen with a kettle')).toBe(false);
    expect(hasBannedSceneWords('she signed for the parcel')).toBe(false); // signed 不是 sign
  });
  it('產圖提示：寫實照片、人物中景、淺景深、不要文字', () => {
    const p = buildScenePrompt('A cashier hands a receipt to a customer at a supermarket checkout.');
    expect(p).toMatch(/photograph/i);
    expect(p).toMatch(/medium shot/i);
    expect(p).toMatch(/shallow depth of field/i);
    expect(p).toMatch(/no text/i);
  });
});

describe('驗收 8：產圖失敗分類', () => {
  it('額度用完／限流 → 不計入失敗次數，隔天（UTC 午夜額度重置後）才再試', () => {
    const r = applySceneImageFailure({ imageAttempts: 1 }, 'quota', NOW);
    expect(r.imageStatus).toBe('none');
    expect(r.imageAttempts).toBe(1);
    expect(r.imageRetryAfter).toBe(nextQuotaResetAt(NOW));
    expect(r.imageRetryAfter).toBeGreaterThan(NOW);
    expect(r.imageRetryAfter - NOW).toBeLessThanOrEqual(24 * 3600 * 1000 + 10 * 60 * 1000);
    expect(new Date(r.imageRetryAfter).getUTCHours()).toBe(0);
  });
  it('網路／服務錯誤 → 不計入，稍後重試', () => {
    const r = applySceneImageFailure({ imageAttempts: 2 }, 'transient', NOW);
    expect(r.imageStatus).toBe('none');
    expect(r.imageAttempts).toBe(2);
    expect(r.imageRetryAfter).toBeGreaterThan(NOW);
  });
  it(`內容錯誤才計入，滿 ${MAX_SCENE_IMAGE_ATTEMPTS} 次標 failed`, () => {
    const a = applySceneImageFailure({ imageAttempts: 0 }, 'content', NOW);
    expect(a.imageAttempts).toBe(1);
    expect(a.imageStatus).toBe('none');
    const b = applySceneImageFailure({ imageAttempts: MAX_SCENE_IMAGE_ATTEMPTS - 1 }, 'content', NOW);
    expect(b.imageAttempts).toBe(MAX_SCENE_IMAGE_ATTEMPTS);
    expect(b.imageStatus).toBe('failed');
  });
  it('Cloudflare 錯誤分類：429／額度 → quota；5xx、連線失敗 → transient；400 內容 → content', async () => {
    const { generateCloudflareImage } = await import('../netlify/shared/cloudflareImage');
    process.env.CLOUDFLARE_ACCOUNT_ID = 'a'; process.env.CLOUDFLARE_AI_TOKEN = 't';
    const cases: [() => Promise<Response>, string][] = [
      [async () => new Response(JSON.stringify({ success: false, errors: [{ message: 'Too many requests' }] }), { status: 429 }), 'quota'],
      [async () => new Response(JSON.stringify({ success: false, errors: [{ message: 'you have used up your daily free allocation of 10,000 neurons' }] }), { status: 400 }), 'quota'],
      [async () => new Response('bad gateway', { status: 502 }), 'transient'],
      [async () => { throw new TypeError('fetch failed'); }, 'transient'],
      [async () => new Response(JSON.stringify({ success: false, errors: [{ message: 'Input prompt contains NSFW content' }] }), { status: 400 }), 'content'],
    ];
    for (const [impl, kind] of cases) {
      vi.stubGlobal('fetch', vi.fn(impl));
      await expect(generateCloudflareImage('x')).rejects.toMatchObject({ kind });
    }
    vi.unstubAllGlobals();
  });
});

describe('驗收 8：產生中不重複請求（前端判斷）', () => {
  const base = { id: 's', imageStatus: 'none' as const, imageAttempts: 0 };
  it('沒圖、沒在產 → 需要', () => {
    expect(needsSceneImage(base, NOW)).toBe(true);
  });
  it('產生中且未逾時 → 不重複；逾時才可再請求', () => {
    expect(needsSceneImage({ ...base, imageStatus: 'generating', imageRequestedAt: NOW - 60_000 }, NOW)).toBe(false);
    expect(needsSceneImage({ ...base, imageStatus: 'generating', imageRequestedAt: NOW - SCENE_IMAGE_LEASE_MS - 1 }, NOW)).toBe(true);
  });
  it('已有圖、已 failed、還沒到重試時間 → 不需要', () => {
    expect(needsSceneImage({ ...base, imageStatus: 'done', imageUrl: 'u' }, NOW)).toBe(false);
    expect(needsSceneImage({ ...base, imageStatus: 'failed' }, NOW)).toBe(false);
    expect(needsSceneImage({ ...base, imageRetryAfter: NOW + 1000 }, NOW)).toBe(false);
    expect(needsSceneImage({ ...base, imageRetryAfter: NOW - 1000 }, NOW)).toBe(true);
  });
  it(`每次最多挑 ${SCENE_IMAGE_PER_RUN} 張（情境補產數量小，練習看圖題優先）`, () => {
    expect(SCENE_IMAGE_PER_RUN).toBeLessThanOrEqual(5);
    const many = Array.from({ length: 12 }, (_, i) => ({ ...base, id: `s${i}`, createdAt: i }));
    expect(pickScenesForImage(many, NOW)).toHaveLength(SCENE_IMAGE_PER_RUN);
  });
});

describe('教材情境：整理 AI 產生的情境', () => {
  const ok = { titleZh: '咖啡店點餐', category: '餐飲消費', settingZh: '在咖啡店櫃台點一杯拿鐵', settingEn: 'A barista behind a wooden counter hands a cup of latte to a smiling customer in a cozy coffee shop, warm morning light.' };
  it('最多 2 個；類別不在 13 類、settingEn 有文字類字、欄位缺漏 → 丟掉', () => {
    const r = normalizeMaterialScenes({ scenes: [
      ok,
      { ...ok, titleZh: '超市', category: '亂寫類別' },
      { ...ok, titleZh: '看板', settingEn: 'A woman reads a menu board at a cafe counter with posters on the wall behind her.' },
      { ...ok, titleZh: '' },
      { ...ok, titleZh: '機場', category: '旅遊住宿' },
      { ...ok, titleZh: '第三個', category: '居家生活' },
    ] }, ['既有情境']);
    expect(r.map(x => x.titleZh)).toEqual(['咖啡店點餐', '機場']);
  });
  it('跟既有情境同名 → 丟掉', () => {
    expect(normalizeMaterialScenes({ scenes: [ok] }, ['咖啡店點餐'])).toEqual([]);
  });
});

// ── 服務層：以假的 Firestore 交易實際執行 ──
const store = new Map<string, any>();
const fetchCalls: any[] = [];
vi.mock('../src/firebase', () => ({ auth: { currentUser: { uid: 'u1', getIdToken: async () => 'tok' } }, db: {}, appId: 'app' }));
vi.mock('firebase/firestore', () => ({
  doc: (_db: unknown, path: string, id?: string) => ({ path: id ? `${path}/${id}` : path }),
  collection: (_db: unknown, path: string) => ({ path }),
  getDocs: async (col: { path: string }) => {
    const docs = [...store.entries()].filter(([k]) => k.startsWith(col.path + '/') && !k.slice(col.path.length + 1).includes('/'))
      .map(([k, v]) => ({ id: k.split('/').pop(), data: () => structuredClone(v), ref: { path: k } }));
    return { docs };
  },
  writeBatch: () => {
    const ops: [string, any][] = [];
    return { set: (ref: { path: string }, data: any) => ops.push([ref.path, data]), commit: async () => ops.forEach(([p, d]) => store.set(p, d)) };
  },
  runTransaction: async (_db: unknown, fn: (tx: any) => Promise<unknown>) => fn({
    get: async (ref: { path: string }) => ({ exists: () => store.has(ref.path), data: () => structuredClone(store.get(ref.path)) }),
    update: (ref: { path: string }, data: any) => store.set(ref.path, { ...store.get(ref.path), ...data }),
    set: () => { throw new Error('不應覆蓋'); },
  }),
}));
const SCENES = 'artifacts/app/users/u1/scenes';

describe('情境庫服務（前端）', () => {
  beforeEach(() => {
    store.clear(); fetchCalls.length = 0;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: any) => { fetchCalls.push({ url, body: JSON.parse(init.body) }); return new Response(null, { status: 202 }); }));
  });
  afterEach(() => vi.unstubAllGlobals());

  it('ensureSceneCatalog：只補缺少的固定情境，不覆蓋既有（含已有的圖）', async () => {
    const { ensureSceneCatalog } = await import('../src/services/sceneLibrary');
    const first = SCENE_CATALOG[0];
    store.set(`${SCENES}/${first.id}`, { titleZh: first.titleZh, imageUrl: 'keep', imageStatus: 'done' });
    const added = await ensureSceneCatalog();
    expect(added).toBe(SCENE_CATALOG.length - 1);
    expect(store.get(`${SCENES}/${first.id}`).imageUrl).toBe('keep');
    const second = store.get(`${SCENES}/${SCENE_CATALOG[1].id}`);
    expect(second).toMatchObject({ source: 'catalog', imageStatus: 'none', imageAttempts: 0, settingEn: SCENE_CATALOG[1].settingEn });
    expect(await ensureSceneCatalog()).toBe(0);
  });

  it('requestSceneImages：交易內標記 generating＋租約後才送出；兩次呼叫不重複請求同一張', async () => {
    const { ensureSceneCatalog, requestSceneImages } = await import('../src/services/sceneLibrary');
    await ensureSceneCatalog();
    const n1 = await requestSceneImages(NOW);
    expect(n1).toBe(SCENE_IMAGE_PER_RUN);
    expect(fetchCalls).toHaveLength(SCENE_IMAGE_PER_RUN);
    expect(fetchCalls[0].url).toBe('/.netlify/functions/generate-scene-image');
    const sent = fetchCalls[0].body;
    const docAfter = store.get(`${SCENES}/${sent.sceneId}`);
    expect(docAfter.imageStatus).toBe('generating');
    expect(docAfter.imageRequestedAt).toBe(NOW);
    expect(typeof sent.lease).toBe('string');
    expect(docAfter.imageLease).toBe(sent.lease);
    expect(sent).not.toHaveProperty('settingEn'); // 產圖描述由後端從資料庫讀，不信任前端
    await requestSceneImages(NOW + 1000);
    const ids = fetchCalls.map(c => c.body.sceneId);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
