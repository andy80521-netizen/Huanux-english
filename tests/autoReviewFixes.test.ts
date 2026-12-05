import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// 規劃：docs/plans/auto-review-fixes.md（擁有者 2026-12-05「全部修」）；編號＝問題編號
const read = (f: string) => readFileSync(resolve(__dirname, '..', f), 'utf8');
const mod = async () => (await import('../src/utils/autoReview')) as any;
const items = ['A::1', 'A::2', 'A::3', 'A::4'].map(key => ({ key, patternId: 'A', sentenceId: key.split('::')[1], maintenanceOf: null }));
const make = async (queue: any[] = items) => {
  const { createAutoReview } = await mod();
  const results: any[] = [];
  const s = createAutoReview({ queue, onChange: () => {}, onResult: (it: any, r: any) => results.push([it.key, r.status]) });
  return { s, results };
};
const pv = () => read('src/components/PatternPracticeSessionView.tsx');
const tv = () => read('src/components/TodayReviewView.tsx');

describe('流程控制', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('#2 連續沒聲音停止後按「繼續」：沒聲音的句子重做（從第一句沒聲音的開始）', async () => {
    const { s, results } = await make();
    s.start();
    const t = s.view().token;
    s.scored(t, { passed: true, total: 90, gained: 0 });
    s.playbackDone(t); s.skipNow();
    s.silent(s.view().token); s.skipNow();
    s.silent(s.view().token);
    expect(s.view().stopReason).toBe('silent');
    s.resume();
    expect(s.view().active).toBe(true);
    expect(s.view().index).toBe(1);
    expect(s.view().summary.silent).toBe(0);
    expect(s.view().summary.practiced).toBe(1);
    // 重做後的結果會再回報一次（給維持卡重新判斷）
    s.scored(s.view().token, { passed: true, total: 80, gained: 0 });
    expect(results[results.length - 1]).toEqual(['A::2', 'passed']);
  });

  it('#2 繼續時題目失敗、評分失敗的句子照原規則不重做', async () => {
    const { s } = await make(items.slice(0, 3));
    s.start();
    s.cueFailed(s.view().token);
    s.scoreFailed(s.view().token);
    s.stop('user');
    s.resume();
    expect(s.view().index).toBe(2);
  });

  it('#10 評分失敗（有開口）會把沒聲音的連續次數歸零', async () => {
    const { s } = await make();
    s.start();
    s.silent(s.view().token); s.skipNow();
    s.scoreFailed(s.view().token); s.skipNow();
    s.silent(s.view().token);
    expect(s.view().active).toBe(true);
  });

  it('#5 #11 常數：最長錄音 20 秒、評分逾時 60 秒', async () => {
    const m = await mod();
    expect(m.AUTO_REVIEW_MAX_RECORD_MS).toBe(20000);
    expect(m.AUTO_REVIEW_SCORE_TIMEOUT_MS).toBe(60000);
  });
});

describe('練習畫面', () => {
  it('#1 麥克風：AudioContext 恢復檢查、收音確認逾時、音軌中斷都停止（自動）', () => {
    const s = pv();
    expect(s).toMatch(/h\.ctx\.state === 'running'/);
    expect(s).toMatch(/h\.ctx\.resume\(\)/);
    expect(s).toMatch(/live === 'timeout' && autoToken/);
    expect(s).toMatch(/addEventListener\('ended', onMicLost\)/);
    expect(s).toMatch(/mediaRecorder\.onerror = onMicLost/);
    expect(s).toContain('麥克風中斷了，請再試一次');
    expect(s).toMatch(/micTrack\.readyState === 'ended'/);
  });
  it('#7 停止或換句一律先拿掉 onstop', () => {
    const s = pv();
    const fn = s.slice(s.indexOf('const cancelAutoRecording'), s.indexOf('const cancelAutoRecording') + 600);
    expect(fn).toMatch(/if \(mr\) \{\s*mr\.onstop = null;/);
  });
  it('#4 自動模式隱藏重播鈕，看結果時就有「立即下一句」', () => {
    const s = pv();
    expect(s).toMatch(/!isAuto && hasAnswerAudio &&/);
    expect(s).toMatch(/!isAuto && hasRecording/);
    expect(s).toMatch(/handleAutoSkip/);
    expect((s.match(/立即下一句/g) || []).length).toBeGreaterThanOrEqual(2);
  });
  it('#5 自動模式錄音最長 AUTO_REVIEW_MAX_RECORD_MS', () => {
    expect(pv()).toMatch(/AUTO_REVIEW_MAX_RECORD_MS/);
  });
  it('#6 熟練度存檔失敗只重試存檔、不重新轉文字', () => {
    const s = pv();
    expect(s).toMatch(/saveMasteryWithRetry/);
    expect(s).toContain('熟練度沒有存到');
  });
  it('#8 題目語音播放失敗：顯示對方的話、等 1 秒再錄音', () => {
    // 實作時修改：PR #56 的測試固定了 playSequence(urls, go) 的寫法，播放失敗改用旗標在 go 裡判斷
    const s = pv();
    expect(s).toMatch(/el\.play\(\)\.catch\(\(\) => \{\s*speechFailedRef\.current = true;/);
    expect(s).toMatch(/if \(speechFailedRef\.current\) \{\s*speechFailedRef\.current = false;\s*setShowEnText\(true\);\s*autoTimersRef\.current\.push\(window\.setTimeout\(record, 1000\)\);/);
  });
  it('#9 自動流程的步驟一律核對目前的作答編號', () => {
    const s = pv();
    expect((s.match(/autoStage\.token !== autoTokenRef\.current/g) || []).length).toBeGreaterThanOrEqual(2);
  });
  it('#11 #12 評分逾時、播放保險時間', () => {
    const s = pv();
    expect(s).toMatch(/AUTO_REVIEW_SCORE_TIMEOUT_MS/);
    expect(s).toMatch(/AUTO_PROMPT_FALLBACK_MS = 15000/);
    expect(s).toMatch(/durationSec \* 2000\) \+ 5000/);
  });
  it('#13 自動模式不出現「換一組題目」提示', () => {
    expect(pv()).toMatch(/!isAuto && .*這題可能不夠明確，可以按下方「換一組題目」/s);
  });
  it('#14 題目產生交給今日複習統一管理（跨場次共用進行中的請求）', () => {
    const s = pv();
    expect(s).toMatch(/requestCue\?: \(patternId: string, sentenceId: string, sentenceText: string, patternText: string\)/);
    expect(s).toMatch(/autoRef\.current\?\.requestCue/);
    expect(s).not.toMatch(/takePrefetchedCue/);
  });
});

describe('今日複習', () => {
  it('#3 進行中按返回先停止並顯示結果', () => {
    const s = tv();
    expect(s).toMatch(/const handleAutoBack = \(\) =>/);
    expect(s).toMatch(/onBack=\{handleAutoBack\}/);
    expect(s).toMatch(/autoCtlRef\.current\?\.stop\('user'\)/);
  });
  it('#2 繼續時被標成沒做完的維持卡重新判斷', () => {
    expect(tv()).toMatch(/reopenIncompleteMaintenance/);
  });
  it('#9 找不到句子時沿用上一個有效的句子，不卸載練習畫面', () => {
    const s = tv();
    expect(s).toMatch(/lastAutoSentenceRef/);
  });
  it('#14 題目請求跨場次共用（離開不清空）', () => {
    const s = tv();
    expect(s).toMatch(/const requestCue = /);
    expect(s).toMatch(/cueRequestsRef/);
  });
  it('#15 結果視窗開啟時焦點移到標題；倒數數字不在 aria-live 裡', () => {
    expect(tv()).toMatch(/summaryHeadingRef\.current\?\.focus\(\)/);
    const p = pv();
    expect(p).toMatch(/aria-hidden="true">\{auto\.countdown\} 秒後下一句/);
  });
  it('#16 自動按鈕帶句型名稱', () => {
    expect(tv()).toMatch(/aria-label=\{`\$\{label\}：自動練習`\}/);
  });
  it('#1 停止原因文案', () => {
    expect(tv()).toContain('麥克風暫停了，按「繼續」再開始');
  });
});
