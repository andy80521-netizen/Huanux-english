import { describe, it, expect } from 'vitest';

// 擁有者 2026-12-05：隨機模式維持卡的 3 句連在一起（卡內也打亂），只打亂卡片與一般句之間的順序
const mod = async () => (await import('../src/utils/autoReview')) as any;
const input = {
  maintenance: [
    { patternId: 'M', sentenceIds: ['a', 'b', 'c'] },
    { patternId: 'N', sentenceIds: ['x', 'y', 'z'] },
  ],
  groups: [{ patternId: 'G', sentenceIds: ['1', '2', '3', '4', '5'] }],
};

describe('隨機：維持卡 3 句連在一起', () => {
  it('不論亂數，每張維持卡的句子在佇列中都連續；全部句子都在、不重複', async () => {
    const { buildAutoReviewQueue } = await mod();
    let seed = 1;
    const rand = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };
    for (let run = 0; run < 200; run++) {
      const q = buildAutoReviewQueue(input, 'random', rand);
      const keys = q.map((it: any) => it.key);
      expect([...keys].sort()).toEqual(['G::1', 'G::2', 'G::3', 'G::4', 'G::5', 'M::a', 'M::b', 'M::c', 'N::x', 'N::y', 'N::z']);
      for (const pid of ['M', 'N']) {
        const idx = q.map((it: any, i: number) => (it.maintenanceOf === pid ? i : -1)).filter((i: number) => i >= 0);
        expect(idx.length).toBe(3);
        expect(idx[2] - idx[0]).toBe(2);
      }
    }
  });
  it('卡內順序與卡片位置都會變（不是固定）', async () => {
    const { buildAutoReviewQueue } = await mod();
    let seed = 7;
    const rand = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };
    const firsts = new Set<string>();
    const inner = new Set<string>();
    for (let run = 0; run < 100; run++) {
      const q = buildAutoReviewQueue(input, 'random', rand);
      firsts.add(q[0].key);
      inner.add(q.filter((it: any) => it.maintenanceOf === 'M').map((it: any) => it.sentenceId).join(''));
    }
    expect(firsts.size).toBeGreaterThan(3);
    expect(inner.size).toBeGreaterThan(1);
  });
  it('順序模式不變', async () => {
    const { buildAutoReviewQueue } = await mod();
    expect(buildAutoReviewQueue(input, 'sequential').map((it: any) => it.key))
      .toEqual(['M::a', 'M::b', 'M::c', 'N::x', 'N::y', 'N::z', 'G::1', 'G::2', 'G::3', 'G::4', 'G::5']);
  });
});
