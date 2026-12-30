import { describe, expect, it } from 'vitest';
import { ALL_NOTIFICATION_CATEGORIES } from '@nodus/contracts';

import {
  ALL_NOTIFICATION_KINDS,
  getCategorySubgroups,
  KINDS_BY_CATEGORY,
  SEARCHABLE_EVENT_KINDS,
} from './tab-event-groups.js';

describe('tab-event-groups (#2072): полное покрытие типов уведомлений', () => {
  it('каждый NotificationKind из контракта попадает ровно в одну из 7 категорий', () => {
    const flat = ALL_NOTIFICATION_CATEGORIES.flatMap((category) => KINDS_BY_CATEGORY[category]);
    expect(new Set(flat).size).toBe(ALL_NOTIFICATION_KINDS.length);
    expect(flat.length).toBe(ALL_NOTIFICATION_KINDS.length);
  });

  it('подгруппы объёмных категорий tasks и work_other покрывают 100% их событий без дублей', () => {
    for (const category of ['tasks', 'work_other'] as const) {
      const subgroups = getCategorySubgroups(category);
      expect(subgroups).not.toBeNull();
      const grouped = subgroups!.flatMap((group) => group.kinds);
      expect(new Set(grouped).size).toBe(KINDS_BY_CATEGORY[category].length);
      expect(grouped.length).toBe(KINDS_BY_CATEGORY[category].length);
    }
    expect(getCategorySubgroups('urgent')).toBeNull();
    expect(getCategorySubgroups('direct')).toBeNull();
  });

  it('поисковый индекс включает все типы событий с непустыми названиями и категориями', () => {
    expect(SEARCHABLE_EVENT_KINDS).toHaveLength(ALL_NOTIFICATION_KINDS.length);
    for (const item of SEARCHABLE_EVENT_KINDS) {
      expect(item.title.trim().length).toBeGreaterThan(0);
      expect(item.categoryLabel.trim().length).toBeGreaterThan(0);
    }
  });
});
