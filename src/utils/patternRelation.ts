// 萃取存檔的關係判斷（前端；後端在 netlify/shared/patternRelation.ts 有同樣的「類別不同不算重複」規則）

/** 只比英文字母與數字，不分大小寫、標點與空白（netlify/shared/patternRelation.ts 有同一份，測試確認兩者輸出相同） */
export function sameNormalizedText(a: string, b: string): boolean {
    const norm = (s: string) => (s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    return norm(a) === norm(b);
}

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
