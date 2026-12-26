import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// UI 改版 ③a 的守門：既有文案不能掉、新文案到位、不再用舊色階、共用元件接線不變
// 2026-11-07 擁有者同意：維持複習「N 句全對（即通過）」改為「N 句通過（即可）」（錯 1 個字以內算通過後，「全對」與實際判斷不符）
// 2026-10-31 擁有者同意：題型改為中文意思＋情境＋句型（docs/plans/practice-prompt-design.md），題型文案換成新文案

const read = (f: string) => readFileSync(resolve(__dirname, '..', f), 'utf8');

const FILES = {
  today: 'src/components/TodayReviewView.tsx',
  mode: 'src/components/LanguageModelMode.tsx',
} as const;
type Key = keyof typeof FILES;
const src = Object.fromEntries(Object.entries(FILES).map(([k, f]) => [k, read(f)])) as Record<Key, string>;
const app = read('src/App.tsx');

// 語言模型改版 ④（擁有者 2026-12-26 同意改寫，盤點 S-7）：今日複習改為到期句型清單＋情境接話；念出來練習與維持複習已移除
describe('今日複習與語言模型外框文案', () => {
  const must: Array<[Key, string[]]> = [
    ['today', ['今日複習', '今天到期', '開始情境接話', '接下來', '請先登入以檢視今日複習', '讀取句型失敗，請檢查網路後再試一次']],
    ['mode', ['今日複習', '情境接話', '句型庫']],
  ];
  for (const [key, words] of must) {
    for (const w of words) {
      it(`${FILES[key]} 含「${w}」`, () => {
        expect(src[key]).toContain(w);
      });
    }
  }
  it('今日複習不再出現維持複習與分組', () => {
    for (const w of ['維持複習', '待練組別', '本組練習完成', '熟練度']) expect(src.today).not.toContain(w);
  });
});

describe('本 PR 的元件不再使用舊色階 class', () => {
  const banned = /-(?:slate|indigo|red|purple|emerald|amber|green|orange|yellow)-(?:50|[1-9]00|850|950)(?![\w-])/g;
  for (const [key, file] of Object.entries(FILES) as Array<[Key, string]>) {
    it(file, () => {
      const hits = src[key].match(banned) ?? [];
      expect(hits, `仍使用：${[...new Set(hits)].join(', ')}`).toEqual([]);
    });
  }
});

describe('版面', () => {
  // ③b（PR #14）已拿掉 ③a 的暫時寬度；擁有者 2026-10-27 同意把這條改成新狀態
  it('語言模型外框用 SegmentedControl；③b 已拿掉 max-w-3xl 暫時寬度', () => {
    expect(src.mode).toContain('SegmentedControl');
    expect(src.mode).not.toContain('max-w-3xl');
  });
  // ④（PR #16）拿掉 WIDE_TABS、四個分頁都用 1200px；擁有者 2026-10-27 同意把這條改成新狀態
  it('App：語言模型分頁桌機寬度 1200px（四個分頁一律 1200px）', () => {
    expect(app).toContain('lg:max-w-[1200px]');
    expect(app).not.toContain('WIDE_TABS');
    expect(app).not.toContain('lg:max-w-3xl');
  });
  it('今日複習的句型清單不是可點的 div', () => {
    expect(src.today).not.toMatch(/<div[^>]*onClick/);
  });
});

