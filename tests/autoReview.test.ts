import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// 規劃：docs/plans/review-auto-and-proverb.md A 段（③ 自動練習；擁有者 2026-11-28 核准）
const read = (f: string) => readFileSync(resolve(__dirname, '..', f), 'utf8');
const mod = async () => (await import('../src/utils/autoReview')) as any;

const input = {
  maintenance: [{ patternId: 'M', sentenceIds: ['p_0_0', 'p_0_1', 'p_0_2'] }],
  groups: [
    { patternId: 'A', sentenceIds: ['p_0_0', 'p_0_3'] },
    { patternId: 'B', sentenceIds: ['p_0_0'] },
  ],
};

/** 固定亂數序列（測試用） */
const seq = (values: number[]) => { let i = 0; return () => values[i++ % values.length]; };

describe('建立佇列', () => {
  it('順序：維持複習在前、一般複習在後，卡片內依原順序；鍵是 patternId::sentenceId（跨句型不會撞）', async () => {
    const { buildAutoReviewQueue } = await mod();
    const q = buildAutoReviewQueue(input, 'sequential');
    expect(q.map((it: any) => it.key)).toEqual(['M::p_0_0', 'M::p_0_1', 'M::p_0_2', 'A::p_0_0', 'A::p_0_3', 'B::p_0_0']);
    expect(q[0]).toEqual({ key: 'M::p_0_0', patternId: 'M', sentenceId: 'p_0_0', maintenanceOf: 'M' });
    expect(q[3].maintenanceOf).toBeNull();
  });
  it('同一句出現兩次只留一次', async () => {
    const { buildAutoReviewQueue } = await mod();
    const q = buildAutoReviewQueue({ maintenance: [], groups: [{ patternId: 'A', sentenceIds: ['x', 'x', 'y'] }] }, 'sequential');
    expect(q.map((it: any) => it.key)).toEqual(['A::x', 'A::y']);
  });
  // 擁有者 2026-12-05 改規格（並同意修改這條驗收測試）：隨機時維持卡的 3 句連在一起（卡內也打亂），
  // 只打亂「維持卡」與「一般句」之間的順序；原本是全部打散（2026-11-28）
  it('隨機：Fisher–Yates；維持卡 3 句連在一起、卡內也打亂，其餘打散；不重複不遺漏，可注入亂數', async () => {
    const { buildAutoReviewQueue, shuffled } = await mod();
    // Fisher–Yates：i 從尾到頭，j = floor(random * (i+1))
    expect(shuffled([1, 2, 3, 4], seq([0, 0, 0]))).toEqual([2, 3, 4, 1]);
    expect(shuffled([1, 2, 3, 4], seq([0.99, 0.99, 0.99]))).toEqual([1, 2, 3, 4]);
    const q = buildAutoReviewQueue(input, 'random', seq([0, 0, 0, 0, 0]));
    expect(q.map((it: any) => it.key).sort()).toEqual(['A::p_0_0', 'A::p_0_3', 'B::p_0_0', 'M::p_0_0', 'M::p_0_1', 'M::p_0_2']);
    expect(q.map((it: any) => it.key)).not.toEqual(buildAutoReviewQueue(input, 'sequential').map((it: any) => it.key));
    // 先打亂卡內（[M0,M1,M2] → [M1,M2,M0]），再打亂單位（[M卡, A0, A3, B0] → [A0, A3, B0, M卡]）
    expect(q.map((it: any) => it.key)).toEqual(['A::p_0_0', 'A::p_0_3', 'B::p_0_0', 'M::p_0_1', 'M::p_0_2', 'M::p_0_0']);
  });
  it('shuffled 不改動傳入的陣列', async () => {
    const { shuffled } = await mod();
    const a = [1, 2, 3];
    shuffled(a, seq([0]));
    expect(a).toEqual([1, 2, 3]);
  });
});

describe('維持複習分桶結算', () => {
  const q = [
    { key: 'M::a', patternId: 'M', sentenceId: 'a', maintenanceOf: 'M' },
    { key: 'X::z', patternId: 'X', sentenceId: 'z', maintenanceOf: null },
    { key: 'M::b', patternId: 'M', sentenceId: 'b', maintenanceOf: 'M' },
    { key: 'M::c', patternId: 'M', sentenceId: 'c', maintenanceOf: 'M' },
  ];
  it('3 句都有評分結果才可結算，結果以 sentenceId 對應', async () => {
    const { maintenanceSettlement } = await mod();
    expect(maintenanceSettlement(q, { 'M::a': { status: 'passed' }, 'M::b': { status: 'failed' } }, 'M')).toEqual({ ready: false, incomplete: false });
    expect(maintenanceSettlement(q, { 'M::a': { status: 'passed' }, 'M::b': { status: 'failed' }, 'M::c': { status: 'passed' } }, 'M'))
      .toEqual({ ready: true, scores: { a: true, b: false, c: true } });
  });
  it('任一句沒聲音、題目失敗、評分失敗、找不到 → 這張維持卡沒做完，不結算', async () => {
    const { maintenanceSettlement } = await mod();
    for (const status of ['silent', 'cueError', 'scoreError', 'missing']) {
      expect(maintenanceSettlement(q, { 'M::a': { status: 'passed' }, 'M::b': { status }, 'M::c': { status: 'passed' } }, 'M')).toEqual({ ready: false, incomplete: true });
    }
  });
});

describe('自動練習流程控制', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  const items = ['A::1', 'A::2', 'A::3'].map(key => ({ key, patternId: 'A', sentenceId: key.split('::')[1], maintenanceOf: null }));
  const make = async (queue = items) => {
    const { createAutoReview } = await mod();
    const views: any[] = [];
    const results: any[] = [];
    const s = createAutoReview({ queue, onChange: (v: any) => views.push(v), onResult: (it: any, r: any) => results.push([it.key, r.status]) });
    return { s, views, results, last: () => views[views.length - 1] };
  };

  it('開始前沒有作答編號；開始後指向第一句', async () => {
    const { s } = await make();
    expect(s.view().started).toBe(false);
    expect(s.view().token).toBeNull();
    s.start();
    expect(s.view().active).toBe(true);
    expect(s.view().index).toBe(0);
    expect(typeof s.view().token).toBe('string');
  });

  it('評分完成 → 等自己的錄音播完 → 倒數 5 秒 → 下一句', async () => {
    const { s, results } = await make();
    s.start();
    const t = s.view().token;
    s.submitted(t);
    s.scored(t, { passed: true, total: 92, gained: 50 });
    expect(results).toEqual([['A::1', 'passed']]);
    expect(s.view().phase).toBe('reviewing');
    vi.advanceTimersByTime(10000);
    expect(s.view().index).toBe(0);   // 還沒播完不倒數
    s.playbackDone(t);
    expect(s.view().phase).toBe('countdown');
    expect(s.view().countdown).toBe(5);
    vi.advanceTimersByTime(4000);
    expect(s.view().index).toBe(0);
    vi.advanceTimersByTime(1000);
    expect(s.view().index).toBe(1);
    expect(s.view().phase).toBe('running');
    expect(s.view().token).not.toBe(t);
  });

  it('每次作答最多前進一次：立即下一句連按、重複回報都只前進一格、只計一次', async () => {
    const { s } = await make();
    s.start();
    const t = s.view().token;
    s.scored(t, { passed: false, total: 40, gained: 0 });
    s.scored(t, { passed: true, total: 99, gained: 10 });
    s.playbackDone(t);
    s.skipNow();
    s.skipNow();
    expect(s.view().index).toBe(1);
    s.playbackDone(t);   // 舊作答的回報不影響新句
    expect(s.view().phase).toBe('running');
    expect(s.view().summary.practiced).toBe(1);
    expect(s.view().summary.passed).toBe(0);
    expect(s.view().summary.failed.map((f: any) => f.key)).toEqual(['A::1']);
  });

  it('沒有聲音：不評分、倒數後下一句；連續 2 句就停止', async () => {
    const { s } = await make();
    s.start();
    s.silent(s.view().token);
    expect(s.view().phase).toBe('countdown');
    vi.advanceTimersByTime(5000);
    expect(s.view().index).toBe(1);
    s.silent(s.view().token);
    expect(s.view().active).toBe(false);
    expect(s.view().stopReason).toBe('silent');
    expect(s.view().summary.silent).toBe(2);
  });

  it('中間有一句有聲音，沒有聲音的連續次數歸零', async () => {
    const { s } = await make();
    s.start();
    s.silent(s.view().token);
    s.skipNow();
    const t = s.view().token;
    s.scored(t, { passed: true, total: 90, gained: 0 });
    s.playbackDone(t);
    s.skipNow();
    s.silent(s.view().token);
    expect(s.view().active).toBe(true);
  });

  it('題目產生失敗、找不到句子 → 記錄後直接下一句（不倒數）', async () => {
    const { s, results } = await make();
    s.start();
    s.cueFailed(s.view().token);
    expect(s.view().index).toBe(1);
    s.missing(s.view().token);
    expect(s.view().index).toBe(2);
    expect(results).toEqual([['A::1', 'cueError'], ['A::2', 'missing']]);
    expect(s.view().summary.cueFailed).toBe(1);
  });

  it('評分失敗（已自動重試 1 次）→ 略過：記錄後倒數再下一句', async () => {
    const { s, results } = await make();
    s.start();
    s.scoreFailed(s.view().token);
    expect(results).toEqual([['A::1', 'scoreError']]);
    expect(s.view().phase).toBe('countdown');
    vi.advanceTimersByTime(5000);
    expect(s.view().index).toBe(1);
    expect(s.view().summary.scoreFailed).toBe(1);
  });

  it('最後一句做完 → 結束（end）', async () => {
    const { s } = await make(items.slice(0, 1));
    s.start();
    const t = s.view().token;
    s.scored(t, { passed: true, total: 90, gained: 0 });
    s.playbackDone(t);
    vi.advanceTimersByTime(5000);
    expect(s.view().active).toBe(false);
    expect(s.view().stopReason).toBe('end');
  });

  it('評分中按停止：不再前進，但晚到的結果仍計入摘要與結算', async () => {
    const { s, results } = await make();
    s.start();
    const t = s.view().token;
    s.submitted(t);
    expect(s.view().summary.pending).toBe(1);
    s.stop('user');
    expect(s.view().active).toBe(false);
    expect(s.view().token).toBeNull();
    s.scored(t, { passed: true, total: 88, gained: 20 });
    expect(results).toEqual([['A::1', 'passed']]);
    expect(s.view().summary.pending).toBe(0);
    expect(s.view().summary.passed).toBe(1);
    expect(s.view().index).toBe(0);
    vi.advanceTimersByTime(20000);
    expect(s.view().phase).toBe('off');
  });

  it('倒數中按停止：計時器清掉，不會再前進', async () => {
    const { s } = await make();
    s.start();
    const t = s.view().token;
    s.scored(t, { passed: true, total: 90, gained: 0 });
    s.playbackDone(t);
    s.stop('user');
    vi.advanceTimersByTime(10000);
    expect(s.view().index).toBe(0);
    expect(s.view().stopReason).toBe('user');
  });

  it('麥克風失敗 → 停止（mic）；繼續 → 從還沒有結果的句子接著做，摘要保留', async () => {
    const { s } = await make();
    s.start();
    const t = s.view().token;
    s.scored(t, { passed: true, total: 90, gained: 0 });
    s.playbackDone(t);
    s.skipNow();
    s.micFailed(s.view().token);
    expect(s.view().stopReason).toBe('mic');
    s.resume();
    expect(s.view().active).toBe(true);
    expect(s.view().index).toBe(1);
    expect(s.view().summary.practiced).toBe(1);
  });

  it('評分中停止後繼續：評分中的那句不重做，從下一句開始', async () => {
    const { s } = await make();
    s.start();
    const t = s.view().token;
    s.submitted(t);
    s.stop('hidden');
    s.resume();
    expect(s.view().index).toBe(1);
  });

  it('全部都有結果時繼續 → 直接結束', async () => {
    const { s } = await make(items.slice(0, 1));
    s.start();
    s.cueFailed(s.view().token);
    expect(s.view().stopReason).toBe('end');
    s.resume();
    expect(s.view().active).toBe(false);
    expect(s.view().stopReason).toBe('end');
  });

  it('摘要：練習句數、通過、平均總分、熟練度增加句數', async () => {
    const { s } = await make();
    s.start();
    let t = s.view().token;
    s.scored(t, { passed: true, total: 90, gained: 30 });
    s.playbackDone(t); s.skipNow();
    t = s.view().token;
    s.scored(t, { passed: false, total: 61, gained: 0 });
    s.playbackDone(t); s.skipNow();
    s.silent(s.view().token);
    const sum = s.view().summary;
    expect(sum).toMatchObject({ practiced: 3, passed: 1, gained: 1, silent: 1, average: 76, cueFailed: 0, scoreFailed: 0, pending: 0 });
  });
});

describe('畫面接線', () => {
  it('今日複習：每張卡片與全部都有自動順序／隨機入口，用 autoReview 建佇列與控制流程', () => {
    const s = read('src/components/TodayReviewView.tsx');
    expect(s).toContain("from '../utils/autoReview'");
    expect(s).toMatch(/buildAutoReviewQueue\(/);
    expect(s).toMatch(/createAutoReview\(/);
    expect(s).toMatch(/maintenanceSettlement\(/);
    for (const label of ['自動・順序', '自動・隨機', '全部自動・順序', '全部自動・隨機']) expect(s).toContain(label);
    expect(s).toMatch(/visibilitychange/);
    expect(s).toMatch(/pagehide/);
    expect(s).toMatch(/wakeLock/);
  });
  it('練習畫面：自動模式隱藏提示類按鈕、題目不在待機時自己播、沒開口不送評分、晚到的題目不覆蓋', () => {
    const s = read('src/components/PatternPracticeSessionView.tsx');
    expect(s).toMatch(/auto\?: AutoReviewBridge/);
    expect(s).toMatch(/!isAuto && \(display\.lang === 'en' \|\| !display\.pattern\) && !showHint/);
    expect(s).toMatch(/!isAuto && !showWords && wordBank\.length > 0/);
    expect(s).toMatch(/!isAutoRef\.current && urls\.length && sessionStateRef\.current === 'idle'/);
    expect(s).toContain('SILENT_VOICED_MS');
    expect(s).toMatch(/cueRequestKey/);
    expect(s).toContain('沒有偵測到聲音');
  });
});
