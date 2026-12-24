// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';

import {
  columnReorderShift,
  computeColumnLanding,
  measureColumnSlots,
  queryColumnElements,
  type ColumnSlotMetric,
} from './column-reorder.js';

/** Геометрия перестановки колонок и ограничение закреплённой/обычной зон (#1836). */
describe('column-reorder (#1836)', () => {
  const slots: ColumnSlotMetric[] = [
    { id: 'pin1', left: 100, width: 100 },
    { id: 'pin2', left: 200, width: 100 },
    { id: 'a', left: 300, width: 100 },
    { id: 'b', left: 400, width: 100 },
    { id: 'c', left: 500, width: 100 },
  ];
  const fields = [
    { id: 'pin1', pinned: true },
    { id: 'pin2', pinned: true },
    { id: 'a', pinned: false },
    { id: 'b', pinned: false },
    { id: 'c', pinned: false },
  ];

  it('columnReorderShift корректно сдвигает соседей вправо и влево', () => {
    expect(columnReorderShift(1, 0, 2, 120)).toBe(-120);
    expect(columnReorderShift(2, 0, 2, 120)).toBe(-120);
    expect(columnReorderShift(3, 0, 2, 120)).toBe(0);
    expect(columnReorderShift(1, 3, 1, 120)).toBe(120);
    expect(columnReorderShift(0, 3, 1, 120)).toBe(0);
  });

  it('ограничивает посадку закреплённой колонки закреплённой зоной даже при уводе курсора далеко вправо', () => {
    const landing = computeColumnLanding({
      pointerX: 900,
      activeFieldId: 'pin1',
      fromIndex: 0,
      prevLanding: 0,
      dragWidth: 100,
      fields,
      slots,
    });
    // Закреплены 2 колонки (индексы 0..1) → закреплённая не может уйти в обычную зону (≥ 2).
    expect(landing).toBe(1);
  });

  it('ограничивает посадку обычной колонки обычной зоной даже при уводе курсора в закреплённую зону', () => {
    const landing = computeColumnLanding({
      pointerX: 10,
      activeFieldId: 'c',
      fromIndex: 4,
      prevLanding: 4,
      dragWidth: 100,
      fields,
      slots,
    });
    // Обычная колонка не может встать перед закреплёнными (индекс ≥ 2).
    expect(landing).toBe(2);
  });

  it('без закреплённых колонок позволяет посадку на любой слот 0..N-1', () => {
    const plainFields = slots.map((s) => ({ id: s.id, pinned: false }));
    expect(
      computeColumnLanding({
        pointerX: 10,
        activeFieldId: 'c',
        fromIndex: 4,
        prevLanding: 4,
        dragWidth: 100,
        fields: plainFields,
        slots,
      }),
    ).toBe(0);
  });

  it('при scrollLeft > 0 обычные колонки под sticky-зоной не ломают перестановку закреплённых (#1836)', () => {
    // Обычные колонки `a` и `b` уехали влево под закреплённые (`left: -80, 20 < pin1.left: 100`).
    const scrolledSlots: ColumnSlotMetric[] = [
      { id: 'pin1', left: 100, width: 100 },
      { id: 'pin2', left: 200, width: 100 },
      { id: 'a', left: -80, width: 100 },
      { id: 'b', left: 20, width: 100 },
      { id: 'c', left: 320, width: 100 },
    ];
    // Перетаскиваем `pin2` (индекс 1) влево перед `pin1` (центр pin1 = 150, pointerX = 120 < 150) → слот 0!
    expect(
      computeColumnLanding({
        pointerX: 120,
        activeFieldId: 'pin2',
        fromIndex: 1,
        prevLanding: 1,
        dragWidth: 100,
        fields,
        slots: scrolledSlots,
      }),
    ).toBe(0);

    // Сдвиг `pin1` (индекс 0) всего на 7px вправо (pointerX = 157 < центра pin2 = 250) оставляет её на слоте 0!
    expect(
      computeColumnLanding({
        pointerX: 157,
        activeFieldId: 'pin1',
        fromIndex: 0,
        prevLanding: 0,
        dragWidth: 100,
        fields,
        slots: scrolledSlots,
      }),
    ).toBe(0);
  });

  it('при частичном overflowedIds не поместившаяся pinned-колонка не сбивает перестановку реально sticky колонок (#1836)', () => {
    const mixedFields = [
      { id: 'pin1', pinned: true },
      { id: 'pin2', pinned: true },
      { id: 'pin3Overflow', pinned: true },
      { id: 'a', pinned: false },
    ];
    // pin1 и pin2 реально sticky, а pin3Overflow не поместилась и уехала под них (left: -50).
    const mixedSlots: ColumnSlotMetric[] = [
      { id: 'pin1', left: 100, width: 100 },
      { id: 'pin2', left: 200, width: 100 },
      { id: 'pin3Overflow', left: -50, width: 150 },
      { id: 'a', left: 120, width: 100 },
    ];
    const stickyIds = { pin1: 100, pin2: 200 };
    // Перетаскиваем pin2 влево перед pin1 → слот 0 (не перебрасывает вправо за pin3Overflow).
    expect(
      computeColumnLanding({
        pointerX: 120,
        activeFieldId: 'pin2',
        fromIndex: 1,
        prevLanding: 1,
        dragWidth: 100,
        fields: mixedFields,
        slots: mixedSlots,
        stickyIds,
      }),
    ).toBe(0);
    // Сдвиг pin1 на 7px вправо оставляет её на слоте 0.
    expect(
      computeColumnLanding({
        pointerX: 157,
        activeFieldId: 'pin1',
        fromIndex: 0,
        prevLanding: 0,
        dragWidth: 100,
        fields: mixedFields,
        slots: mixedSlots,
        stickyIds,
      }),
    ).toBe(0);
  });

  it('measureColumnSlots берёт getBoundingClientRect() при наличии раскладки и queryColumnElements экранирует id', () => {
    const root = document.createElement('div');
    const header = document.createElement('span');
    header.dataset.headerField = 'cf.a"b';
    header.getBoundingClientRect = () =>
      ({ left: 140, width: 180, top: 0, bottom: 40, right: 320, height: 40 }) as DOMRect;
    const cell = document.createElement('span');
    cell.dataset.cellField = 'cf.a"b';
    root.append(header, cell);

    expect(measureColumnSlots([header])).toEqual([{ id: 'cf.a"b', left: 140, width: 180 }]);
    expect(queryColumnElements(root, 'cf.a"b')).toEqual([header, cell]);
    expect(queryColumnElements(null, 'cf.a"b')).toEqual([]);
  });
});
