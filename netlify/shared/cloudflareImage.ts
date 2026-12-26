const CF_IMAGE_MODEL = '@cf/black-forest-labs/flux-1-schnell';

/** 產圖失敗類別（情境庫用來決定要不要計入失敗次數；看圖題、封面照舊只看訊息） */
export type CloudflareErrorKind = 'quota' | 'transient' | 'content';

export class CloudflareImageError extends Error {
    kind: CloudflareErrorKind;
    constructor(kind: CloudflareErrorKind, message: string) {
        super(message);
        this.name = 'CloudflareImageError';
        this.kind = kind;
    }
}

export function classifyCloudflareFailure(status: number, message: string): CloudflareErrorKind {
    if (status === 429 || /quota|rate.?limit|too many requests|neurons|daily (free )?(limit|allocation)|exceeded/i.test(message)) return 'quota';
    if (status === 0 || status >= 500 || status === 408 || /timeout|timed out|unavailable|internal error/i.test(message)) return 'transient';
    return 'content';
}

export async function generateCloudflareImage(prompt: string, steps: number = 4): Promise<{ data: Buffer; mimeType: string }> {
    const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
    const token = process.env.CLOUDFLARE_AI_TOKEN;
    if (!accountId || !token) {
        throw new CloudflareImageError('transient', '伺服器缺少 Cloudflare 設定');
    }

    let res: Response;
    try {
        res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${CF_IMAGE_MODEL}`, {
        method: 'POST',
        headers: {
            'Authorization': `Bearer ${token}`,
            'Content-Type': 'application/json'
        },
        body: JSON.stringify({ prompt: prompt.slice(0, 2048), steps: Math.min(8, Math.max(1, Math.round(steps))) })
        });
    } catch (err: any) {
        throw new CloudflareImageError('transient', `Cloudflare 產圖失敗 (連線): ${err?.message || err}`);
    }

    const text = await res.text();
    let json: any = null;
    try {
        json = JSON.parse(text);
    } catch {
        json = null;
    }

    if (!res.ok || !json?.success || !json?.result?.image) {
        const msg = json?.errors?.[0]?.message || text.slice(0, 300) || `HTTP ${res.status}`;
        throw new CloudflareImageError(classifyCloudflareFailure(res.status, msg), `Cloudflare 產圖失敗 (${res.status}): ${msg}`);
    }

    return { data: Buffer.from(json.result.image, 'base64'), mimeType: 'image/jpeg' };
}
