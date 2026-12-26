import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// 規劃：docs/plans/lm-revamp.md 第 ② 批 — generate-scene-image 背景函式
const cf = vi.fn();
vi.mock('../netlify/shared/auth', () => ({ verifyRealUserToken: async (t: string) => (t === 'good' ? { uid: 'u1' } : { error: 'x', status: 401 }) }));
vi.mock('../netlify/shared/cloudflareImage', async (orig) => {
  const real: any = await orig();
  return { ...real, generateCloudflareImage: (...a: any[]) => cf(...a) };
});

type Call = { url: string; method: string; body?: any };
let calls: Call[] = [];
let sceneDoc: any;

const fsValue = (v: any): any => typeof v === 'number' ? { integerValue: String(v) } : { stringValue: String(v) };
function fakeFetch() {
  return vi.fn(async (url: string, init: any = {}) => {
    const method = init.method || 'GET';
    calls.push({ url, method, body: init.body && typeof init.body === 'string' ? JSON.parse(init.body) : undefined });
    if (url.includes('firestore.googleapis.com') && method === 'GET') {
      if (!sceneDoc) return new Response('{}', { status: 404 });
      const fields: any = {};
      for (const [k, v] of Object.entries(sceneDoc)) fields[k] = fsValue(v);
      return new Response(JSON.stringify({ fields, updateTime: '2026-12-27T00:00:00Z' }), { status: 200 });
    }
    if (url.includes('firestore.googleapis.com') && method === 'PATCH') return new Response('{}', { status: 200 });
    if (url.includes('firebasestorage') && method === 'POST') return new Response(JSON.stringify({ downloadTokens: 'dt' }), { status: 200 });
    return new Response('{}', { status: 200 });
  });
}
const req = (body: any) => new Request('https://x/.netlify/functions/generate-scene-image', { method: 'POST', body: JSON.stringify(body) });
const patches = () => calls.filter(c => c.method === 'PATCH');

beforeEach(() => {
  calls = []; cf.mockReset();
  sceneDoc = { settingEn: 'A cashier hands a receipt to a customer at a supermarket checkout counter.', imageStatus: 'generating', imageLease: 'L1', imageAttempts: 0 };
  vi.stubGlobal('fetch', fakeFetch());
});
afterEach(() => vi.unstubAllGlobals());

describe('generate-scene-image', () => {
  it('登入失敗或參數不對 → 不產圖', async () => {
    const { default: handler } = await import('../netlify/functions/generate-scene-image');
    await handler(req({ idToken: 'bad', sceneId: 'a', lease: 'L1' }));
    await handler(req({ idToken: 'good', sceneId: '../x', lease: 'L1' }));
    expect(cf).not.toHaveBeenCalled();
  });
  it('租約不符（另一台裝置已接手）或不是 generating → 不產圖', async () => {
    const { default: handler } = await import('../netlify/functions/generate-scene-image');
    await handler(req({ idToken: 'good', sceneId: 'a', lease: 'OTHER' }));
    sceneDoc.imageStatus = 'done';
    await handler(req({ idToken: 'good', sceneId: 'a', lease: 'L1' }));
    expect(cf).not.toHaveBeenCalled();
  });
  it('成功：用資料庫裡的 settingEn 產圖、上傳到該使用者路徑、寫回 done（帶 updateTime 前提）', async () => {
    cf.mockResolvedValue({ data: Buffer.from('img'), mimeType: 'image/jpeg' });
    const { default: handler } = await import('../netlify/functions/generate-scene-image');
    await handler(req({ idToken: 'good', sceneId: 'a', lease: 'L1' }));
    expect(cf).toHaveBeenCalledTimes(1);
    expect(String(cf.mock.calls[0][0])).toContain('supermarket checkout');
    const up = calls.find(c => c.url.includes('firebasestorage') && c.method === 'POST')!;
    expect(decodeURIComponent(up.url)).toContain('artifacts/huan-power-english/users/u1/sceneImages/a_');
    const p = patches();
    expect(p).toHaveLength(1);
    expect(p[0].url).toContain('/users/u1/scenes/a');
    expect(p[0].url).toContain('currentDocument.updateTime=');
    expect(p[0].body.fields.imageStatus.stringValue).toBe('done');
    expect(p[0].body.fields.imageUrl.stringValue).toContain('token=dt');
  });
  it('額度用完 → 寫回 none＋隔天重試，不加失敗次數', async () => {
    const { CloudflareImageError } = await import('../netlify/shared/cloudflareImage');
    cf.mockRejectedValue(new CloudflareImageError('quota', 'daily limit'));
    const { default: handler } = await import('../netlify/functions/generate-scene-image');
    await handler(req({ idToken: 'good', sceneId: 'a', lease: 'L1' }));
    const p = patches();
    expect(p).toHaveLength(1);
    expect(p[0].body.fields.imageStatus.stringValue).toBe('none');
    expect(p[0].body.fields.imageAttempts.integerValue).toBe('0');
    expect(Number(p[0].body.fields.imageRetryAfter.integerValue)).toBeGreaterThan(Date.now());
  });
  it('內容錯誤 → 失敗次數 +1', async () => {
    const { CloudflareImageError } = await import('../netlify/shared/cloudflareImage');
    cf.mockRejectedValue(new CloudflareImageError('content', 'nsfw'));
    sceneDoc.imageAttempts = 2;
    const { default: handler } = await import('../netlify/functions/generate-scene-image');
    await handler(req({ idToken: 'good', sceneId: 'a', lease: 'L1' }));
    const f = patches()[0].body.fields;
    expect(f.imageAttempts.integerValue).toBe('3');
    expect(f.imageStatus.stringValue).toBe('failed');
  });
});

describe('generate-scene-image 審查補充', () => {
  it('上傳失敗 → 計入失敗次數並設定重試時間（不無限重產）', async () => {
    cf.mockResolvedValue({ data: Buffer.from('img'), mimeType: 'image/jpeg' });
    const base = fakeFetch();
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: any = {}) => {
      if (url.includes('firebasestorage') && (init.method || 'GET') === 'POST') { calls.push({ url, method: 'POST' }); return new Response('denied', { status: 403 }); }
      return base(url, init);
    }));
    const { default: handler } = await import('../netlify/functions/generate-scene-image');
    await handler(req({ idToken: 'good', sceneId: 'a', lease: 'L1' }));
    const f = patches()[0].body.fields;
    expect(f.imageAttempts.integerValue).toBe('1');
    expect(Number(f.imageRetryAfter.integerValue)).toBeGreaterThan(Date.now());
  });
  it('settingEn 空白 → 標 failed，不產圖', async () => {
    sceneDoc.settingEn = '';
    const { default: handler } = await import('../netlify/functions/generate-scene-image');
    await handler(req({ idToken: 'good', sceneId: 'a', lease: 'L1' }));
    expect(cf).not.toHaveBeenCalled();
    expect(patches()[0].body.fields.imageStatus.stringValue).toBe('failed');
  });
});

describe('generate-scene-image 審查第 2 輪（Codex）', () => {
  const withUpload = (status: number | 'throw') => {
    const base = fakeFetch();
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: any = {}) => {
      if (url.includes('firebasestorage') && (init.method || 'GET') === 'POST') {
        calls.push({ url, method: 'POST' });
        if (status === 'throw') throw new TypeError('fetch failed');
        return new Response('x', { status });
      }
      return base(url, init);
    }));
  };
  it('上傳 5xx、429、連線失敗 → 暫時錯誤，不計次（多次後仍可補產）', async () => {
    cf.mockResolvedValue({ data: Buffer.from('img'), mimeType: 'image/jpeg' });
    const { default: handler } = await import('../netlify/functions/generate-scene-image');
    sceneDoc.imageAttempts = 2;
    for (const st of [503, 429, 'throw'] as const) {
      calls = [];
      withUpload(st);
      await handler(req({ idToken: 'good', sceneId: 'a', lease: 'L1' }));
      const f = patches()[0].body.fields;
      expect(f.imageAttempts.integerValue).toBe('2');
      expect(f.imageStatus.stringValue).toBe('none');
    }
  });
});

describe('generate-scene-image 審查第 3 輪（Codex）', () => {
  it('寫回已提交但回應前斷線 → 不刪除已被文件引用的圖片', async () => {
    cf.mockResolvedValue({ data: Buffer.from('img'), mimeType: 'image/jpeg' });
    const base = fakeFetch();
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: any = {}) => {
      const method = init.method || 'GET';
      if (url.includes('firestore.googleapis.com') && method === 'PATCH') {
        const body = JSON.parse(init.body);
        calls.push({ url, method, body });
        if (body.fields.imagePath) {   // 提交成功後斷線
          sceneDoc = { ...sceneDoc, imageStatus: 'done', imageUrl: body.fields.imageUrl.stringValue, imagePath: body.fields.imagePath.stringValue };
          throw new TypeError('network lost');
        }
        return new Response('{}', { status: 412 });
      }
      return base(url, init);
    }));
    const { default: handler } = await import('../netlify/functions/generate-scene-image');
    await handler(req({ idToken: 'good', sceneId: 'a', lease: 'L1' }));
    expect(calls.some(c => c.method === 'DELETE')).toBe(false);
    expect(sceneDoc.imageStatus).toBe('done');
  });
  it('確認時讀不到文件 → 保留圖片', async () => {
    cf.mockResolvedValue({ data: Buffer.from('img'), mimeType: 'image/jpeg' });
    const base = fakeFetch();
    let reads = 0;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: any = {}) => {
      const method = init.method || 'GET';
      if (url.includes('firestore.googleapis.com') && method === 'GET' && ++reads > 1) return new Response('x', { status: 503 });
      if (url.includes('firestore.googleapis.com') && method === 'PATCH') { calls.push({ url, method }); throw new TypeError('lost'); }
      return base(url, init);
    }));
    const { default: handler } = await import('../netlify/functions/generate-scene-image');
    await handler(req({ idToken: 'good', sceneId: 'a', lease: 'L1' }));
    expect(calls.some(c => c.method === 'DELETE')).toBe(false);
  });
});
