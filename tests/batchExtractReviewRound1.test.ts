import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// 集體萃取審查第 1 輪的修正（docs/plans/batch-extract.md 進度紀錄）

const read = (f: string) => readFileSync(resolve(__dirname, '..', f), 'utf8');

describe('自動續接不會自己觸發自己（requestedAt 也算最後動靜）', () => {
  it('剛續接（requestedAt＝現在）即使舊心跳很久以前，也不會再判斷成逾時', async () => {
    const { resumeUpdate } = (await import('../src/utils/extractJobState')) as any;
    const now = 50_000_000;
    expect(resumeUpdate({ status: 'running', attempt: 3, heartbeatAt: now - 10 * 3600_000, requestedAt: now - 1000 }, now)).toBeNull();
    expect(resumeUpdate({ status: 'running', attempt: 3, heartbeatAt: now - 10 * 3600_000, requestedAt: now - 200_000 }, now)).not.toBeNull();
    // 新開的工作（沒有心跳）：3 分鐘沒動靜才可續接
    expect(resumeUpdate({ status: 'running', attempt: 1, requestedAt: now - 60_000 }, now)).toBeNull();
    expect(resumeUpdate({ status: 'running', attempt: 1, requestedAt: now - 200_000 }, now)).not.toBeNull();
  });
  it('重試失敗句會清掉 retryBase（新的一輪由背景函式重新記錄）', async () => {
    const { retryFailedUpdate } = (await import('../src/utils/extractJobState')) as any;
    expect(retryFailedUpdate({ status: 'done', phase: 'extract', attempt: 2, retryBase: 1 }, 1).deleteFields).toContain('retryBase');
  });
  it('全域橫幅每份教材每次打開最多自動續接 3 次，並有「停止」', () => {
    const s = read('src/components/ExtractStatusBanner.tsx');
    expect(s).toContain('MAX_AUTO_RESUME = 3');
    expect(s).toContain('cancelBatchExtract');
  });
});

describe('太平洋午夜：日光節約時間轉換日', () => {
  it('3 月開始、11 月結束的那一天都正確', async () => {
    const { nextPacificMidnight } = (await import('../netlify/shared/freeScheduler')) as any;
    // 2026-03-08 凌晨 2 點開始夏令：3/7 22:00 PST（3/8 06:00 UTC）→ 3/8 00:00 PST＝08:00 UTC
    expect(nextPacificMidnight(Date.UTC(2026, 2, 8, 6, 0))).toBe(Date.UTC(2026, 2, 8, 8, 0));
    // 3/8 12:00 PDT（19:00 UTC）→ 3/9 00:00 PDT＝07:00 UTC
    expect(nextPacificMidnight(Date.UTC(2026, 2, 8, 19, 0))).toBe(Date.UTC(2026, 2, 9, 7, 0));
    // 2026-11-01 凌晨 2 點結束夏令：10/31 22:00 PDT（11/1 05:00 UTC）→ 11/1 00:00 PDT＝07:00 UTC
    expect(nextPacificMidnight(Date.UTC(2026, 10, 1, 5, 0))).toBe(Date.UTC(2026, 10, 1, 7, 0));
    // 11/1 12:00 PST（20:00 UTC）→ 11/2 00:00 PST＝08:00 UTC
    expect(nextPacificMidnight(Date.UTC(2026, 10, 1, 20, 0))).toBe(Date.UTC(2026, 10, 2, 8, 0));
  });
});

describe('每日用量：多份工作共用，不互相覆蓋', () => {
  it('排程可用資料庫的最新總量取代記憶體總量（含其他工作的用量）', async () => {
    const { createFreeScheduler } = (await import('../netlify/shared/freeScheduler')) as any;
    const s = createFreeScheduler({ limits: [{ id: 'groq', rpm: 1e6, tpm: 1e12, rpd: 10, tpd: 1e12 }], dailyShare: 0.7, usedToday: {}, now: () => 0 });
    s.absorb({ groq: { req: 7, tok: 0 } });
    expect(s.pick(1)).toEqual({ exhausted: true });
    s.rateDay('groq');
    s.absorb({ groq: { req: 0, tok: 0 } }, true);   // 跨過太平洋午夜
    expect(s.pick(1).model).toBe('groq');
  });
  it('用量文件用整份取代（模型名稱含連字號，不能放進 updateMask）並重讀最新總量再加增量', () => {
    const s = read('netlify/shared/extractBatch.ts');
    expect(s).not.toMatch(/t\.set\(usagePath/);
    expect(s).toMatch(/const stored = \(\(await t\.get\(path\)\) \|\| \{\}\) as DailyUsage;/);
    expect(s).toMatch(/t\.replace\(path, merged\)/);
  });
});

describe('寫入的韌性', () => {
  it('寫入失敗不會毀掉整棒（串接用 then(doFlush, doFlush)；連續 3 次才停止）', () => {
    const s = read('netlify/shared/extractBatch.ts');
    expect(s).toContain('flushing.then(doFlush, doFlush)');
    expect(s).toMatch(/flushErrors >= 3/);
  });
  it('例句完成的檢查點一次只寫一筆、寫入成功才算完成', () => {
    const s = read('netlify/shared/extractBatch.ts');
    expect(s).toMatch(/chain = chain\.then\(async \(\) => \{/);
    expect(s).toMatch(/if \(ok\) doneIds\.add\(id\); else lost = true;/);
  });
  it('每筆寫入預留工作文件與用量的空間（不超過 100 筆）', () => {
    expect(read('netlify/shared/extractBatch.ts')).not.toMatch(/MAX_COMMIT_WRITES - [123]\)/);
  });
});

describe('畫面修正', () => {
  const r = () => read('src/components/BatchExtractResultView.tsx');
  it('錯誤或已停止、沒有失敗句時也有「重試」；存入中不能關閉；頂部避開瀏海；沒勾任何句型先確認', () => {
    expect(r()).toMatch(/failed\.length === 0 && canRetry/);
    expect(r()).toMatch(/onClick=\{onClose\} disabled=\{!!saving\}/);
    expect(r()).toContain('env(safe-area-inset-top)');
    expect(r()).toContain('沒有勾選任何句型');
  });
  it('單句萃取只停用這一批會處理的句子（例句階段不停用）；教材頁有「停止」', () => {
    const s = read('src/components/MaterialDetailView.tsx');
    expect(s).toContain("batchJob.phase !== 'seeds'");
    expect(s).toContain('batchCandidateSet.has(i)');
    expect(s).toContain('cancelBatchExtract(material.id)');
  });
  it('續存時，之前已排好計畫但還沒寫入的新句型也當成既有句型比對', () => {
    expect(read('src/services/batchSave.ts')).toContain('之前幾次「存入」已排好計畫、但還沒寫進句型庫的新句型');
  });
});
