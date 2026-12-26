import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { getPatternStage, getUsageCount, effectiveTier, nextBadgeTierEarned, STAGE_THRESHOLDS } from '../src/utils/patternStage';
import { badgeSummary, badgeRows, nextBadge } from '../src/utils/badges';
import { todayDueList } from '../src/utils/todayDue';
import { newSentenceFields, FAR_FUTURE } from '../src/utils/sentenceIds';
import { addSydneyCalendarDays } from '../src/utils/sydneyTime';
import { REVAMP_START } from '../src/constants';

// 規劃：docs/plans/lm-revamp.md 第 ④ 批（④b 畫面切換；驗收 19、20、22）
const read = (f: string) => readFileSync(resolve(__dirname, '..', f), 'utf8');
const sent = (over: any = {}) => ({ id: 'x', text: 'x', checked: true, groupIndex: 0, mastery: 0, attemptCount: 0, ...over });
const pat = (id: string, checked: number, extra: any = {}) => ({ id, text: id, category: 'structural', meaningZh: '', exampleSentences: Array.from({ length: checked }, (_, i) => sent({ id: `s${i}` })), ...extra });
const NOW = Date.UTC(2027, 1, 1, 2, 0, 0);

describe('驗收 19：今日複習只依句型 review 排程', () => {
  it('到期與過期（> 7 天標示），依過期天數多 → 到期日早；不讀 mastery／maintenance', () => {
    const ps = [
      pat('a', 1, { review: { level: 1, dueAt: addSydneyCalendarDays(NOW, -1) }, maintenance: { level: 0, dueAt: addSydneyCalendarDays(NOW, 30) } }),
      pat('b', 1, { review: { level: 1, dueAt: addSydneyCalendarDays(NOW, -10) } }),
      pat('c', 1, { review: { level: 1, dueAt: addSydneyCalendarDays(NOW, 3) }, maintenance: { level: 0, dueAt: addSydneyCalendarDays(NOW, -5) } }),
      pat('d', 0, { exampleSentences: [sent({ mastery: 100 })].map(s => ({ ...s, checked: false })) }),
    ];
    const list = todayDueList(ps as any, NOW, REVAMP_START);
    expect(list.map(x => x.pattern.id)).toEqual(['b', 'a']);
    expect(list[0].overdue).toBe(true);
    expect(list[1].overdue).toBe(false);
  });
  it('新的今日複習畫面不讀 mastery、maintenance、分組', () => {
    const src = read('src/components/TodayReviewView.tsx');
    expect(src).not.toMatch(/maintenance|\.mastery\b|groupIndex|unlockedGroups|groupMastery|autoReview/);
    expect(src).toMatch(/todayDueList\(/);
  });
});

describe('驗收 20：勳章與階段看活用度，已取得不收回', () => {
  it('階段依活用度：10 可用、40 熟練、100 精通（mastery 不影響）', () => {
    expect(getPatternStage(pat('a', 9, { appliedCount: 0 }) as any).stage).toBe('learning');
    expect(getPatternStage(pat('a', 3, { appliedCount: 7 }) as any).stage).toBe('usable');
    expect(getPatternStage(pat('a', 1, { appliedCount: 39 }) as any).stage).toBe('proficient');
    expect(getPatternStage({ ...pat('a', 1), exampleSentences: [sent({ mastery: 1000 })] } as any).stage).toBe('learning');
    expect(STAGE_THRESHOLDS).toEqual({ usable: 10, proficient: 40, mastered: 100 });
  });
  it('已記錄的勳章取高者：刪句子讓活用度下降也不收回', () => {
    const p = pat('a', 2, { badgeTierEarned: 'proficient' });
    expect(getUsageCount(p as any)).toBe(2);
    expect(effectiveTier(p as any)).toBe('proficient');
    expect(getPatternStage(p as any).stage).toBe('proficient');
    expect(badgeSummary([p as any])).toEqual({ usable: 1, proficient: 1, mastered: 0 });
  });
  it('badgeTierEarned 只升不降', () => {
    expect(nextBadgeTierEarned(undefined, 9)).toBeNull();
    expect(nextBadgeTierEarned(undefined, 10)).toBe('usable');
    expect(nextBadgeTierEarned('usable', 45)).toBe('proficient');
    expect(nextBadgeTierEarned('proficient', 12)).toBeNull();
    expect(nextBadgeTierEarned('mastered', 200)).toBeNull();
  });
  it('勳章房列表與下一枚勳章以活用度計算', () => {
    const rows = badgeRows([pat('a', 5, { appliedCount: 3 }) as any, pat('b', 12) as any]);
    expect(rows[0].pattern.id).toBe('b');
    expect(rows[0].usage).toBe(12);
    expect(rows[0].tier).toBe('可用');
    const nb = nextBadge([pat('a', 5, { appliedCount: 3 }) as any]);
    expect(nb).toMatchObject({ tier: '可用', target: 10, remaining: 2 });
  });
  it('寫入時跨門檻記錄 badgeTierEarned（判定交易與造句交易）', () => {
    expect(read('src/services/patternReviewWrites.ts')).toMatch(/badgeTierEarned/);
    expect(read('src/services/sentenceWrites.ts')).toMatch(/badgeTierEarned/);
  });
});

describe('驗收 22：新造句子用新 id、仍寫 mastery 0 與遠的 nextAvailableAt', () => {
  it('newSentenceFields', () => {
    const f = newSentenceFields(NOW, 'ab12');
    expect(f.id).toBe(`s_${NOW}_ab12`);
    expect(f.mastery).toBe(0);
    expect(f.nextAvailableAt).toBe(FAR_FUTURE);
    expect(FAR_FUTURE).toBeGreaterThan(Date.UTC(2090, 0, 1));
    expect(f).not.toHaveProperty('groupIndex');
  });
  it('造句頁用 newSentenceFields，不再有「第 g 組」與背景產生舊題目', () => {
    const src = read('src/components/LanguageModelPracticeView.tsx');
    expect(src).toMatch(/newSentenceFields\(/);
    expect(src).not.toMatch(/p_\$\{groupIndex\}|第 \{groupIndex \+ 1\} 組|generateAndSavePracticeCue|requestPracticeImages|PatternPracticeSessionView/);
  });
});

describe('移除舊練習與 10×10', () => {
  it('舊畫面與死碼已移除', () => {
    for (const f of ['src/components/GroupSelectionView.tsx', 'src/components/GroupDetailView.tsx', 'src/components/PatternPracticeSessionView.tsx', 'src/utils/autoReview.ts', 'src/utils/groupUnlock.ts']) {
      expect(existsSync(resolve(__dirname, '..', f))).toBe(false);
    }
    expect(read('src/components/LanguageModelDetailView.tsx')).not.toMatch(/MasteryMap|GroupSelectionView|maintenance|getMasteredCount/);
  });
});

// ── 審查第 1 輪補充（Codex、子代理）──
describe('審查第 1 輪補充', () => {
  it('勳章房改用活用度（BadgeRow.usage），不再讀 mastered', () => {
    const s = read('src/components/BadgeMode.tsx');
    expect(s).toMatch(/row\.usage/);
    expect(s).not.toMatch(/row\.mastered/);
  });
  it('造句存檔中鎖住重複送出、重試沿用同一個 id', () => {
    const s = read('src/components/LanguageModelPracticeView.tsx');
    expect(s).toMatch(/if \(savingRef\.current\) return;/);
    expect(s).toMatch(/idForSubmit\(trimmed\)/);
    expect(s).toMatch(/disabled=\{saving\}/);
  });
  it('今日複習與情境接話可以捲動', () => {
    expect(read('src/components/TodayReviewView.tsx')).toContain('overflow-y-auto');
    expect(read('src/components/SceneDialogueView.tsx')).toContain('overflow-y-auto');
  });
  it('句庫顯示句子用到的語組；情境接話結算列出新勳章', () => {
    expect(read('src/components/LanguageModelPracticeView.tsx')).toMatch(/s\.collocationText/);
    expect(read('src/components/SceneDialogueView.tsx')).toContain('這局拿到新勳章');
  });
  it('badgeRows 的下一個門檻與差多少', () => {
    const [r] = badgeRows([pat('a', 12, { appliedCount: 20 }) as any]);
    expect(r.next).toEqual({ tier: '熟練', target: 40 });
    expect(r.remaining).toBe(8);
  });
});
