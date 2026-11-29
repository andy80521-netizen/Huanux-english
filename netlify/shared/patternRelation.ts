// 萃取存檔前與句型庫比對：依類別修正 AI 的「重複」判斷（擁有者 2026-11-29）
// 類別不同、而且文字不同（例如諺語 The early bird catches the worm 與片語 an early bird）不可算重複：
// 對既有句型改成 variant（兩個都留、互相標相關），候選之間改成 new。文字相同（只差大小寫、標點）仍算重複。

export type Relation = { index: number; relation: string; matchId?: string; matchCandidateIndex?: number };
type Item = { text: string; category?: string };

/** 只比英文字母與數字，不分大小寫、標點與空白 */
export function sameNormalizedText(a: string, b: string): boolean {
    const norm = (s: string) => (s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    return norm(a) === norm(b);
}

const conflicts = (a: Item | undefined, b: Item | undefined) =>
    !!a && !!b && !!a.category && !!b.category && a.category !== b.category && !sameNormalizedText(a.text, b.text);

export function enforceCategoryRelations<R extends Relation>(
    results: R[],
    candidates: Item[],
    existing: Array<Item & { id: string }>
): Relation[] {
    const byId = new Map(existing.map(e => [e.id, e]));
    return results.map(r => {
        if (r.relation !== 'duplicate') return r;
        const c = candidates[r.index];
        if (r.matchId !== undefined) {
            return conflicts(c, byId.get(r.matchId)) ? { index: r.index, relation: 'variant', matchId: r.matchId } : r;
        }
        if (r.matchCandidateIndex !== undefined) {
            return conflicts(c, candidates[r.matchCandidateIndex]) ? { index: r.index, relation: 'new' } : r;
        }
        return r;
    });
}
