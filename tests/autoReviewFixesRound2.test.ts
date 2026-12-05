import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// PR #60 審查第 2 輪（Codex＋程式審查子代理）
const read = (f: string) => readFileSync(resolve(__dirname, '..', f), 'utf8');
const g = async () => (await import('../src/utils/autoReviewGuards')) as any;

describe('熟練度存檔重試：已提交的判斷比對實際寫入的值（🔴）', () => {
  it('沒有新的 nextAvailableAt 時，寫入保留舊值 → 讀到舊值也算已提交（不會加兩次）', async () => {
    const { isSameCommittedMastery } = await g();
    const prev = { oldMastery: 300, newMastery: 380, newNextAvailableAt: undefined, oldNextAvailableAt: 1700000000000 };
    expect(isSameCommittedMastery({ mastery: 380, nextAvailableAt: 1700000000000 }, prev)).toBe(true);
    expect(isSameCommittedMastery({ mastery: 300, nextAvailableAt: 1700000000000 }, prev)).toBe(false);
  });
  it('有新的 nextAvailableAt 時比對新值；熟練度沒變化時不判定已提交', async () => {
    const { isSameCommittedMastery } = await g();
    const prev = { oldMastery: 200, newMastery: 250, newNextAvailableAt: 1800000000000, oldNextAvailableAt: undefined };
    expect(isSameCommittedMastery({ mastery: 250, nextAvailableAt: 1800000000000 }, prev)).toBe(true);
    expect(isSameCommittedMastery({ mastery: 250, nextAvailableAt: undefined }, prev)).toBe(false);
    expect(isSameCommittedMastery({ mastery: 1000 }, { oldMastery: 1000, newMastery: 1000 })).toBe(false);
  });
  it('練習畫面使用這個判斷', () => {
    expect(read('src/components/PatternPracticeSessionView.tsx')).toMatch(/isSameCommittedMastery\(s, prev\)/);
  });
});

describe('麥克風判斷（🟠）', () => {
  it('數位零不算收到訊號', async () => {
    const { isMicSignal } = await g();
    expect(isMicSignal(-Infinity)).toBe(false);
    expect(isMicSignal(-120)).toBe(false);
    expect(isMicSignal(-80)).toBe(false);
    expect(isMicSignal(-60)).toBe(true);
  });
  it('收音逾時的補救要真的收到訊號；AudioContext 狀態檢查只限自動模式', () => {
    const s = read('src/components/PatternPracticeSessionView.tsx');
    expect(s).toMatch(/gotSignal = isMicSignal\(sample\(\)\.db\)/);
    expect(s).toMatch(/if \(!\(micRunning\(\) && h\.ctx\.currentTime > t0 && gotSignal\)\)/);
    expect(s).toMatch(/if \(recordingAutoRef\.current && analyser\.context\.state !== 'running'\)/);
  });
});

describe('題目請求共用表：has 與 request 有效期一致（🟡）', () => {
  it('過期的項目 has 回傳 false', async () => {
    const { createCueRequests } = (await import('../src/utils/autoReview')) as any;
    let now = 0;
    const r = createCueRequests(() => new Promise(() => {}), { staleMs: 500, now: () => now });
    r.request('k');
    expect(r.has('k')).toBe(true);
    now = 600;
    expect(r.has('k')).toBe(false);
  });
});
