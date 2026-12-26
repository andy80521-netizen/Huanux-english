import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// 第 ③b 批：畫面接線（畫面本身由擁有者在 iPhone 手動試用）
const read = (f: string) => readFileSync(resolve(__dirname, '..', f), 'utf8');
const view = read('src/components/SceneDialogueView.tsx');
const mode = read('src/components/LanguageModelMode.tsx');
const rec = read('src/utils/sceneRecorder.ts');

describe('情境接話畫面接線', () => {
  it('語言模型分頁多一個「情境接話」，既有分頁不變', () => {
    expect(mode).toContain("{ value: 'dialogue', label: '情境接話' }");
    expect(mode).toContain('今日複習');
    expect(mode).toContain('句型庫');
  });
  it('不使用舊色階 class', () => {
    expect(view).not.toMatch(/-(?:slate|indigo|red|purple|emerald|amber|green|orange|yellow)-(?:50|[1-9]00|850|950)(?![\w-])/);
  });
  it('轉文字不帶 reference（不把句型交給 Whisper）', () => {
    expect(view).toMatch(/transcribeRecordingDetailed\(new File\(\[blob\][^)]*\)\)\)\.text/);
    expect(view).not.toMatch(/transcribeRecordingDetailed\([^)]*reference/);
  });
  it('寫入用 REVAMP_START 當錨點；點擊開始時先解鎖播放與麥克風；整局 Wake Lock', () => {
    expect(view).toContain('recordPatternResults(results, turnId, REVAMP_START)');
    expect(view).toContain('SILENT_AUDIO');
    expect(view).toContain('mic.acquire()');
    expect(view).toContain("wakeLock.request('screen')");
  });
  it('錄音：收音逾時走方案 B、開口時限傳入、取消時先拿掉 onstop', () => {
    expect(rec).toContain('shouldContinueOnMicTimeout');
    expect(rec).not.toMatch(/for \(let i = 0; i < 10/);   // 不沿用再取樣 500ms
    expect(rec).toContain('preSpeechMs: req.preSpeechMs');
    expect(rec).toMatch(/recorder\.onstop = null;[\s\S]*recorder\.stop\(\)/);
  });
});
