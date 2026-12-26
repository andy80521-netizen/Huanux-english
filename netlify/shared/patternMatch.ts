// 句型固定字比對（語言模型改版 docs/plans/lm-revamp.md D「固定字比對」）
// 前後端共用（前端由 src/utils/patternMatch.ts 轉出）：判定候選、AI 判定的 evidence 驗證、對方說防洩漏
// 純函式、不可用 Node 專屬 API

export type PatternMatch = 'full' | 'partial' | 'proverb' | 'none';

// 佔位詞（沿用萃取提示詞的佔位慣例 prompts.ts）
// 只用規劃列出的佔位詞；time、place、person、number 等是真正的英文字，要佔位必須寫在方括號裡（審查 🔴）
const PLACEHOLDERS = new Set([
    'sb', 'sth', 'someone', 'something', 'somebody', "sb's", "one's", "someone's", "somebody's", 'oneself',
    'v', 'v-ing', 'ving', '§', '…',
]);
const PLACEHOLDER_OBJECTS = new Set(['sb', 'sth', 'someone', 'something', 'somebody']);
const THING_OBJECTS = new Set(['sth', 'something']);
// 固定字之間可以插入的字（最多 2 個）；其他插入字代表不是這個句型（how did you come ≠ how come）
const INSERTABLE = new Set(['really', 'just', 'always', 'never', 'also', 'still', 'actually', 'totally', 'definitely',
    'probably', 'pretty', 'quite', 'so', 'very', 'not', 'even', 'ever', 'only', 'already', 'usually']);

const BE = new Set(['be', 'am', 'is', 'are', 'was', 'were', 'been', 'being']);
const HAVE = new Set(['have', 'has', 'had', 'having']);
const DO = new Set(['do', 'does', 'did', 'done', 'doing']);

// 不是「實詞」的固定字（be／have／do 以原形 be、have、do 表示）
const FUNCTION_WORDS = new Set([
    'to', 'that', 'the', 'a', 'an', 'of', 'in', 'on', 'at', 'for', 'with', 'by', 'from', 'as', 'and', 'or', 'but',
    'if', 'so', 'than', 'then', 'it', 'i', 'you', 'he', 'she', 'we', 'they', 'me', 'him', 'her', 'us', 'them',
    'my', 'your', 'his', 'its', 'our', 'their', 'this', 'these', 'those', 'there', 'not', 'no', 'be', 'have', 'do',
    'will', 'would', 'can', 'could', 'should', 'may', 'might', 'must', 'shall', 'what', 'who', 'which', 'when',
    'where', 'how', 'why', 'up', 'out', 'off', 'into', 'about', 'one', 'all', 'just', 'very', 'too',
]);

// 不規則動詞：各形式 → 原形
const IRREGULAR: Record<string, string> = {};
[
    'arise arose arisen', 'awake awoke awoken', 'bear bore borne', 'beat beat beaten', 'become became become',
    'begin began begun', 'bend bent bent', 'bet bet bet', 'bite bit bitten', 'bleed bled bled', 'blow blew blown',
    'break broke broken', 'bring brought brought', 'build built built', 'burn burnt burnt', 'buy bought bought',
    'catch caught caught', 'choose chose chosen', 'come came come', 'cost cost cost', 'cut cut cut', 'deal dealt dealt',
    'dig dug dug', 'draw drew drawn', 'dream dreamt dreamt', 'drink drank drunk', 'drive drove driven', 'eat ate eaten',
    'fall fell fallen', 'feed fed fed', 'feel felt felt', 'fight fought fought', 'find found found', 'fly flew flown',
    'forget forgot forgotten', 'forgive forgave forgiven', 'freeze froze frozen', 'get got gotten', 'give gave given',
    'go went gone', 'grow grew grown', 'hang hung hung', 'hear heard heard', 'hide hid hidden', 'hit hit hit',
    'hold held held', 'hurt hurt hurt', 'keep kept kept', 'know knew known', 'lay laid laid', 'lead led led',
    'leave left left', 'lend lent lent', 'let let let', 'lie lay lain', 'light lit lit', 'lose lost lost',
    'make made made', 'mean meant meant', 'meet met met', 'pay paid paid', 'put put put', 'quit quit quit',
    'read read read', 'ride rode ridden', 'ring rang rung', 'rise rose risen', 'run ran run', 'say said said',
    'see saw seen', 'seek sought sought', 'sell sold sold', 'send sent sent', 'set set set', 'shake shook shaken',
    'shine shone shone', 'shoot shot shot', 'show showed shown', 'shut shut shut', 'sing sang sung', 'sink sank sunk',
    'sit sat sat', 'sleep slept slept', 'slide slid slid', 'speak spoke spoken', 'spend spent spent', 'spin spun spun',
    'split split split', 'spread spread spread', 'stand stood stood', 'steal stole stolen', 'stick stuck stuck',
    'sting stung stung', 'strike struck struck', 'swear swore sworn', 'sweep swept swept', 'swim swam swum',
    'swing swung swung', 'take took taken', 'teach taught taught', 'tear tore torn', 'tell told told',
    'think thought thought', 'throw threw thrown', 'understand understood understood', 'wake woke woken',
    'wear wore worn', 'win won won', 'write wrote written', 'wind wound wound', 'withdraw withdrew withdrawn',
].forEach(line => {
    const [base, ...forms] = line.split(' ');
    for (const f of forms) if (!IRREGULAR[f]) IRREGULAR[f] = base;
});

const isVowel = (c: string) => 'aeiou'.includes(c);

/** 一個字可能的原形（含自己） */
function lemmas(word: string): Set<string> {
    const w = word.toLowerCase();
    if (BE.has(w)) return new Set(['be']);
    if (HAVE.has(w)) return new Set(['have']);
    if (DO.has(w)) return new Set(['do']);
    const out = new Set<string>([w]);
    if (IRREGULAR[w]) out.add(IRREGULAR[w]);   // 不規則表確認的原形一定保留（went → go）
    // 猜測的詞幹：太短或剛好是功能字的不算（used→us、noted→not、ones→on、evening→even；審查 🟠）
    const guesses = new Set<string>();
    if (w.length >= 4) {
        if (w.endsWith('ies') || w.endsWith('ied')) guesses.add(w.slice(0, -3) + 'y');
        if (w.endsWith('es')) guesses.add(w.slice(0, -2));
        if (w.endsWith('s') && !w.endsWith('ss')) guesses.add(w.slice(0, -1));
        if (w.endsWith('ed')) {
            const stem = w.slice(0, -2);
            guesses.add(stem); guesses.add(w.slice(0, -1));
            if (stem.length >= 3 && stem[stem.length - 1] === stem[stem.length - 2] && !isVowel(stem[stem.length - 1])) guesses.add(stem.slice(0, -1));
        }
        if (w.endsWith('ing') && w.length >= 5) {
            const stem = w.slice(0, -3);
            guesses.add(stem); guesses.add(stem + 'e');
            if (stem.length >= 3 && stem[stem.length - 1] === stem[stem.length - 2] && !isVowel(stem[stem.length - 1])) guesses.add(stem.slice(0, -1));
            if (stem.endsWith('y')) guesses.add(stem.slice(0, -1) + 'ie');
        }
    }
    for (const g of guesses) {
        if (g.length < 3 || FUNCTION_WORDS.has(g) || STEM_BLOCK.has(g)) continue;
        out.add(g);
        if (IRREGULAR[g]) out.add(IRREGULAR[g]);
    }
    return out;
}
const STEM_BLOCK = new Set(['even', 'thin', 'ear', 'bee', 'tim']);

/** 一個位置可能是哪些字（縮寫 's 同時是 is 與 has；'d 是 would 或 had） */
type Slot = string[];

function expandWord(raw: string, next?: string): Slot[] {
    const w = raw.replace(/^'+|'+$/g, '');
    if (!w) return [];
    const special: Record<string, Slot[]> = {
        "won't": [['will'], ['not']], "can't": [['can'], ['not']], "cannot": [['can'], ['not']], "shan't": [['shall'], ['not']],
        "ain't": [['am', 'is', 'are'], ['not']], "let's": [['let'], ['us']],
    };
    if (special[w]) return special[w];
    let m: RegExpMatchArray | null;
    if ((m = w.match(/^(.+)n't$/))) return [[m[1]], ['not']];
    if ((m = w.match(/^(.+)'re$/))) return [[m[1]], ['are']];
    if ((m = w.match(/^(.+)'ve$/))) return [[m[1]], ['have']];
    if ((m = w.match(/^(.+)'ll$/))) return [[m[1]], ['will']];
    if ((m = w.match(/^(.+)'d$/))) return [[m[1]], ['would', 'had']];
    if ((m = w.match(/^(.+)'m$/))) return [[m[1]], ['am']];
    if ((m = w.match(/^(.+)'s$/))) return [[m[1]], next === undefined || isParticiple(next) ? ['is', 'has'] : ['is']];
    return [[w]];
}

/** 's 後面接過去分詞才可能是 has（it's been、she's got）；否則是 is 或所有格（Tom's going、It's nice） */
function isParticiple(word: string): boolean {
    const w = word.replace(/'.*$/, '');
    if (w === 'been' || w === 'got' || w === 'had' || w === 'done' || w === 'gone') return true;
    if (Object.keys(IRREGULAR).includes(w) && IRREGULAR[w] !== w) return true;
    return /ed$/.test(w) && w.length >= 4;
}

function rawTokens(text: string): string[] {
    return String(text || '')
        .toLowerCase()
        .replace(/[’‘`]/g, "'")
        .replace(/\[[^\]]*\]/g, ' § ')          // 方括號整段是佔位
        .replace(/\([^)]*\)/g, ' ')             // 圓括號是選填，不算固定字
        .replace(/\.\.\.|…/g, ' … ')
        .replace(/\+/g, ' ')
        .replace(/[^a-z0-9'§…\-\/\s]/g, ' ')
        .split(/\s+/)
        .map(t => t.replace(/^-+|-+$/g, ''))
        .filter(Boolean);
}

/** 逐字稿的一個位置：可能的原形集合＋原字（判斷能不能當插入字） */
interface USlot { lemmas: Set<string>; word: string }

/** 逐字稿 → 每個位置的可能原形集合 */
function utteranceSlots(text: string): USlot[] {
    const slots: USlot[] = [];
    const toks = rawTokens(text);
    for (let i = 0; i < toks.length; i++) {
        for (const part of toks[i].split('/')) {
            // 's 要看後面第一個不是副詞的字（she's already got → has）
            let k = i + 1;
            while (k < toks.length && INSERTABLE.has(toks[k])) k++;
            for (const slot of expandWord(part, k < toks.length ? toks[k] : '')) {
                const s = new Set<string>();
                slot.forEach(w => lemmas(w).forEach(l => s.add(l)));
                slots.push({ lemmas: s, word: slot[0] });
            }
        }
    }
    return slots;
}

interface PatternWord { lemmas: Set<string>; content: boolean; gapBefore: boolean }

/** 句型 → 固定字（依序）；佔位詞與動詞位置的 do／doing 不算；gapBefore＝前面有佔位，可以隔任意字 */
export function patternTokens(patternText: string): { fixed: PatternWord[]; content: PatternWord[] } {
    const toks = rawTokens(patternText);
    const fixed: PatternWord[] = [];
    let gap = false;
    toks.forEach((t, i) => {
        if (PLACEHOLDERS.has(t)) { gap = true; return; }
        if (t === 'do' || t === 'doing') {
            const prev = toks[i - 1];
            const next = toks[i + 1];
            const fixedPhrase = next === 'with';                    // have to do with、do with 的 do 是固定字
            const verbSlot = prev === 'to' || (prev && PLACEHOLDER_OBJECTS.has(prev)) || next === undefined || (next && THING_OBJECTS.has(next));
            if (!fixedPhrase && i > 0 && verbSlot) { gap = true; return; }
        }
        // 斜線＝替代字：a/b 任一個都算
        const alts = t.split('/').filter(Boolean);
        if (alts.length > 1) {
            const s = new Set<string>();
            alts.forEach(a => expandWord(a).flat().forEach(w => lemmas(w).forEach(l => s.add(l))));
            fixed.push({ lemmas: s, content: ![...s].every(x => FUNCTION_WORDS.has(x)), gapBefore: gap });
            gap = false;
            return;
        }
        for (const slot of expandWord(t)) {
            const s = new Set<string>();
            slot.forEach(w => lemmas(w).forEach(l => s.add(l)));
            const isFunction = slot.some(w => FUNCTION_WORDS.has(w)) || [...s].some(x => x === 'be' || x === 'have' || x === 'do');
            fixed.push({ lemmas: s, content: !isFunction, gapBefore: gap });
            gap = false;
        }
    });
    return { fixed, content: fixed.filter(f => f.content) };
}

const overlaps = (a: Set<string>, b: Set<string>) => { for (const x of a) if (b.has(x)) return true; return false; };
const MAX_INSERTED = 2;

/** 固定字依序出現；沒有佔位隔開的相鄰固定字之間只能插入最多 2 個副詞類的字 */
function fixedInOrder(words: PatternWord[], slots: USlot[]): boolean {
    const memo = new Map<string, boolean>();
    const go = (i: number, from: number, prevAt: number): boolean => {
        if (i === words.length) return true;
        const key = `${i}:${from}:${prevAt}`;
        const hit = memo.get(key);
        if (hit !== undefined) return hit;
        let ok = false;
        for (let k = from; k < slots.length && !ok; k++) {
            if (i > 0 && !words[i].gapBefore) {
                const between = slots.slice(prevAt + 1, k);
                if (between.length > MAX_INSERTED || !between.every(b => INSERTABLE.has(b.word))) break;
            }
            if (overlaps(words[i].lemmas, slots[k].lemmas)) ok = go(i + 1, k + 1, k);
        }
        memo.set(key, ok);
        return ok;
    };
    return go(0, 0, -1);
}

/** 實詞依序出現（不限字距；諺語前半句用） */
function looseInOrder(words: PatternWord[], slots: USlot[]): boolean {
    let j = 0;
    for (const w of words) {
        while (j < slots.length && !overlaps(w.lemmas, slots[j].lemmas)) j++;
        if (j >= slots.length) return false;
        j++;
    }
    return true;
}

const presentCount = (words: PatternWord[], slots: USlot[]) => words.filter(w => slots.some(s => overlaps(w.lemmas, s.lemmas))).length;

/**
 * full：固定字依序全部出現（相鄰固定字之間最多插入 2 個副詞類的字）；proverb：諺語實詞 ≥ 60% 或依序說出前半句的實詞；
 * partial：實詞出現一半以上（實詞少於 3 個的句型、諺語沒有 partial）；none：其他
 */
export function matchPattern(patternText: string, utterance: string, category?: string): PatternMatch {
    const { fixed, content } = patternTokens(patternText);
    if (fixed.length === 0) return 'none';
    const slots = utteranceSlots(utterance);
    if (slots.length === 0) return 'none';
    if (fixedInOrder(fixed, slots)) return 'full';
    const n = content.length;
    if (n === 0) return 'none';
    const present = presentCount(content, slots);
    if (category === 'proverb') {
        if (present / n >= 0.6) return 'proverb';
        const half = Math.ceil(n / 2);
        if (n >= 3 && half >= 2 && looseInOrder(content.slice(0, half), slots)) return 'proverb';
        return 'none';   // 諺語的寬鬆路是 proverb，不另外有 partial
    }
    if (n >= 3 && present / n >= 0.5) return 'partial';
    return 'none';
}

/** 比對用的正規化：小寫、去標點（保留撇號）、合併空白 */
export function normalizeForEvidence(s: string): string {
    return String(s || '').toLowerCase().replace(/[’‘`]/g, "'").replace(/[^a-z0-9'\s]/g, ' ').replace(/\s+/g, ' ').trim();
}

/** evidence 是否真的出現在逐字稿裡（整字比對） */
export function containsEvidence(transcript: string, evidence: string): boolean {
    const e = normalizeForEvidence(evidence);
    if (!e) return false;
    return ` ${normalizeForEvidence(transcript)} `.includes(` ${e} `);
}
