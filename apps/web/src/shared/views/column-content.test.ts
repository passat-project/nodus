// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';

import {
  cellContentWidth,
  COLUMN_BREATHING,
  measureColumnContent,
  measureColumnContents,
} from './column-content.js';
import { uiPx } from '../ui/ui-scale.js';

/**
 * Замер содержимого колонок (#937, #1490): общий источник авто-раскладки и
 * двойного клика по ручке. jsdom не считает layout — ширину содержимого
 * подставляем в `scrollWidth` либо в `getBoundingClientRect` (режим браузера).
 */

/** Элемент с заданным scrollWidth (как посчитал бы браузер в фолбэке). */
function sized(tag: string, width: number): HTMLElement {
  const element = document.createElement(tag);
  Object.defineProperty(element, 'scrollWidth', { configurable: true, value: width });
  return element;
}

function cell(field: string, childWidths: number[], paddingLeft = 0): HTMLElement {
  const element = document.createElement('span');
  element.dataset.cellField = field;
  if (paddingLeft > 0) element.style.paddingLeft = `${paddingLeft}px`;
  for (const width of childWidths) element.append(sized('span', width));
  return element;
}

function header(
  field: string,
  childWidths: number[],
  { resizer = false, sortable = false, ariaSort = false, paddingLeft = 0 } = {},
) {
  const element = document.createElement('span');
  element.dataset.headerField = field;
  if (paddingLeft > 0) element.style.paddingLeft = `${paddingLeft}px`;
  for (const width of childWidths) element.append(sized('span', width));
  if (resizer) {
    const handle = sized('span', 8);
    handle.setAttribute('role', 'separator');
    element.append(handle);
  }
  element.tabIndex = sortable ? 0 : -1;
  if (ariaSort) element.setAttribute('aria-sort', 'ascending');
  return element;
}

function table(children: HTMLElement[]): HTMLElement {
  const container = document.createElement('div');
  container.append(...children);
  return container;
}

describe('cellContentWidth', () => {
  it('суммирует детей ячейки, зазоры и боковой отступ глубины', () => {
    expect(cellContentWidth(cell('a', [100, 50]))).toBe(100 + 50 + uiPx(8));
    expect(cellContentWidth(cell('a', [100], 48))).toBe(148);
  });

  it('лишнее «дыхание» колонки — 24 design-px', () => {
    expect(COLUMN_BREATHING).toBe(uiPx(24));
  });
});

describe('measureColumnContents', () => {
  it('берёт максимум по строкам каждой колонки', () => {
    const container = table([cell('subject', [300]), cell('date', [80]), cell('subject', [120])]);
    expect(measureColumnContents(container)).toEqual({ subject: 300, date: 80 });
  });

  it('без ячеек мерить нечего — null (таблица ещё не отрисована)', () => {
    expect(measureColumnContents(table([]))).toBeNull();
  });

  it('заголовок шире данных — колонка не обрезает подпись', () => {
    const container = table([cell('regDate', [120]), header('regDate', [200])]);
    expect(measureColumnContents(container)?.regDate).toBe(200);
  });

  it('место под ручку ресайза и стрелку сортировки резервируется, сама ручка не в сумме', () => {
    const container = table([
      cell('subject', [100]),
      header('subject', [150], { resizer: true, sortable: true }),
    ]);
    const expected = 150 + uiPx(12) + uiPx(16);
    expect(measureColumnContents(container)?.subject).toBe(expected);
  });

  it('заголовок без ручки и сортировки — только его текст', () => {
    const container = table([cell('name', [90]), header('name', [70])]);
    expect(measureColumnContents(container)?.name).toBe(90);
  });
});

describe('measureColumnContent (#1490)', () => {
  it('находит ячейки сквозь обёртки строк (TaskList div.relative / DataTable section) и игнорирует <style> хедера', () => {
    const headerRow = document.createElement('div');
    headerRow.append(
      document.createElement('style'),
      header('title', [320], { resizer: true, sortable: true }),
      header('stage', [70], { resizer: true, sortable: true }),
    );
    const bodyWrapper = document.createElement('div');
    const row = document.createElement('div');
    row.setAttribute('role', 'row');
    row.append(cell('title', [410]), cell('stage', [115]));
    bodyWrapper.append(row);

    const container = table([headerRow, bodyWrapper]);
    expect(measureColumnContent(container, 'stage')).toBe(115);
  });

  it('поддерживает id атрибутных колонок с точкой (cf.<uuid>) и учитывает paddingLeft', () => {
    const container = table([
      cell('cf.550e8400-e29b', [140], 24),
      cell('cf.550e8400-e29b', [90], 48),
    ]);
    expect(measureColumnContent(container, 'cf.550e8400-e29b')).toBe(164);
  });

  it('в режиме браузера (max-content layout) берет getBoundingClientRect и откатывает стили синхронно', () => {
    const row = document.createElement('div');
    row.setAttribute('role', 'row');
    row.style.contentVisibility = 'auto';
    const dataCell = cell('stage', [50]);
    dataCell.style.width = '100px';
    row.append(dataCell);

    const headerEl = header('stage', [40], { resizer: true, sortable: true, ariaSort: true });

    let observedStyleDuringRead = '';
    vi.spyOn(dataCell, 'getBoundingClientRect').mockImplementation(() => {
      observedStyleDuringRead = `${dataCell.style.width}|${row.style.contentVisibility}`;
      return { width: 142 } as DOMRect;
    });
    vi.spyOn(headerEl, 'getBoundingClientRect').mockImplementation(
      () => ({ width: 120 }) as DOMRect,
    );

    const container = table([headerEl, row]);
    // dataCell = 142, header = 120 + RESIZER_ROOM (без повторного SORT_ARROW_ROOM, т.к. aria-sort уже активен).
    const expected = Math.max(142, 120 + uiPx(12));
    expect(measureColumnContent(container, 'stage')).toBe(expected);
    expect(observedStyleDuringRead).toBe('max-content|visible');
    // После замера исходные инлайн-стили полностью восстановлены.
    expect(dataCell.style.width).toBe('100px');
    expect(dataCell.style.maxWidth).toBe('');
    expect(dataCell.style.overflow).toBe('');
    expect(row.style.contentVisibility).toBe('auto');
  });

  it('при наличии layout-движка (hasLayout) не вызывает scrollWidth-фолбэк для off-screen ячеек (0 лишних reflow)', () => {
    const visibleCell = cell('stage', [50]);
    const offscreenCell = document.createElement('span');
    offscreenCell.dataset.cellField = 'stage';
    const offscreenChild = document.createElement('span');
    const scrollWidthSpy = vi.fn(() => 999);
    Object.defineProperty(offscreenChild, 'scrollWidth', {
      configurable: true,
      get: scrollWidthSpy,
    });
    offscreenCell.append(offscreenChild);

    vi.spyOn(visibleCell, 'getBoundingClientRect').mockReturnValue({ width: 130 } as DOMRect);
    vi.spyOn(offscreenCell, 'getBoundingClientRect').mockReturnValue({ width: 0 } as DOMRect);

    const container = table([visibleCell, offscreenCell]);
    expect(measureColumnContents(container)).toEqual({ stage: 130 });
    expect(scrollWidthSpy).not.toHaveBeenCalled();
  });

  it('возвращает null, если колонки нет в DOM', () => {
    expect(measureColumnContent(table([]), 'missing')).toBeNull();
  });
});
