// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import type { VaultItem } from '@nodus/contracts';

import { groupByDay } from './vault-window.js';

/** groupByDay читает только createdAt — остальные поля соединения не нужны. */
const item = (createdAt: string): VaultItem => ({ createdAt }) as unknown as VaultItem;

describe('groupByDay — ось витрины «Избранного» (#782, #1330)', () => {
  it('ключ группы — локальный день: 00:30 местного не уезжает во вчера', () => {
    // В UTC это ещё предыдущий день.
    const local = new Date(2026, 9, 25, 0, 30);
    const groups = groupByDay([item(local.toISOString())]);
    expect(groups).toHaveLength(1);
    expect(groups[0]?.key).toBe('2026-10-25');
  });

  it('соседние локальные дни дают разные группы, порядок сохраняется', () => {
    const evening = new Date(2026, 9, 24, 23, 30).toISOString();
    const morning = new Date(2026, 9, 25, 0, 30).toISOString();
    const groups = groupByDay([item(morning), item(evening)]);
    expect(groups.map((g) => g.key)).toEqual(['2026-10-25', '2026-10-24']);
    expect(groups[0]?.items[0]?.createdAt).toBe(morning);
  });
});
