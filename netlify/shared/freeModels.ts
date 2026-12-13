// 集體萃取專用：只用免費金鑰呼叫模型（docs/plans/batch-extract.md，擁有者 2026-12-13 決定只用免費）
// 不可改用 aiKeys.ts 的品質模型呼叫：那些遇到 429 會改用付費金鑰
import { GoogleGenAI } from '@google/genai';

export const FREE_MODEL_IDS = ['groq', 'gemini-3.6-flash', 'gemma-4-31b-it'] as const;
export type FreeModelId = typeof FREE_MODEL_IDS[number];

const GROQ_MODEL = 'openai/gpt-oss-120b';

export type FreeCallError = { ok: false; kind: 'rateMinute' | 'rateDay' | 'timeout' | 'other'; retryAfterMs?: number; message: string };
export type FreeCallResult = { ok: true; text: string } | FreeCallError;

export interface FreeCallOptions {
    temperature: number;
    timeoutMs: number;
    reasoningEffort?: 'low' | 'medium';
    fetchImpl?: typeof fetch;
    /** 測試用：取代 Gemini SDK */
    geminiFactory?: (apiKey: string) => { models: { generateContent: (req: any) => Promise<{ text?: string }> } };
}

const secondsToMs = (s: string | null | undefined): number | undefined => {
    const n = Number(String(s ?? '').replace(/s$/, ''));
    return Number.isFinite(n) && n > 0 ? Math.round(n * 1000) : undefined;
};

/** Groq 錯誤：內容寫 TPD／RPD（或 per day）＝每日；TPM／RPM＝每分鐘；retry-after 是秒數 */
export function classifyGroqError(status: number, retryAfter: string | null, body: string): FreeCallError {
    const message = `Groq ${status}`;
    if (status !== 429) return { ok: false, kind: 'other', message };
    const retryAfterMs = secondsToMs(retryAfter);
    if (/\b(TPD|RPD)\b|per day/i.test(body)) return { ok: false, kind: 'rateDay', retryAfterMs, message };
    return { ok: false, kind: 'rateMinute', retryAfterMs, message };
}

/** Gemini 錯誤：錯誤內容的 quotaId 含 PerDay＝每日、PerMinute＝每分鐘；RetryInfo.retryDelay 例如 "27s" */
export function classifyGeminiError(err: any): FreeCallError {
    if (err?.name === 'AbortError' || (err?.status === undefined && /timeout|timed out|aborted/i.test(String(err?.message || '')))) {
        return { ok: false, kind: 'timeout', message: 'timeout' };
    }
    const status = Number(err?.status ?? err?.code ?? err?.error?.code);
    const raw = String(err?.message || '');
    const message = `Gemini ${Number.isFinite(status) ? status : '?'}`;
    const exhausted = status === 429 || /RESOURCE_EXHAUSTED/.test(raw);
    if (!exhausted) return { ok: false, kind: 'other', message };
    const delay = raw.match(/"retryDelay"\s*:\s*"([\d.]+)s"/);
    const retryAfterMs = delay ? secondsToMs(delay[1]) : undefined;
    if (/PerDay/i.test(raw)) return { ok: false, kind: 'rateDay', retryAfterMs, message };
    return { ok: false, kind: 'rateMinute', retryAfterMs, message };
}

async function callGroqFree(prompt: string, opts: FreeCallOptions): Promise<FreeCallResult> {
    const apiKey = process.env.GROQ_API_KEY;
    if (!apiKey) return { ok: false, kind: 'other', message: '尚未設定 GROQ_API_KEY' };
    const doFetch = opts.fetchImpl ?? fetch;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), opts.timeoutMs);
    try {
        const res = await doFetch('https://api.groq.com/openai/v1/chat/completions', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${apiKey}` },
            body: JSON.stringify({
                model: GROQ_MODEL,
                messages: [{ role: 'user', content: prompt }],
                temperature: opts.temperature,
                reasoning_effort: opts.reasoningEffort ?? 'low',
                max_completion_tokens: 4096,
            }),
            signal: controller.signal,
        });
        if (!res.ok) {
            const body = await res.text().catch(() => '');
            return classifyGroqError(res.status, res.headers.get('retry-after'), body);
        }
        const data: any = await res.json();
        const text = data?.choices?.[0]?.message?.content;
        if (typeof text !== 'string' || !text.trim()) return { ok: false, kind: 'other', message: 'Groq 沒有回傳內容' };
        return { ok: true, text };
    } catch (e: any) {
        if (e?.name === 'AbortError') return { ok: false, kind: 'timeout', message: 'timeout' };
        return { ok: false, kind: 'other', message: 'Groq 連線失敗' };
    } finally {
        clearTimeout(timer);
    }
}

async function callGeminiFree(model: string, prompt: string, opts: FreeCallOptions): Promise<FreeCallResult> {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) return { ok: false, kind: 'other', message: '尚未設定 GEMINI_API_KEY' };
    const client = opts.geminiFactory ? opts.geminiFactory(apiKey) : new GoogleGenAI({ apiKey });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(Object.assign(new Error('timeout'), { name: 'AbortError' })), opts.timeoutMs);
    });
    try {
        const response = await Promise.race([
            client.models.generateContent({ model, contents: prompt, config: { temperature: opts.temperature } }),
            timeout,
        ]);
        const text = response?.text || '';
        if (!text.trim()) return { ok: false, kind: 'other', message: 'Gemini 沒有回傳內容' };
        return { ok: true, text };
    } catch (e) {
        return classifyGeminiError(e);
    } finally {
        clearTimeout(timer);
    }
}

/** 只用免費金鑰呼叫一次；不重試、不換模型（排程與重試由集體萃取的處理池負責） */
export async function callFreeModel(model: FreeModelId, prompt: string, opts: FreeCallOptions): Promise<FreeCallResult> {
    if (model === 'groq') return callGroqFree(prompt, opts);
    return callGeminiFree(model, prompt, opts);
}
