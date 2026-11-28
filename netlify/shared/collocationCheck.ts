// 造句檢查多傳語組（docs/plans/review-auto-and-proverb.md ②）

const MAX_COLLOCATION_LENGTH = 100;

/** 前端傳來的語組文字：去頭尾空白後 1～100 字元才算有傳；其他一律當作沒傳 */
export function normalizeCollocationText(raw: unknown): string | undefined {
    if (typeof raw !== 'string') return undefined;
    const t = raw.trim();
    if (t.length < 1 || t.length > MAX_COLLOCATION_LENGTH) return undefined;
    return t;
}

/** AI 回應中的語組判斷：沒傳語組不回欄位；有傳時只有布林值 true 才算用到 */
export function normalizeCollocationResult(parsed: any, collocationText: string | undefined): { collocationUsed?: boolean; collocationComment?: string } {
    if (!collocationText) return {};
    const used = parsed?.collocationUsed === true;
    const comment = typeof parsed?.collocationComment === 'string' ? parsed.collocationComment.trim().slice(0, 500) : '';
    return { collocationUsed: used, ...(comment ? { collocationComment: comment } : {}) };
}

/**
 * 造句時選了語組：接在原本的造句檢查提示詞後面（沒選語組時不加，原本的提示詞完全不變）
 */
export function buildCollocationCheckAddon(collocationText: string): string {
    return `

另外，使用者指定這句話也要用到語組：${collocationText}
- 檢查句子有沒有真的用到這個語組，而且用法正確（可以依文法變化，例如 make → made／making，也可以在中間加修飾字）
- 只是出現其中一個字、或搭配用錯，都算沒有用到
- collocationUsed：有用到且用對給 true，否則給 false
- collocationComment：用中文一句話說明語組用得如何；沒用到或用錯時說明原因
- 提供 suggestedRevision 時，必須同時保留目標句型/片語和這個語組
- 上面的 JSON 一定要再加上 "collocationUsed" 與 "collocationComment" 兩個欄位`;
}
