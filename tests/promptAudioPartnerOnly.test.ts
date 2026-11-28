import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// 擁有者 2026-11-28：語言模型練習／複習的「你想說的意思」（中文、英文）都不要播放音檔
// 英文題目的「你想表達」改成直接顯示；不再預先產生意思的語音；沒有「對方的話」時不顯示播放題目按鈕
const read = (f: string) => readFileSync(resolve(__dirname, '..', f), 'utf8');
const session = () => read('src/components/PatternPracticeSessionView.tsx');

/** 取出所有 prefetchSpeech( … ) 呼叫的參數文字 */
const prefetchCalls = (src: string) => {
  const out: string[] = [];
  let i = src.indexOf('prefetchSpeech(');
  while (i >= 0) {
    if (!src.slice(Math.max(0, i - 20), i).includes('function')) out.push(src.slice(i, src.indexOf(';', i)));
    i = src.indexOf('prefetchSpeech(', i + 1);
  }
  return out;
};

describe('題目語音只念「對方的話」', () => {
  it('朗讀內容不含 meaningZh／meaningEn', () => {
    const s = session();
    const line = s.slice(s.indexOf('const promptTexts'), s.indexOf('\n', s.indexOf('const promptTexts')));
    expect(line).toMatch(/partnerLineEn/);
    expect(line).toMatch(/partnerLineZh/);
    expect(line).not.toMatch(/meaningZh|meaningEn/);
  });

  it('預先產生語音不含意思（中文、英文），仍含對方的話與正確答案', () => {
    const files = ['src/components/PatternPracticeSessionView.tsx', 'src/components/TodayReviewView.tsx', 'src/services/practicePrompts.ts'];
    let total = 0;
    for (const f of files) {
      for (const call of prefetchCalls(read(f))) {
        total += 1;
        expect(call, f).not.toMatch(/meaningZh|meaningEn/);
        expect(call, f).toMatch(/partnerLineZh/);
        expect(call, f).toMatch(/partnerLineEn/);
      }
    }
    expect(total).toBe(4);
  });

  it('沒有「對方的話」可念時不顯示「播放題目」按鈕', () => {
    const s = session();
    expect(s).toMatch(/const hasPromptAudio = promptTexts\.some\(Boolean\)/);
    const btn = s.lastIndexOf('{!scored && (', s.indexOf('onClick={handleReplayPrompt}'));
    const block = s.slice(btn, s.indexOf('onClick={handleReplayPrompt}'));
    expect(block).toMatch(/hasPromptAudio && \(/);
  });
});

describe('英文題目：「你想表達」直接顯示，「對方說」維持先聽', () => {
  it('meaningEn 不在 showEnText 條件裡；partnerLineEn 仍要按「顯示文字」或評分後才顯示', () => {
    const s = session();
    const en = s.slice(s.indexOf("{cue && display.lang === 'en' && ("), s.indexOf('{cue && (display.pattern || showHint)'));
    const partnerAt = en.indexOf('{cue.partnerLineEn}');
    const meaningAt = en.indexOf('{cue.meaningEn}');
    const gateAt = en.indexOf('showEnText || scored ?');
    expect(gateAt).toBeGreaterThan(-1);
    expect(partnerAt).toBeGreaterThan(gateAt);
    // 「你想表達」在條件結束之後（不受 showEnText 影響）
    const gateEnd = en.indexOf(')}', partnerAt);
    expect(meaningAt).toBeGreaterThan(gateEnd);
    expect(en).toContain('你想表達');
    expect(en).not.toContain('先聽對方說的話和你想表達的意思');
  });
});
