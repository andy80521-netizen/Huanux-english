// 英文程度（docs/plans/learner-level.md）：前端 src/utils/learnerLevel.ts 有同一份清單，測試確認一致
export const LEARNER_LEVELS = ['any', 'B1', 'B2', 'C1'] as const;
export type LearnerLevel = typeof LEARNER_LEVELS[number];
export const DEFAULT_LEARNER_LEVEL: LearnerLevel = 'B1';

/** 只做精確比對；缺值、大小寫不同、不認得 → B1（不回 400，舊前端照常）。提示詞只用對照表文字，不放原始值 */
export function normalizeLearnerLevel(raw: unknown): LearnerLevel {
    return typeof raw === 'string' && (LEARNER_LEVELS as readonly string[]).includes(raw)
        ? raw as LearnerLevel
        : DEFAULT_LEARNER_LEVEL;
}
