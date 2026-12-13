import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// 集體萃取審查第 2 輪的修正（docs/plans/batch-extract.md 進度紀錄）
const read = (f: string) => readFileSync(resolve(__dirname, '..', f), 'utf8');

describe('審查第 2 輪', () => {
  it('最後一批沒寫進去不可標成完成：再試兩次，仍有沒寫進去的 → 失敗', () => {
    const s = read('netlify/shared/extractBatch.ts');
    expect(s).toMatch(/for \(let i = 0; i < 2 && pending\.length > 0 && !lost; i\+\+\)/);
    expect(s).toMatch(/if \(writeFailed \|\| \(!lost && pending\.length > 0\)\) return fail\(/);
  });
  it('認領時讀用量文件被規則擋住 → 這棒不記錄用量，工作照常', () => {
    const s = read('netlify/shared/extractBatch.ts');
    expect(s).toMatch(/usage = \{ __disabled: true \}/);
    expect(s).toMatch(/let usageDisabled = !!\(claim\.usage as any\)\.__disabled;/);
  });
  it('自動續接只對「running 但沒動靜」計次；正常暫停不計；有心跳就歸零', () => {
    const s = read('src/components/ExtractStatusBanner.tsx');
    expect(s).toMatch(/const stale = j\.status === 'running';/);
    expect(s).toMatch(/if \(stale && count >= MAX_AUTO_RESUME\) continue;/);
    expect(s).toMatch(/autoCount\.current\.set\(j\.materialId, 0\)/);
  });
  it('續存去重：句子已刪除的計畫不當成既有句型', () => {
    const s = read('src/services/batchSave.ts');
    expect(s).toMatch(/const willSave = new Set\(items\.map\(r => r\.id\)\);/);
    expect(s).toMatch(/!willSave\.has\(r\.id\)\) continue;/);
  });
});

describe('審查第 4 輪', () => {
  it('句型詳情一開始 pattern 是 null：計算「示範例句產生中」不可直接讀 pattern.id（Gemini 🔴）', () => {
    for (const f of ['src/components/LanguageModelDetailView.tsx', 'src/components/LanguageModelPracticeView.tsx']) {
      expect(read(f)).toMatch(/const seedsPending = !!pattern\?\.id && seedQueue\.has\(pattern\.id\)/);
    }
  });
});
