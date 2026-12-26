import { describe, it, expect } from 'vitest';
import { SCENE_CATEGORIES } from '../src/utils/sceneCatalog';
import { SCENE_CATEGORY_NAMES } from '../netlify/shared/sceneImage';
import { PRIMARY_CATEGORY_GUIDE } from '../netlify/shared/prompts';

describe('情境 13 大類：前端、後端、萃取分類說明一致', () => {
  it('前後端清單相同', () => {
    expect([...SCENE_CATEGORIES]).toEqual(SCENE_CATEGORY_NAMES);
  });
  it('每一類都出現在 PRIMARY_CATEGORY_GUIDE', () => {
    SCENE_CATEGORIES.forEach(c => expect(PRIMARY_CATEGORY_GUIDE).toContain(`- ${c}：`));
  });
});
