// 萃取畫面顯示「花了幾秒、用了哪個模型」（擁有者 2026-12-06：先量測，再決定怎麼加快）

export interface ExtractStepTiming {
    /** 步驟名稱：萃取、審核 */
    step: string;
    /** 使用者實際等待的毫秒數（前端量，含網路） */
    ms: number;
    /** 後端回報的模型：groq 或 Gemini／Gemma 的模型 id */
    model: string;
    /** Groq 逾時或失敗後改用其他模型 */
    groqFailed?: boolean;
}

/** gemini-3.6-flash → Gemini 3.6 Flash；groq → Groq */
export function modelLabel(model: string): string {
    if (!model) return '未知模型';
    if (model === 'groq') return 'Groq';
    return model
        .split('-')
        .map((w, i) => (i === 0 || /^[a-z]/.test(w) && ['flash', 'lite', 'pro'].includes(w) ? w.charAt(0).toUpperCase() + w.slice(1) : w))
        .join(' ');
}

export function formatExtractTiming(steps: ExtractStepTiming[]): string {
    if (steps.length === 0) return '';
    const parts = steps.map(s => {
        const sec = (Math.max(0, s.ms) / 1000).toFixed(1);
        const model = s.groqFailed && s.model !== 'groq' ? `Groq 失敗 → ${modelLabel(s.model)}` : modelLabel(s.model);
        return `${s.step} ${sec} 秒（${model}）`;
    });
    return `花費：${parts.join('・')}`;
}
