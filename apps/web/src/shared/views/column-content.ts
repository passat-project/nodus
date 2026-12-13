import { uiPx } from '../ui/ui-scale.js';

/**
 * Замер содержимого колонок журнала (#937, #1490). Общий источник для
 * автоподбора двойным кликом (`use-autofit-column`) и авто-раскладки ширин
 * (`use-fitted-columns`).
 *
 * В реальном браузере замер выполняется батчем через временный
 * `width: max-content` (1 общий reflow, синхронный откат в `finally` до
 * отрисовки кадра): это точно измеряет вложенный `truncate` (`DeadlineChip`,
 * атрибуты), `<svg>`-иконки, `paddingLeft` вложенности, текстовые узлы и не
 * раздувает колонки с `flex-1` обёртками. В jsdom, где нет layout-движка
 * (`getBoundingClientRect().width === 0`), работает фолбэк по сумме
 * `scrollWidth` прямых детей ячейки + зазоры + боковые отступы.
 */

/** Зазор между детьми ячейки (`gap-2` внутри ячейки), design-px. */
const CELL_CHILD_GAP = uiPx(8);

/** «Дыхание» колонки сверх ширины содержимого (воздух справа/слева). */
export const COLUMN_BREATHING = uiPx(24);

/** Место под ручку ресайза в правом краю хедера (она absolute, места не
 *  занимает, но текст не должен упираться в неё). */
const RESIZER_ROOM = uiPx(12);

/** Место под стрелку сортировки: она появляется по клику, а колонка не
 *  должна от этого обрезать свой заголовок. */
const SORT_ARROW_ROOM = uiPx(16);

/** Лимит строк при разовом автоподборе одной колонки двойным кликом:
 *  достаточно для всех видимых и соседних загруженных строк без фризов. */
const AUTOFIT_CELL_LIMIT = 200;

/** Безопасное экранирование id поля для CSS-селектора `[data-*-field="..."]`. */
function escapeAttrValue(value: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
    return CSS.escape(value);
  }
  return value.replace(/["\\]/g, '\\$&');
}

/** Боковые инлайн-отступы элемента (например, отступ глубины в «Структуре»). */
function inlinePaddingX(element: HTMLElement): number {
  const left = Number.parseFloat(element.style.paddingLeft) || 0;
  const right = Number.parseFloat(element.style.paddingRight) || 0;
  return left + right;
}

/** Ширина содержимого набора элементов (фолбэк для jsdom без layout). */
function contentWidth(children: readonly Element[]): number {
  let content = 0;
  for (const child of children) content += (child as HTMLElement).scrollWidth;
  return content + Math.max(0, children.length - 1) * CELL_CHILD_GAP;
}

/** Ширина содержимого ячейки по `scrollWidth` детей и боковым отступам, px. */
export function cellContentWidth(cell: HTMLElement): number {
  return contentWidth([...cell.children]) + inlinePaddingX(cell);
}

/** Дети заголовка без ручки ресайза: её место считаем отдельной константой. */
function contentChildren(cell: HTMLElement): Element[] {
  return [...cell.children].filter((child) => child.getAttribute('role') !== 'separator');
}

/** Резерв ширины в заголовке под ручку ресайза и стрелку сортировки. */
function headerExtraRoom(header: HTMLElement, measuredViaLayout: boolean): number {
  const hasResizer = header.querySelector('[role="separator"]') !== null;
  const isSortable = header.tabIndex === 0;
  const hasActiveSortArrow = header.hasAttribute('aria-sort');
  return (
    (hasResizer ? RESIZER_ROOM : 0) +
    // При layout-замере (max-content) видимая стрелка сортировки уже входит в ширину хедера;
    // резервируем место только если стрелка ещё не показана (либо в jsdom-фолбэке).
    (isSortable && (!measuredViaLayout || !hasActiveSortArrow) ? SORT_ARROW_ROOM : 0)
  );
}

/** Сохранённые инлайн-стили элемента на время синхронного `max-content`-замера. */
interface SavedInlineStyle {
  element: HTMLElement;
  width: string;
  maxWidth: string;
  overflow: string;
}

/** Сохранённый `content-visibility` строки на время автоподбора двойным кликом. */
interface SavedRowVisibility {
  row: HTMLElement;
  contentVisibility: string;
}

/**
 * Измеряет естественную однострочную ширину группы элементов одним reflow-проходом
 * (FastDOM: write all → read all → restore all). Возвращает пары `{ width, viaLayout }`.
 */
function measureElementsNaturalWidth(
  elements: readonly HTMLElement[],
  { revealSkippedRows = false }: { revealSkippedRows?: boolean } = {},
): Array<{ width: number; viaLayout: boolean }> {
  if (elements.length === 0) return [];

  const savedStyles: SavedInlineStyle[] = [];
  const savedRows: SavedRowVisibility[] = [];
  const seenRows = new Set<HTMLElement>();

  try {
    // Pass 1 (Write): переводим измеряемые ячейки в естественную ширину `max-content`.
    for (const element of elements) {
      if (revealSkippedRows) {
        const row = element.closest<HTMLElement>('[role="row"]');
        if (row && !seenRows.has(row)) {
          seenRows.add(row);
          savedRows.push({ row, contentVisibility: row.style.contentVisibility });
          row.style.contentVisibility = 'visible';
        }
      }
      savedStyles.push({
        element,
        width: element.style.width,
        maxWidth: element.style.maxWidth,
        overflow: element.style.overflow,
      });
      element.style.width = 'max-content';
      element.style.maxWidth = 'none';
      element.style.overflow = 'visible';
    }

    // Pass 2 (Read): один общий layout reflow на все элементы.
    return elements.map((element) => {
      if (element.childNodes.length === 0) return { width: 0, viaLayout: false };
      const rectWidth = element.getBoundingClientRect().width;
      if (rectWidth > 0) return { width: rectWidth, viaLayout: true };
      return { width: 0, viaLayout: false };
    });
  } finally {
    // Pass 3 (Write): синхронно возвращаем исходные инлайн-стили до paint/ResizeObserver.
    for (const saved of savedStyles) {
      saved.element.style.width = saved.width;
      saved.element.style.maxWidth = saved.maxWidth;
      saved.element.style.overflow = saved.overflow;
    }
    for (const saved of savedRows) {
      saved.row.style.contentVisibility = saved.contentVisibility;
    }
  }
}

/**
 * Измеряет максимальную нужную ширину содержимого ОДНОЙ колонки (`fieldId`),
 * включая все ячейки данных `[data-cell-field]` (до `cellLimit`) и заголовок
 * `[data-header-field]` (с резервом под ручку и стрелку сортировки).
 *
 * Возвращает `null`, если в контейнере нет ни одной ячейки/заголовка этой колонки.
 */
export function measureColumnContent(
  container: HTMLElement,
  fieldId: string,
  cellLimit = AUTOFIT_CELL_LIMIT,
): number | null {
  const escaped = escapeAttrValue(fieldId);
  const allCells = container.querySelectorAll<HTMLElement>(`[data-cell-field="${escaped}"]`);
  const cells: HTMLElement[] = [];
  for (const cell of allCells) {
    cells.push(cell);
    if (cells.length >= cellLimit) break;
  }
  const header = container.querySelector<HTMLElement>(`[data-header-field="${escaped}"]`);
  if (cells.length === 0 && !header) return null;

  const targets = header ? [...cells, header] : cells;
  const measured = measureElementsNaturalWidth(targets, { revealSkippedRows: true });
  // Наличие реального layout-движка определяем на уровне всего батча: в браузере
  // видимые ячейки/заголовок дают rectWidth > 0, поэтому для off-screen строк
  // (`content-visibility: auto`) и пустых ячеек НЕ вызываем scrollWidth-фолбэк
  // (иначе после отката стилей в finally произойдёт второй синхронный reflow).
  const hasLayout = measured.some((item) => item.viaLayout);

  let max = 0;
  for (let i = 0; i < cells.length; i += 1) {
    const item = measured[i];
    const width = hasLayout ? (item?.width ?? 0) : cellContentWidth(cells[i]!);
    if (width > max) max = width;
  }

  if (header) {
    const item = measured[cells.length];
    const baseWidth = hasLayout
      ? (item?.width ?? 0)
      : contentWidth(contentChildren(header)) + inlinePaddingX(header);
    const headerWidth = baseWidth + headerExtraRoom(header, hasLayout);
    if (headerWidth > max) max = headerWidth;
  }

  return max;
}

/**
 * Максимум нужной ширины по всем колонкам (id поля → px): данные строк И
 * заголовок — верхний регистр заголовка шире значения ячейки, и обрезанное
 * «ДАТА РЕГИСТРАЦ…» над полной датой читалось багом.
 *
 * `null` — ячеек ещё нет (первый кадр/пустой журнал): раскладку трогать
 * нечем и незачем. `cellLimit` ограничивает проход: на тысячах строк первых
 * 3000 ячеек (обычно десятки строк) достаточно, колонка меряется по максимуму.
 */
export function measureColumnContents(
  container: HTMLElement,
  cellLimit = 3000,
): Record<string, number> | null {
  const allCells = container.querySelectorAll<HTMLElement>('[data-cell-field]');
  if (allCells.length === 0) return null;

  const cells: HTMLElement[] = [];
  for (const cell of allCells) {
    cells.push(cell);
    if (cells.length >= cellLimit) break;
  }
  const headers = [...container.querySelectorAll<HTMLElement>('[data-header-field]')];

  const targets = [...cells, ...headers];
  const measured = measureElementsNaturalWidth(targets);
  const hasLayout = measured.some((item) => item.viaLayout);

  const contents: Record<string, number> = {};
  const remember = (id: string | undefined, width: number) => {
    if (id) contents[id] = Math.max(contents[id] ?? 0, width);
  };

  for (let i = 0; i < cells.length; i += 1) {
    const cell = cells[i]!;
    const item = measured[i];
    const width = hasLayout ? (item?.width ?? 0) : cellContentWidth(cell);
    remember(cell.dataset.cellField, width);
  }

  for (let i = 0; i < headers.length; i += 1) {
    const header = headers[i]!;
    const item = measured[cells.length + i];
    const baseWidth = hasLayout
      ? (item?.width ?? 0)
      : contentWidth(contentChildren(header)) + inlinePaddingX(header);
    remember(header.dataset.headerField, baseWidth + headerExtraRoom(header, hasLayout));
  }

  return contents;
}
