import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// PR #60 審查第 1 輪（Codex＋3 個程式審查子代理）
const read = (f: string) => readFileSync(resolve(__dirname, '..', f), 'utf8');
const mod = async () => (await import('../src/utils/autoReview')) as any;
const q = (n: number) => Array.from({ length: n }, (_, i) => ({ key: `A::${i}`, patternId: 'A', sentenceId: String(i), maintenanceOf: null }));

describe('「繼續」的句數與 resume 規則一致（Codex 🟠）', () => {
  it('最後幾句沒聲音而停止：仍可繼續，句數含沒聲音的', async () => {
    const { createAutoReview } = await mod();
    const s = createAutoReview({ queue: q(3), onChange: () => {} });
    s.start();
    const t = s.view().token;
    s.scored(t, { passed: true, total: 90, gained: 0 }); s.playbackDone(t); s.skipNow();
    s.silent(s.view().token); s.skipNow();
    s.silent(s.view().token);
    expect(s.view().stopReason).toBe('silent');
    expect(s.resumableCount()).toBe(2);
  });
  it('最後一句沒聲音而正常結束（end）：也可以繼續重做那一句', async () => {
    const { createAutoReview } = await mod();
    const s = createAutoReview({ queue: q(1), onChange: () => {} });
    vi.useFakeTimers();
    s.start();
    s.silent(s.view().token);
    vi.advanceTimersByTime(5000);
    vi.useRealTimers();
    expect(s.view().stopReason).toBe('end');
    expect(s.resumableCount()).toBe(1);
  });
  it('進行中、評分中的句子、權限被拒時不算', async () => {
    const { createAutoReview } = await mod();
    const s = createAutoReview({ queue: q(3), onChange: () => {} });
    s.start();
    expect(s.resumableCount()).toBe(0);
    s.submitted(s.view().token);
    s.stop('user');
    expect(s.resumableCount()).toBe(2);
    const d = createAutoReview({ queue: q(2), onChange: () => {} });
    d.start();
    d.micFailed(d.view().token, true);
    expect(d.view().stopReason).toBe('micDenied');
    expect(d.resumableCount()).toBe(0);
  });
  it('結果視窗用 resumableCount 判斷「繼續」', () => {
    const s = read('src/components/TodayReviewView.tsx');
    expect(s).toMatch(/autoCtlRef\.current\?\.resumableCount\(\)/);
    expect(s).not.toMatch(/autoView\.stopReason !== 'end' && openLeft > 0/);
  });
});

describe('題目請求共用表（#14 行為測試）', () => {
  it('同一句同時請求只呼叫一次；成功後保留一段時間；失敗後重新呼叫；卡住太久重新呼叫', async () => {
    const { createCueRequests } = await mod();
    let now = 0;
    const calls: string[] = [];
    let fail = false;
    const r = createCueRequests((k: string) => { calls.push(k); return fail ? Promise.reject(new Error('x')) : Promise.resolve(k); }, { keepMs: 1000, staleMs: 500, now: () => now });
    const a = r.request('k'); const b = r.request('k');
    expect(a).toBe(b);
    await a;
    now = 900; r.request('k');
    expect(calls).toEqual(['k']);
    now = 2000; await r.request('k');
    expect(calls).toEqual(['k', 'k']);
    fail = true; now = 5000;
    await r.request('f').catch(() => {});
    await Promise.resolve();
    fail = false;
    await r.request('f');
    expect(calls.filter(c => c === 'f').length).toBe(2);
    // 卡住：永遠不結束的請求
    const r2 = createCueRequests(() => { calls.push('s'); return new Promise(() => {}); }, { staleMs: 500, now: () => now });
    r2.request('s'); now += 100; r2.request('s');
    expect(calls.filter(c => c === 's').length).toBe(1);
    now += 600; r2.request('s');
    expect(calls.filter(c => c === 's').length).toBe(2);
  });
});

describe('練習畫面補強', () => {
  const s = () => read('src/components/PatternPracticeSessionView.tsx');
  it('錄音中 AudioContext 被暫停 → 麥克風中斷；自動模式音軌 mute 也算', () => {
    // 第 2 輪修正：只限自動模式（手動模式收音逾時本來就照常錄音）
    expect(s()).toMatch(/if \(recordingAutoRef\.current && analyser\.context\.state !== 'running'\) \{\s*micLostRef\.current\?\.\(\);/);
    expect(s()).toMatch(/if \(autoToken\) micTrack\?\.addEventListener\('mute', onMicLost\)/);
  });
  it('收音確認逾時但 AudioContext 在跑、時間有前進、而且真的收到訊號 → 照常錄音', () => {
    // 第 2 輪修正（Codex）：只看時間前進會放過數位零，要再取樣確認收到訊號
    expect(s()).toMatch(/if \(!\(micRunning\(\) && h\.ctx\.currentTime > t0 && gotSignal\)\)/);
  });
  it('權限被拒另外標示', () => {
    expect(s()).toMatch(/denied: err\?\.name === 'NotAllowedError'/);
    expect(read('src/components/TodayReviewView.tsx')).toMatch(/micDenied: '麥克風權限被關閉/);
  });
  it('題目保險時間到先停掉語音；不殘留上一句的播放失敗', () => {
    expect(s()).toMatch(/if \(!fired\) \{ stopSpeech\(\); record\(\); \}/);
    expect(s()).toMatch(/speechFailedRef\.current = false;   \/\/ 不殘留/);
  });
  it('熟練度存檔只重試網路類錯誤；第一次其實已提交時不再寫一次', () => {
    expect(s()).toMatch(/if \(attempt >= 1 \|\| !retryable\(err\)\) throw err;/);
    expect(s()).toMatch(/alreadyCommitted = true;/);
  });
  it('螢幕閱讀器宣告開始錄音與評分中', () => {
    expect(s()).toContain("'開始錄音，請說'");
  });
});

describe('今日複習補強', () => {
  it('自動按鈕本身帶句型名稱與組別', () => {
    const t = read('src/components/TodayReviewView.tsx');
    expect(t).toMatch(/aria-label=\{`\$\{label\}：自動・順序`\}/);
    expect(t).toMatch(/（第 \$\{group\.groupIndex \+ 1\} 組）/);
  });
  it('繼續時只重開「因沒聲音」而沒做完的維持卡', () => {
    expect(read('src/components/TodayReviewView.tsx')).toMatch(/hasSilent\(pid\) && !hasOtherFailure\(pid\)/);
  });
});
