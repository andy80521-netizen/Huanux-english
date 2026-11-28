// 語組改為造句時選用（docs/plans/review-auto-and-proverb.md ②）
import type { LanguagePattern, PatternExampleSentence } from '../types';

/** 一次造句檢查的結果，加上「這次檢查是針對哪個語組」（沒選語組＝null） */
export interface SentenceCheckForSave {
    natural: boolean;
    grammar: boolean;
    spelling: boolean;
    collocationUsed?: unknown;
    checkedCollocationId: string | null;
}

/**
 * 兩條存檔路徑（送出、示範例句加入）共用的判斷。
 * 選了語組時只有 AI 明確回 collocationUsed === true 才可存；
 * 換語組或取消選擇後，舊的檢查結果一律作廢（要重新檢查）。
 */
export function canSaveSentence(check: SentenceCheckForSave | null, selectedCollocationId: string | null): boolean {
    if (!check) return false;
    if (!(check.natural === true && check.grammar === true && check.spelling === true)) return false;
    if (check.checkedCollocationId !== selectedCollocationId) return false;
    if (selectedCollocationId === null) return true;
    return check.collocationUsed === true;
}

/** 目前選的語組 id：沒選一律是 null（不可混用 undefined，否則比較會出錯） */
export function collocationIdOf(selected: { id: string } | null | undefined): string | null {
    return selected?.id ?? null;
}

/** 語組不單獨造句；結構句型、片語、諺語可以 */
export function canComposeSentences(category: string): boolean {
    return category !== 'collocation';
}

type PatternLike = Pick<LanguagePattern, 'id' | 'category' | 'text'> & {
    meaningZh?: string;
    exampleSentences?: PatternExampleSentence[];
};

/** 語組庫搜尋：只列語組，英文或中文意思包含關鍵字（不分大小寫） */
export function filterCollocations<T extends PatternLike>(patterns: T[], query: string): T[] {
    const q = query.trim().toLowerCase();
    return patterns.filter(p => p.category === 'collocation' && (
        !q || p.text.toLowerCase().includes(q) || (p.meaningZh || '').toLowerCase().includes(q)
    ));
}

export interface CollocationUsage {
    patternId: string;
    patternText: string;
    sentenceId: string;
    sentenceText: string;
}

/** 這個語組被用在哪些已存的句子（跨句型；舊資料沒有欄位就略過） */
export function findCollocationUsages(patterns: PatternLike[], collocationId: string): CollocationUsage[] {
    const out: CollocationUsage[] = [];
    for (const p of patterns) {
        for (const s of p.exampleSentences || []) {
            if (s && s.checked && s.collocationId === collocationId) {
                out.push({ patternId: p.id, patternText: p.text, sentenceId: s.id, sentenceText: s.text });
            }
        }
    }
    return out;
}

/** 存句子時要加的欄位：沒選語組就不寫（舊格式不變） */
export function sentenceCollocationFields(selected: { id: string; text: string } | null): Pick<PatternExampleSentence, 'collocationId' | 'collocationText'> {
    return selected ? { collocationId: selected.id, collocationText: selected.text } : {};
}
