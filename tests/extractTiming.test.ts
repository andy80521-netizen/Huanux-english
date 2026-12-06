import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// 擁有者 2026-12-06（小級）：①萃取畫面顯示花了幾秒與用了哪個模型；③萃取時 Groq 最多等 10 秒（原本 20 秒）
const read = (f: string) => readFileSync(resolve(__dirname, '..', f), 'utf8');

describe('顯示文字', () => {
  it('模型名稱轉成好讀的寫法', async () => {
    const { modelLabel } = (await import('../src/utils/extractTiming')) as any;
    expect(modelLabel('groq')).toBe('Groq');
    expect(modelLabel('gemini-3.6-flash')).toBe('Gemini 3.6 Flash');
    expect(modelLabel('gemini-3.1-flash-lite')).toBe('Gemini 3.1 Flash Lite');
    expect(modelLabel('gemma-4-31b-it')).toBe('Gemma 4 31b it');
    expect(modelLabel('')).toBe('未知模型');
  });
  it('萃取＋審核：秒數取到小數點一位；Groq 失敗改用其他模型時標出來', async () => {
    const { formatExtractTiming } = (await import('../src/utils/extractTiming')) as any;
    expect(formatExtractTiming([
      { step: '萃取', ms: 6240, model: 'groq', groqFailed: false },
      { step: '審核', ms: 3100, model: 'gemini-3.6-flash', groqFailed: true },
    ])).toBe('花費：萃取 6.2 秒（Groq）・審核 3.1 秒（Groq 失敗 → Gemini 3.6 Flash）');
    expect(formatExtractTiming([{ step: '萃取', ms: 980, model: 'gemini-3.6-flash' }])).toBe('花費：萃取 1.0 秒（Gemini 3.6 Flash）');
    expect(formatExtractTiming([])).toBe('');
  });
});

describe('後端', () => {
  it('萃取用的 Groq 等待時間 10 秒；其他工作維持 20 秒', async () => {
    const k = read('netlify/shared/aiKeys.ts');
    expect(k).toMatch(/export const EXTRACT_GROQ_TIMEOUT_MS = 10000/);
    expect(k).toMatch(/const GROQ_TIMEOUT_MS = 20000/);
    expect(k).toMatch(/export async function callQualityTextMeta\(/);
  });
  it('單句萃取、審核用 10 秒並回傳 meta；整段萃取也回傳 meta', () => {
    const s = read('netlify/functions/ai-text.ts');
    expect((s.match(/callQualityTextMeta\(task, prompt, [^)]*EXTRACT_GROQ_TIMEOUT_MS/g) || []).length).toBe(2);
    expect((s.match(/meta: \{ model: /g) || []).length).toBeGreaterThanOrEqual(3);
  });
});

describe('前端', () => {
  it('單句萃取回傳各步驟花費，教材詳情的預覽與訊息顯示', () => {
    const g = read('src/services/gemini.ts');
    expect(g).toMatch(/timing: ExtractStepTiming\[\]/);
    const d = read('src/components/MaterialDetailView.tsx');
    expect(d).toMatch(/formatExtractTiming\(timing\)/);
  });
  it('整段萃取的預覽也顯示花費', () => {
    const m = read('src/components/MaterialImportMode.tsx');
    expect(m).toMatch(/formatExtractTiming\(/);
    expect(m).toMatch(/note=\{textExtractPreview\.note\}/);
  });
});
