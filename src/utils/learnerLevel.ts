// 英文程度設定（docs/plans/learner-level.md；擁有者 2026-12-06）
// 只存在這台裝置（localStorage）；後端 netlify/shared/learnerLevel.ts 有同一份清單，測試確認一致
import { getBrowserStorage } from './theme';

export const LEARNER_LEVELS = ['any', 'B1', 'B2', 'C1'] as const;
export type LearnerLevel = typeof LEARNER_LEVELS[number];
export const DEFAULT_LEARNER_LEVEL: LearnerLevel = 'B1';
const STORAGE_KEY = 'huanux_learner_level';

const isLearnerLevel = (v: unknown): v is LearnerLevel =>
    typeof v === 'string' && (LEARNER_LEVELS as readonly string[]).includes(v);

// 模組內保存目前值：存不進 localStorage 時，這次執行期間畫面與送出的值仍一致
let current: LearnerLevel | null = null;

export function getLearnerLevel(): LearnerLevel {
    if (current) return current;
    let saved: unknown = null;
    try {
        saved = getBrowserStorage()?.getItem(STORAGE_KEY) ?? null;
    } catch {
        saved = null;
    }
    current = isLearnerLevel(saved) ? saved : DEFAULT_LEARNER_LEVEL;
    return current;
}

export function setLearnerLevel(level: LearnerLevel): void {
    if (!isLearnerLevel(level)) return;
    current = level;
    try {
        getBrowserStorage()?.setItem(STORAGE_KEY, level);
    } catch {
        // Safari 私密瀏覽或空間不足：這次執行期間仍用 current
    }
}

export function learnerLevelLabel(level: LearnerLevel): string {
    return level === 'any' ? '不限' : level;
}

/** 個人頁說明：目前選項的效果 */
export function learnerLevelDescription(level: LearnerLevel): string {
    switch (level) {
        case 'any': return '不限程度：基礎用法也會萃取；示範例句用自然的日常英文。';
        case 'B1': return 'B1 中級：最基本的日常用語不萃取；示範例句與造句建議用字以 B1 為主。';
        case 'B2': return 'B2 中高級：日常基礎搭配不萃取；示範例句與造句建議用字以 B2 為主。';
        case 'C1': return 'C1 高級：常見片語動詞與搭配不萃取，只留較少見或正式的用法；示範例句與造句建議用字以 C1 為主。';
    }
}
