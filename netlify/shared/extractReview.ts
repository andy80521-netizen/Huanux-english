// 萃取審核與示範例句的整理（集體萃取用；docs/plans/batch-extract.md O-13、O-17）
// 與 netlify/functions/ai-text.ts 的 reviewExtraction／regenerateSeeds 分支、src/services/gemini.ts 的合併「行為相同」
// （ai-text 不改，因為舊測試以正規表示式釘住它的寫法；一致性由 tests/batchExtractPieces.test.ts 以同一份輸入比對）
import { isAcceptablePatternText } from './extractNormalize';

export interface ReviewCandidate { category: string; text: string }
export type ReviewResult =
    | { index: number; action: 'keep' }
    | { index: number; action: 'drop'; reason: string }
    | { index: number; action: 'fix'; text: string; reason: string };

/** 同 ai-text reviewExtraction：每個候選都要有結果；AI 沒回的一律保留；修正後的寫法也要通過品質把關，否則刪除 */
export function applyReviewResults(candidates: ReviewCandidate[], parsed: any): ReviewResult[] {
    const raw: any[] = Array.isArray(parsed?.results) ? parsed.results : [];
    return candidates.map((c, i): ReviewResult => {
        const r = raw.find((x: any) => x && x.index === i);
        const reason = String(r?.reason || '').trim().slice(0, 200);
        if (r?.action === 'drop') return { index: i, action: 'drop', reason };
        if (r?.action === 'fix' && typeof r.text === 'string' && r.text.trim()) {
            const fixed = r.text.trim().slice(0, 300);
            if (fixed === c.text) return { index: i, action: 'keep' };
            return isAcceptablePatternText(c.category, fixed)
                ? { index: i, action: 'fix', text: fixed, reason }
                : { index: i, action: 'drop', reason: reason || '修正後的寫法仍不合格' };
        }
        return { index: i, action: 'keep' };
    });
}

/** 同 gemini.ts extractPatternsFromSentence 的合併：drop 拿掉、fix 且有 text 才換字並保留其他欄位、其餘保留 */
export function mergeReviewedPatterns<P extends { text: string }>(patterns: P[], results: ReviewResult[]): { patterns: P[]; dropped: number; fixed: number } {
    let dropped = 0;
    let fixed = 0;
    const out = patterns.flatMap((p, i) => {
        const res = results.find(x => x.index === i);
        if (res?.action === 'drop') { dropped++; return []; }
        if (res?.action === 'fix' && res.text) { fixed++; return [{ ...p, text: res.text }]; }
        return [p];
    });
    return { patterns: out, dropped, fixed };
}

/** 同 ai-text regenerateSeeds：必須是陣列；留下 en、zh 都不是空白的項目並去頭尾空白；少於 3 句丟錯 */
export function filterSeedExamples(parsed: any): { en: string; zh: string }[] {
    if (!Array.isArray(parsed)) throw new Error('產生的例句格式不正確，請再試一次');
    const valid = parsed
        .filter((item: any) => item && typeof item.en === 'string' && typeof item.zh === 'string' && item.en.trim() !== '' && item.zh.trim() !== '')
        .map((item: any) => ({ en: item.en.trim(), zh: item.zh.trim() }));
    if (valid.length < 3) throw new Error('產生的例句格式不正確，請再試一次');
    return valid;
}
