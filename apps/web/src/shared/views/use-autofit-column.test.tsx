// @vitest-environment jsdom
import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { useAutoFitColumn } from './use-autofit-column.js';
import { uiPx } from '../ui/ui-scale.js';

/**
 * Двойной клик по ручке (#937, #1490): автоподбор ширины одной колонки по
 * самому широкому элементу (ячейки данных и заголовок), независимо от обёрток
 * строк (`div.relative` в `TaskList`, `section` в сгруппированной `DataTable`)
 * и тега `<style>` в `DataTableHeader`.
 */

function sized(width: number): HTMLElement {
  const element = document.createElement('span');
  Object.defineProperty(element, 'scrollWidth', { configurable: true, value: width });
  return element;
}

/** Строки таблицы с атрибутами `data-cell-field` (опционально внутри обёртки). */
function buildTable(
  rowsData: Array<Record<string, number>>,
  {
    wrapInRelative = false,
    headers,
  }: { wrapInRelative?: boolean; headers?: Record<string, number> } = {},
): HTMLElement {
  const container = document.createElement('div');
  if (headers) {
    const headerRow = document.createElement('div');
    // Первый ребёнок DataTableHeader — <style> (регрессия #1490).
    headerRow.append(document.createElement('style'));
    headerRow.append(sized(48));
    for (const [id, width] of Object.entries(headers)) {
      const cell = document.createElement('span');
      cell.dataset.headerField = id;
      cell.append(sized(width));
      headerRow.append(cell);
    }
    container.append(headerRow);
  }
  const host = wrapInRelative ? document.createElement('div') : container;
  if (wrapInRelative) container.append(host);
  for (const rowFields of rowsData) {
    const row = document.createElement('div');
    row.setAttribute('role', 'row');
    row.append(sized(48));
    for (const [id, width] of Object.entries(rowFields)) {
      const cell = document.createElement('span');
      cell.dataset.cellField = id;
      cell.append(sized(width));
      row.append(cell);
    }
    host.append(row);
  }
  return container;
}

describe('useAutoFitColumn', () => {
  it('ставит ширину по самому широкому содержимому плюс воздух', () => {
    const setWidth = vi.fn();
    const ref = { current: buildTable([{ subject: 120 }, { subject: 200 }, { subject: 150 }]) };
    const { result } = renderHook(() => useAutoFitColumn(ref, setWidth));

    result.current('subject', uiPx(48), uiPx(640));

    expect(setWidth).toHaveBeenCalledWith('subject', Math.round(200 + uiPx(24)));
  });

  it('не раздувает колонку на максимум в TaskList с обёрткой строк и <style> в хедере (#1490)', () => {
    const setWidth = vi.fn();
    const ref = {
      current: buildTable(
        [
          { title: 420, stage: 96, deadline: 150 },
          { title: 380, stage: 120, deadline: 140 },
          { title: 500, stage: 88, deadline: 160 },
        ],
        { wrapInRelative: true, headers: { title: 80, stage: 60, deadline: 50 } },
      ),
    };
    const { result } = renderHook(() => useAutoFitColumn(ref, setWidth));

    result.current('stage', uiPx(116), uiPx(640));

    // Раньше обёртка div.relative заставляла мерить всю строку целиком → maxWidth (800).
    expect(setWidth).toHaveBeenCalledWith('stage', Math.round(120 + uiPx(24)));
  });

  it('учитывает заголовок, если он шире всех значений колонки', () => {
    const setWidth = vi.fn();
    const ref = {
      current: buildTable([{ spent: 40 }, { spent: 55 }], { headers: { spent: 110 } }),
    };
    const { result } = renderHook(() => useAutoFitColumn(ref, setWidth));

    result.current('spent', uiPx(56), uiPx(640));

    expect(setWidth).toHaveBeenCalledWith('spent', Math.round(110 + uiPx(24)));
  });

  it('не выходит за пределы minWidth..maxWidth и всегда отдаёт целое число', () => {
    const setWidth = vi.fn();
    const ref = { current: buildTable([{ subject: 5000 }]) };
    const { result } = renderHook(() => useAutoFitColumn(ref, setWidth));

    result.current('subject', uiPx(48), uiPx(640));
    expect(setWidth).toHaveBeenCalledWith('subject', Math.round(uiPx(640)));

    const narrowRef = { current: buildTable([{ subject: 10 }]) };
    const { result: narrow } = renderHook(() => useAutoFitColumn(narrowRef, setWidth));
    narrow.current('subject', uiPx(90), uiPx(640));
    expect(setWidth).toHaveBeenLastCalledWith('subject', Math.round(uiPx(90)));
  });

  it('пустая таблица ширину не меняет', () => {
    const setWidth = vi.fn();
    const ref = { current: buildTable([]) };
    const { result } = renderHook(() => useAutoFitColumn(ref, setWidth));

    result.current('subject', uiPx(48), uiPx(640));

    expect(setWidth).not.toHaveBeenCalled();
  });
});
