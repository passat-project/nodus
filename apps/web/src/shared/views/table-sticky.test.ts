import { describe, expect, it } from 'vitest';

import {
  computeStickyColumnsLayout,
  EMPTY_STICKY_LAYOUT,
  FIRST_COL_STICKY_LEFT,
  MIN_SCROLL_VIEWPORT_PX,
  TABLE_GRID_GAP,
} from './table-sticky.js';

/** Геометрия многоколоночного закрепления слева (#1836). */
describe('computeStickyColumnsLayout (#1836)', () => {
  it('не активируется без закреплённых колонок или без горизонтального переполнения', () => {
    expect(
      computeStickyColumnsLayout({
        fields: [{ id: 'name', width: 260, pinned: false }],
        viewportWidth: 1200,
        hasOverflow: true,
        scrolledLeft: true,
      }),
    ).toEqual(EMPTY_STICKY_LAYOUT);

    expect(
      computeStickyColumnsLayout({
        fields: [{ id: 'name', width: 260, pinned: true }],
        viewportWidth: 1200,
        hasOverflow: false,
        scrolledLeft: false,
      }),
    ).toEqual(EMPTY_STICKY_LAYOUT);
  });

  it('рассчитывает точные left-координаты для нескольких закреплённых колонок подряд', () => {
    const result = computeStickyColumnsLayout({
      fields: [
        { id: 'code', width: 100, pinned: true },
        { id: 'name', width: 320, pinned: true },
        { id: 'status', width: 140, pinned: false },
      ],
      viewportWidth: 1200,
      hasOverflow: true,
      scrolledLeft: true,
    });
    const nameLeft = FIRST_COL_STICKY_LEFT + 100 + TABLE_GRID_GAP;
    expect(result).toEqual({
      active: true,
      leftById: { code: FIRST_COL_STICKY_LEFT, name: nameLeft },
      overflowedIds: {},
      lastPinnedId: 'name',
      showDivider: true,
      pinnedWidthPx: nameLeft + 320,
      extraLeadingLeft: null,
    });
  });

  it('учитывает доп. колонку графа дерева задач (extraLeadingWidthPx)', () => {
    const result = computeStickyColumnsLayout({
      fields: [{ id: 'title', width: 300, pinned: true }],
      viewportWidth: 1200,
      hasOverflow: true,
      scrolledLeft: true,
      extraLeadingWidthPx: 60,
    });
    const titleLeft = FIRST_COL_STICKY_LEFT + 60 + TABLE_GRID_GAP;
    expect(result.active).toBe(true);
    expect(result.extraLeadingLeft).toBe(FIRST_COL_STICKY_LEFT);
    expect(result.leftById.title).toBe(titleLeft);
    expect(result.pinnedWidthPx).toBe(titleLeft + 300);
  });

  it('оставляет справа минимум MIN_SCROLL_VIEWPORT_PX (200px) для просмотра остальных колонок', () => {
    const viewportWidth = 1000;
    const tooWide = viewportWidth - MIN_SCROLL_VIEWPORT_PX + 10;
    expect(
      computeStickyColumnsLayout({
        fields: [{ id: 'name', width: tooWide, pinned: true }],
        viewportWidth,
        hasOverflow: true,
        scrolledLeft: true,
      }),
    ).toEqual({ ...EMPTY_STICKY_LAYOUT, overflowedIds: { name: true } });

    // Первая колонка помещается (остаётся >= 200px), вторая — уже нет → закреплена только первая,
    // а вторая честно попадает в `overflowedIds` для приглушённой булавки с подсказкой.
    const partial = computeStickyColumnsLayout({
      fields: [
        { id: 'code', width: 120, pinned: true },
        { id: 'name', width: 700, pinned: true },
      ],
      viewportWidth,
      hasOverflow: true,
      scrolledLeft: true,
    });
    expect(partial.active).toBe(true);
    expect(partial.lastPinnedId).toBe('code');
    expect(partial.leftById).toEqual({ code: FIRST_COL_STICKY_LEFT });
    expect(partial.overflowedIds).toEqual({ name: true });
  });
});
