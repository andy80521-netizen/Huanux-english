// 萃取存檔的關係判斷（前端）；文字比對與後端共用 netlify/shared/patternRelation.ts

import { sameNormalizedText } from '../../netlify/shared/patternRelation';

/** 類別不同、而且文字不同（例如諺語與它裡面的片語）：不可視為重複 */
export function isDifferentCategoryItem(a: { text: string; category?: string }, b: { text: string; category?: string }): boolean {
    return !!a.category && !!b.category && a.category !== b.category && !sameNormalizedText(a.text, b.text);
}

/**
 * 重新萃取同一句時，對到「來源就是這一句」的既有句型的變體，原本一律當作重複（避免同一句產生重疊的句型）；
 * 但類別不同、文字不同時保留變體，兩個都留（PR #58 審查，Codex）
 */
export function shouldTreatSameSourceVariantAsDuplicate(
    candidate: { text: string; category?: string },
    target: { text: string; category?: string },
    fromSameSentence: boolean
): boolean {
    return fromSameSentence && !isDifferentCategoryItem(candidate, target);
}
