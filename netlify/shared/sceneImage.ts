// 情境庫產圖與教材情境（語言模型改版 docs/plans/lm-revamp.md C）
import type { CloudflareErrorKind } from './cloudflareImage';

export const MAX_SCENE_IMAGE_ATTEMPTS = 3;
/** 網路／服務錯誤、內容錯誤後多久再試 */
export const SCENE_IMAGE_RETRY_MS = 30 * 60 * 1000;
/** 金鑰／設定錯誤後多久再試（修好設定後自動恢復，不永久標 failed） */
export const SCENE_IMAGE_CONFIG_RETRY_MS = 6 * 60 * 60 * 1000;

// 13 大類（與 src/utils/sceneCatalog.ts 的 SCENE_CATEGORIES、prompts.ts 的 PRIMARY_CATEGORY_GUIDE 相同，測試確認一致）
export const SCENE_CATEGORY_NAMES = [
    '餐飲消費', '交通票務', '旅遊住宿', '職場工作', '電話客服', '消費購物', '行銷商務',
    '醫療健康', '政府行政', '社交人際', '時事議題', '教育學習', '居家生活',
];

// 會讓產圖出現文字的東西（盤點 P-9）：以單字邊界比對，signed／signal 不算 sign
const BANNED = /\b(signs?|signage|signboards?|labels?|screens?|monitors?|menus?|posters?|logos?|texts?|words?|letters?|writing|written|captions?|billboards?|banners?|newspapers?|whiteboards?|blackboards?|chalkboards?|notices?|placards?|subtitles?|speech bubbles?|brand names?|names?)\b/i;

export function hasBannedSceneWords(text: string): boolean {
    return BANNED.test(text || '');
}

const PHOTO_LEAD = 'A photorealistic documentary photograph, shot on a full-frame DSLR camera with a 35mm lens, natural light, realistic textures, high detail.';

export function buildScenePrompt(settingEn: string): string {
    return `${PHOTO_LEAD}\n${settingEn.trim()}\nMedium shot of the people, shallow depth of field, anonymous generic people, no text, no writing, no signs, no logos anywhere in the image.`;
}

/** Cloudflare 免費額度在 UTC 00:00 重置；額度用完就等到下一個 UTC 午夜後 5 分鐘 */
export function nextQuotaResetAt(now: number): number {
    const d = new Date(now);
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1, 0, 5, 0);
}

export interface SceneImageFailureState {
    imageStatus: 'none' | 'failed';
    imageAttempts: number;
    imageRetryAfter: number;
}

/** 依錯誤類別決定下一步：只有內容錯誤（含上傳、寫回一直失敗的 store）計入失敗次數 */
export function applySceneImageFailure(prev: { imageAttempts?: number }, kind: CloudflareErrorKind | 'store', now: number): SceneImageFailureState {
    const attempts = Number.isFinite(Number(prev.imageAttempts)) ? Math.max(0, Math.floor(Number(prev.imageAttempts))) : 0;
    if (kind === 'quota') {
        return { imageStatus: 'none', imageAttempts: attempts, imageRetryAfter: nextQuotaResetAt(now) };
    }
    if (kind === 'config') {
        return { imageStatus: 'none', imageAttempts: attempts, imageRetryAfter: now + SCENE_IMAGE_CONFIG_RETRY_MS };
    }
    if (kind === 'content' || kind === 'store') {
        const next = attempts + 1;
        return { imageStatus: next >= MAX_SCENE_IMAGE_ATTEMPTS ? 'failed' : 'none', imageAttempts: next, imageRetryAfter: now + SCENE_IMAGE_RETRY_MS };
    }
    return { imageStatus: 'none', imageAttempts: attempts, imageRetryAfter: now + SCENE_IMAGE_RETRY_MS };
}

// ── 教材情境 ──
export interface MaterialSceneInput { id: string; title: string; excerpt: string }
export interface MaterialScene { titleZh: string; category: string; settingZh: string; settingEn: string; materialId?: string }

export function buildMaterialScenesPrompt(materials: MaterialSceneInput[], existingTitles: string[]): string {
    const list = materials.map((m, i) => `【教材 ${i + 1}】id=${m.id}\n標題：${m.title}\n內容節錄：${m.excerpt}`).join('\n\n');
    return `你在幫英文學習者設計「情境接話」練習的生活情境。根據下面的跟讀教材內容，想出 1～2 個學習者在澳洲生活中可能真的會遇到、而且跟教材主題相關的對話情境。

規則：
- 不可跟這些既有情境重複：${existingTitles.join('、') || '（無）'}
- category 只能是以下 13 個之一：${SCENE_CATEGORY_NAMES.join('、')}
- titleZh：繁體中文，4～10 個字
- settingZh：繁體中文一句話，說明學習者在哪裡、跟誰、要做什麼
- settingEn：給產圖用的英文一句話（20～40 個字），只描述看得到的地點、人物、物品、動作與氣氛；人物不具名；不可提到任何文字、招牌、標籤、螢幕、菜單、海報、logo、書報
- materialId：填這個情境來自哪一份教材的 id

只輸出 JSON：{"scenes":[{"titleZh":"","category":"","settingZh":"","settingEn":"","materialId":""}]}

${list}`;
}

export function normalizeMaterialScenes(raw: any, existingTitles: string[], materialIds?: string[]): MaterialScene[] {
    const seen = new Set(existingTitles.map(t => t.trim()));
    const items = Array.isArray(raw?.scenes) ? raw.scenes : [];
    const out: MaterialScene[] = [];
    for (const s of items) {
        if (out.length >= 2) break;
        const titleZh = String(s?.titleZh || '').trim().slice(0, 20);
        const category = String(s?.category || '').trim();
        const settingZh = String(s?.settingZh || '').trim().slice(0, 120);
        const settingEn = String(s?.settingEn || '').replace(/\s+/g, ' ').trim();
        if (!titleZh || !settingZh || !settingEn || seen.has(titleZh)) continue;
        if (!SCENE_CATEGORY_NAMES.includes(category)) continue;
        const words = settingEn.split(' ').length;
        if (words < 8 || words > 70 || hasBannedSceneWords(settingEn)) continue;
        const materialId = typeof s?.materialId === 'string' && (!materialIds || materialIds.includes(s.materialId)) ? s.materialId : undefined;
        seen.add(titleZh);
        out.push({ titleZh, category, settingZh, settingEn, ...(materialId ? { materialId } : {}) });
    }
    return out;
}
