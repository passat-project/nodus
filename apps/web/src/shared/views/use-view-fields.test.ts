// @vitest-environment jsdom
import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';

import { useViewFields } from './use-view-fields.js';
import { useViewStore } from './view-store.js';

/**
 * #937: хук отдаёт `widthSet` — id колонок, которым ширину задал человек
 * (в пресете вида есть width). Авто-раскладка такие ширины не трогает.
 */

const DEFS = [
  { id: 'subject', label: 'Тема', defaultVisible: true, defaultWidth: 300 },
  { id: 'date', label: 'Дата', defaultVisible: false, defaultWidth: 120 },
];

beforeEach(() => {
  useViewStore.setState({
    views: { 'test.widths': { subject: { visible: true, width: 500 } } },
    sorts: {},
  });
});

describe('useViewFields: widthSet', () => {
  it('отдаёт только колонки с заданной человеком шириной', () => {
    const { result } = renderHook(() => useViewFields('test.widths', DEFS));

    expect([...result.current.widthSet]).toEqual(['subject']);
    expect(result.current.widthSet.has('date')).toBe(false);
  });

  it('скрытая колонка без ширины в набор не попадает', () => {
    const { result } = renderHook(() => useViewFields('test.widths', DEFS));

    expect(result.current.visibleFields.map((f) => f.id)).toEqual(['subject']);
    expect(result.current.visibleFields[0]?.width).toBe(500);
  });

  it('resetWidths сбрасывает только ширины, сохраняя видимость, закрепление, сортировку и tablePrefs (#1836)', () => {
    useViewStore.setState({
      views: {
        'test.widths': {
          subject: { visible: true, width: 500, order: 0, pinned: true },
          date: { visible: true, width: 220, order: 1 },
        },
      },
      sorts: { 'test.widths': { field: 'subject', dir: 'desc' } },
      tablePrefs: { 'test.widths': { wrapText: true } },
    });

    const { result } = renderHook(() => useViewFields('test.widths', DEFS));
    expect(result.current.hasManualWidths).toBe(true);
    expect(result.current.tablePrefs).toEqual({ wrapText: true });

    result.current.resetWidths();

    const state = useViewStore.getState();
    expect(state.views['test.widths']?.subject).toEqual({ visible: true, order: 0, pinned: true });
    expect(state.views['test.widths']?.date).toEqual({ visible: true, order: 1 });
    expect(state.sorts['test.widths']).toEqual({ field: 'subject', dir: 'desc' });
    expect(state.tablePrefs['test.widths']).toEqual({ wrapText: true });
  });

  it('закрепление 3-й колонки ставит её слева, а открепление возвращает на исходное место (#1836)', () => {
    const threeDefs = [
      { id: 'code', label: 'Шифр', defaultVisible: true, defaultWidth: 100 },
      { id: 'name', label: 'Название', defaultVisible: true, defaultWidth: 280 },
      { id: 'status', label: 'Статус', defaultVisible: true, defaultWidth: 140 },
    ];
    useViewStore.setState({ views: {}, sorts: {}, tablePrefs: {} });
    const { result, rerender } = renderHook(() => useViewFields('test.pin', threeDefs));

    expect(result.current.visibleFields.map((f) => f.id)).toEqual(['code', 'name', 'status']);
    expect(result.current.pinnedCount).toBe(0);

    // Закрепляем 3-ю колонку `status` — она переходит в начало видимых колонок.
    result.current.togglePin('status');
    rerender();
    expect(result.current.visibleFields.map((f) => f.id)).toEqual(['status', 'code', 'name']);
    expect(result.current.pinnedCount).toBe(1);

    // Открепляем `status` — она возвращается точно на свою исходную 3-ю позицию.
    result.current.togglePin('status');
    rerender();
    expect(result.current.visibleFields.map((f) => f.id)).toEqual(['code', 'name', 'status']);
    expect(result.current.pinnedCount).toBe(0);
  });

  it('commitOrder при закреплённых колонках сохраняет их исходные слоты для возврата при откреплении (#1836)', () => {
    const fourDefs = [
      { id: 'a', label: 'A', defaultVisible: true, defaultWidth: 100 },
      { id: 'b', label: 'B', defaultVisible: true, defaultWidth: 100 },
      { id: 'c', label: 'C', defaultVisible: true, defaultWidth: 100 },
      { id: 'd', label: 'D', defaultVisible: true, defaultWidth: 100 },
    ];
    useViewStore.setState({ views: {}, sorts: {}, tablePrefs: {} });
    const { result, rerender } = renderHook(() => useViewFields('test.pin.order', fourDefs));

    // Закрепляем 4-ю колонку `d` → отображается [d, a, b, c].
    result.current.togglePin('d');
    rerender();
    expect(result.current.visibleFields.map((f) => f.id)).toEqual(['d', 'a', 'b', 'c']);

    // Переставляем обычные колонки `c` перед `b` → отображаемый порядок [d, a, c, b].
    result.current.commitOrder(['d', 'a', 'c', 'b']);
    rerender();
    expect(result.current.visibleFields.map((f) => f.id)).toEqual(['d', 'a', 'c', 'b']);

    // Открепляем `d` — она возвращается на исходную 4-ю позицию, а не остаётся на 0!
    result.current.togglePin('d');
    rerender();
    expect(result.current.visibleFields.map((f) => f.id)).toEqual(['a', 'c', 'b', 'd']);
  });

  it('setFieldWidths, unpinAllFields и resetFieldWidths корректно обновляют и пропускают no-op (#1836)', () => {
    useViewStore.setState({ views: {}, sorts: {}, tablePrefs: {} });
    const store = useViewStore.getState();

    // No-op на пустом виде не создаёт мусорные ключи.
    store.unpinAllFields('test.missing');
    store.resetFieldWidths('test.missing');
    expect(useViewStore.getState().views['test.missing']).toBeUndefined();

    // Атомарная запись пары ширин (Shift+drag) и массовое открепление.
    store.setFieldWidths('test.batch', { code: 140, name: 360 });
    store.setFieldPinned('test.batch', 'code', true);
    store.setFieldPinned('test.batch', 'name', true);
    store.setFieldVisible('test.batch', 'status', true);
    expect(useViewStore.getState().views['test.batch']).toEqual({
      code: { visible: true, width: 140, pinned: true },
      name: { visible: true, width: 360, pinned: true },
      status: { visible: true },
    });

    // Снятие всех булавок сохраняет ширины и видимость.
    useViewStore.getState().unpinAllFields('test.batch');
    expect(useViewStore.getState().views['test.batch']).toEqual({
      code: { visible: true, width: 140 },
      name: { visible: true, width: 360 },
      status: { visible: true },
    });
    // Повторный unpinAllFields — no-op.
    const refAfterUnpin = useViewStore.getState().views;
    useViewStore.getState().unpinAllFields('test.batch');
    expect(useViewStore.getState().views).toBe(refAfterUnpin);

    // Повторный resetFieldWidths после сброса — no-op.
    useViewStore.getState().resetFieldWidths('test.batch');
    const refAfterReset = useViewStore.getState().views;
    useViewStore.getState().resetFieldWidths('test.batch');
    expect(useViewStore.getState().views).toBe(refAfterReset);
  });
});
