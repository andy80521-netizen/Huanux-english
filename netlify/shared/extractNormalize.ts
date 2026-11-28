// 萃取結果整理與品質把關（從 netlify/functions/ai-text.ts 搬出，方便測試）
// 2026-11-28 新增第四類「諺語」proverb（docs/plans/review-auto-and-proverb.md ①）
import { normalizePrimaryCategories } from './prompts';

/** 萃取的四種類別（只收精確的英文值） */
export const PATTERN_CATEGORIES: readonly string[] = ['structural', 'phrase', 'collocation', 'proverb'];
/** 諺語是完整句子：用英文單字數限制長度，不套用固定字與空格規則 */
export const PROVERB_MIN_WORDS = 3;
export const PROVERB_MAX_WORDS = 25;

const FUNCTION_WORDS = new Set([
    'the', 'a', 'an', 'is', 'are', 'was', 'were', 'be', 'been', 'am', 'to', 'in', 'on', 'at', 'of', 'for', 'and', 'or',
    'it', 'its', "it's", 'this', 'that', 'these', 'those', 'has', 'have', 'had', 'do', 'does', 'did', 'will', 'can',
    'with', 'by', 'from', 'as', 'there'
]);

// 萃取品質把關：空格太多、或拿掉空格後只剩基本文法字的項目不採用
export function isAcceptablePatternText(category: string, text: string): boolean {
    if (category === 'proverb') {
        if (/\[[^\]]*\]/.test(text)) return false;   // 諺語是公認的完整說法，不挖空
        const words = text.match(/[A-Za-z][A-Za-z'’-]*/g) || [];
        return words.length >= PROVERB_MIN_WORDS && words.length <= PROVERB_MAX_WORDS;
    }
    const slots = text.match(/\[[^\]]+\]/g) || [];
    const fixedWords = (text.replace(/\[[^\]]+\]/g, ' ').toLowerCase().match(/[a-z']+/g) || []);
    const contentWords = fixedWords.filter(w => !FUNCTION_WORDS.has(w));
    if (contentWords.length === 0) return false;
    if (fixedWords.length > 6) return false;                                   // 固定字太多＝照抄原句片段
    if (category === 'structural' && slots.length > 3) return false;
    if (category !== 'structural' && slots.length > 2) return false;
    return true;
}

// 萃取結果整理：只保留格式正確、通過品質把關的項目，最多 max 個；沒有值得萃取的句型時回傳空陣列
export function normalizeExtractedPatterns(parsed: any, max: number): any[] {
    if (!Array.isArray(parsed)) {
        throw new Error('回傳格式不是陣列');
    }
    const strList = (v: any, maxLen: number) => (Array.isArray(v) ? v : [])
        .filter((x: any) => typeof x === 'string' && x.trim())
        .map((x: string) => x.trim().slice(0, maxLen));
    const items = parsed
        .filter((p: any) => p && PATTERN_CATEGORIES.includes(p.category) && typeof p.text === 'string' && p.text.trim())
        .filter((p: any) => typeof p.learningPoint === 'string' && p.learningPoint.trim())
        .filter((p: any) => isAcceptablePatternText(p.category, p.text.trim()))
        .slice(0, max)
        .map((p: any) => ({
            category: p.category,
            text: p.text.trim().slice(0, 300),
            meaningZh: String(p.meaningZh || '').trim().slice(0, 500),
            learningPoint: p.learningPoint.trim().slice(0, 300),
            usageContext: String(p.usageContext || '').trim().slice(0, 1000),
            primaryCategory: p.primaryCategory,
            situationTags: strList(p.situationTags, 30).slice(0, 8),
            seedExamples: (Array.isArray(p.seedExamples) ? p.seedExamples : [])
                .filter((e: any) => e && typeof e.en === 'string' && e.en.trim() && typeof e.zh === 'string')
                .map((e: any) => ({ en: e.en.trim().slice(0, 500), zh: e.zh.trim().slice(0, 500) }))
                .slice(0, 10)
        }));
    return normalizePrimaryCategories(items);
}
