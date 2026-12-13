// 集體萃取存檔時的去重篩選（docs/plans/batch-extract.md 第 6 節，O-12）
// 句型庫很大時，不把整個句型庫送進 classifyPatterns：只送「可能相關」的既有句型
// 原則：只可能漏掉「同義」，不可漏掉「重複」或「變體」（必收的不受名額限制，裝不下就拆成多次呼叫）

export interface ExistingLite { id: string; text: string; meaningZh: string; category?: string; primaryCategory?: string }
export interface CandidateLite { text: string; meaningZh: string; category?: string; primaryCategory?: string }

/** 分類每批約 10 句的候選（避免常見字擠掉個別句子的真匹配） */
export const CLASSIFY_SENTENCES_PER_BATCH = 10;
export const CLASSIFY_MAX_EXISTING = 300;
export const CLASSIFY_MAX_CHARS = 12_000;

/** 停用詞只限這些；about、out、up 這類有意義的字不算 */
export const STOP_WORDS = new Set(['a', 'an', 'the', 'be', 'is', 'are', 'was', 'were', 'to', 'of', 'in', 'on', 'for', 'and', 'or', 'that', 'this', 'it']);

/** 小寫、去掉 [...] 佔位與標點，拆成單字（保留撇號） */
export function normalizePatternWords(text: string): string[] {
    return String(text || '').toLowerCase()
        .replace(/\[[^\]]*\]/g, ' ')
        .replace(/[^a-z0-9'\s]/g, ' ')
        .split(/\s+/)
        .map(w => w.replace(/^'+|'+$/g, ''))
        .filter(Boolean);
}
const contentWords = (text: string) => normalizePatternWords(text).filter(w => !STOP_WORDS.has(w));
const functionSeq = (text: string) => normalizePatternWords(text).join(' ');

const isSubset = (a: string[], b: string[]) => a.length > 0 && a.every(w => b.includes(w));

/** 中文意思的「長詞」：連續 2 個以上的中文字切成二字組 */
const zhBigrams = (s: string) => {
    const out = new Set<string>();
    for (const run of String(s || '').match(/[一-鿿]{2,}/g) || []) {
        for (let i = 0; i + 1 < run.length; i++) out.add(run.slice(i, i + 2));
    }
    return out;
};

const sizeOf = (e: ExistingLite) => JSON.stringify({ id: e.id, text: e.text, meaningZh: e.meaningZh }).length + 1;

/**
 * 回傳每次 classifyPatterns 要帶的既有句型清單（至少一次；既有為空時回傳 [[]]，同批候選之間仍要去重）
 */
export function selectExistingForClassify(
    candidates: CandidateLite[],
    existing: ExistingLite[],
    opts: { maxCount?: number; maxChars?: number } = {},
): ExistingLite[][] {
    const maxCount = opts.maxCount ?? CLASSIFY_MAX_EXISTING;
    const maxChars = opts.maxChars ?? CLASSIFY_MAX_CHARS;
    if (existing.length === 0) return [[]];

    const cand = candidates.map(c => ({ cw: contentWords(c.text), seq: functionSeq(c.text), zh: zhBigrams(c.meaningZh), primary: c.primaryCategory || '' }));
    // 字的稀有程度（idf，用記憶體裡的句型庫計算）
    const df = new Map<string, number>();
    const exInfo = existing.map(e => {
        const cw = contentWords(e.text);
        for (const w of new Set(cw)) df.set(w, (df.get(w) || 0) + 1);
        return { e, cw, seq: functionSeq(e.text), zh: zhBigrams(e.meaningZh) };
    });
    const idf = (w: string) => Math.log(1 + existing.length / (df.get(w) || 1));

    const must: ExistingLite[] = [];
    const scored: { e: ExistingLite; score: number }[] = [];
    for (const x of exInfo) {
        let isMust = false;
        let score = 0;
        for (const c of cand) {
            if (c.seq && c.seq === x.seq) { isMust = true; break; }
            if (c.cw.length === 0 && x.cw.length === 0) {
                // 沒有內容字的結構句型：比對功能字序列
                if (c.seq && x.seq && (c.seq.includes(x.seq) || x.seq.includes(c.seq))) { isMust = true; break; }
                continue;
            }
            const shorter = c.cw.length <= x.cw.length ? c.cw : x.cw;
            const longer = shorter === c.cw ? x.cw : c.cw;
            if (isSubset(shorter, longer)) { isMust = true; break; }
            const shared = c.cw.filter(w => x.cw.includes(w));
            let s = shared.reduce((a, w) => a + idf(w), 0);
            let zhShared = 0;
            for (const g of c.zh) if (x.zh.has(g)) zhShared++;
            s += zhShared * 0.5;
            if (s > 0 && c.primary && x.e.primaryCategory === c.primary) s += 0.3;
            score = Math.max(score, s);
        }
        if (isMust) must.push(x.e);
        else if (score > 0) scored.push({ e: x.e, score });
    }
    scored.sort((a, b) => b.score - a.score);

    // 先把必收的依名額與字數裝進多次呼叫
    const calls: ExistingLite[][] = [];
    let cur: ExistingLite[] = [];
    let curChars = 2;
    const push = (e: ExistingLite) => {
        const sz = sizeOf(e);
        if (cur.length > 0 && (cur.length >= maxCount || curChars + sz > maxChars)) {
            calls.push(cur);
            cur = [];
            curChars = 2;
        }
        cur.push(e);
        curChars += sz;
    };
    for (const e of must) push(e);
    // 其餘只填進最後一次呼叫的剩餘空間（不另開呼叫）
    for (const { e } of scored) {
        const sz = sizeOf(e);
        if (cur.length >= maxCount || curChars + sz > maxChars) break;
        cur.push(e);
        curChars += sz;
    }
    calls.push(cur);
    return calls;
}
