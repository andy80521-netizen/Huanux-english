import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// PR #56 審查第 1 輪（Codex）
const read = (f: string) => readFileSync(resolve(__dirname, '..', f), 'utf8');

describe('晚到的評分只回到原本那一場', () => {
  it('不同場次的作答編號不會重複，且以場次編號開頭', async () => {
    const { createAutoReview } = (await import('../src/utils/autoReview')) as any;
    const q = [{ key: 'A::1', patternId: 'A', sentenceId: '1', maintenanceOf: null }];
    const a = createAutoReview({ queue: q, onChange: () => {} });
    const b = createAutoReview({ queue: q, onChange: () => {} });
    a.start(); b.start();
    expect(a.id).not.toBe(b.id);
    expect(a.view().token).not.toBe(b.view().token);
    expect(a.view().token.startsWith(`${a.id}:`)).toBe(true);
    // 舊場次的編號送到新場次：不算數
    b.scored(a.view().token, { passed: true, total: 90, gained: 0 });
    expect(b.view().summary.practiced).toBe(0);
  });
  it('今日複習依作答編號找回原本的控制器；維持複習結算用那一場的控制器與佇列', () => {
    const s = read('src/components/TodayReviewView.tsx');
    expect(s).toMatch(/autoCtlsRef\.current\.get\(token\.split\(':'\)\[0\]\)/);
    expect(s).toMatch(/settleAutoMaintenance\(ctl, queue, settled, item\.maintenanceOf\)/);
    expect(s).not.toMatch(/const ctl = autoCtlRef\.current;\s*if \(!ctl \|\| autoSettledRef/);
  });
});

describe('上一句還在產生題目時，新的一句照樣會產生', () => {
  it('「產生中」依句子判斷，不再用 promptStatus 擋', () => {
    const s = read('src/components/PatternPracticeSessionView.tsx');
    expect(s).not.toMatch(/if \(!sentenceObj \|\| promptStatus === 'generating'\) return;/);
    expect(s).toMatch(/if \(generatingCueForRef\.current === cueRequestKey\) return;/);
    expect(s).toMatch(/finally \{\s*if \(generatingCueForRef\.current === cueRequestKey\) generatingCueForRef\.current = null;/);
  });
});
