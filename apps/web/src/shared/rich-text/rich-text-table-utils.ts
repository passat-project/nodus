/** Данные о размере таблицы для бейджа и включения липкой первой колонки. */
export interface TableDimensions {
  rows: number;
  cols: number;
}

/** Состояние переполнения контейнера прокрутки для показа подсказок по краям. */
export interface ScrollOverflow {
  left: boolean;
  right: boolean;
  bottom: boolean;
}

/**
 * Excel/Calc Formula Injection (SEC-13): символы запуска формулы, в т.ч. после
 * ведущих пробелов/табов/переводов строк и в полноширинной форме.
 */
const ALWAYS_FORMULA_START_RE = /^[\t\r\n ]*[=@|＝＠]/u;
const SIGN_FORMULA_START_RE = /^[\t\r\n ]*[+\-＋－]/u;
/** Безопасные значения со знаком: международный телефон (`+375 (29) 111-22-33`) или простое число (`-42`, `-3,14`). */
const SAFE_PHONE_RE = /^\s*\+[\d\s()-]{6,22}\s*$/u;
const SAFE_NUMBER_RE = /^\s*-?\d+(?:[.,]\d+)?\s*$/u;

/** Проверяет, опасна ли ячейка как формула при вставке в Excel/Google Таблицы/1С. */
function isPotentialFormulaCell(value: string): boolean {
  if (ALWAYS_FORMULA_START_RE.test(value)) return true;
  if (!SIGN_FORMULA_START_RE.test(value)) return false;
  return !SAFE_PHONE_RE.test(value) && !SAFE_NUMBER_RE.test(value);
}

/** Нейтрализует формульный префикс ведущим апострофом (SEC-13), не портя обычные телефоны и числа. */
export function spreadsheetSafeCell(value: string): string {
  return isPotentialFormulaCell(value) ? `'${value}` : value;
}

/** Экранирует спецсимволы HTML для безопасной сериализации ячеек при копировании. */
export function escapeTableHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

/** Извлекает матрицу строк и ячеек из отрендеренного DOM-элемента таблицы. */
export function readTableMatrix(table: HTMLTableElement): {
  headerRows: string[][];
  bodyRows: string[][];
  cols: number;
} {
  const headerRows: string[][] = [];
  const bodyRows: string[][] = [];
  let maxCols = 0;

  const collect = (section: HTMLTableSectionElement | null, target: string[][]) => {
    if (!section) return;
    for (const row of Array.from(section.rows)) {
      const cells = Array.from(row.cells).map((cell) =>
        (cell.textContent ?? '').replace(/\s+/gu, ' ').trim(),
      );
      if (cells.length > maxCols) maxCols = cells.length;
      target.push(cells);
    }
  };

  collect(table.tHead, headerRows);
  for (const body of Array.from(table.tBodies)) {
    collect(body, bodyRows);
  }
  collect(table.tFoot, bodyRows);

  return { headerRows, bodyRows, cols: maxCols };
}

/**
 * Копирует таблицу в буфер обмена в двух форматах одновременно:
 * - `text/plain`: TSV (удобно вставлять в Excel, Google Таблицы, 1С);
 * - `text/html`: чистая экранированная `<table>` (Word, Outlook, Notion, чат).
 */
export async function copyTableToClipboard(table: HTMLTableElement): Promise<boolean> {
  const { headerRows, bodyRows } = readTableMatrix(table);
  const allRows = [...headerRows, ...bodyRows];
  if (allRows.length === 0) return false;

  const tsv = allRows
    .map((row) =>
      row
        .map((cell) => spreadsheetSafeCell(cell.replaceAll('\t', ' ').replaceAll('\n', ' ')))
        .join('\t'),
    )
    .join('\n');

  const renderSection = (
    rows: string[][],
    tag: 'thead' | 'tbody',
    cellTag: 'th' | 'td',
  ): string => {
    if (rows.length === 0) return '';
    const body = rows
      .map(
        (row) =>
          `<tr>${row
            .map((c) => {
              const safe = spreadsheetSafeCell(c);
              const attr = safe !== c ? ' style="mso-number-format:\'\\@\'"' : '';
              return `<${cellTag}${attr}>${escapeTableHtml(safe)}</${cellTag}>`;
            })
            .join('')}</tr>`,
      )
      .join('');
    return `<${tag}>${body}</${tag}>`;
  };
  const html = `<table>${renderSection(headerRows, 'thead', 'th')}${renderSection(bodyRows, 'tbody', 'td')}</table>`;

  try {
    if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
      await navigator.clipboard.write([
        new ClipboardItem({
          'text/plain': new Blob([tsv], { type: 'text/plain' }),
          'text/html': new Blob([html], { type: 'text/html' }),
        }),
      ]);
      return true;
    }
  } catch {
    // Фоллбэк на plain-text, если браузер/WebView запретил запись text/html.
  }

  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(tsv);
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

/** Вычисляет активные стороны переполнения прокручиваемого контейнера. */
export function measureTableOverflow(el: HTMLDivElement): ScrollOverflow {
  const maxX = Math.max(0, el.scrollWidth - el.clientWidth);
  const maxY = Math.max(0, el.scrollHeight - el.clientHeight);
  return {
    left: el.scrollLeft > 2,
    right: maxX - el.scrollLeft > 2,
    bottom: maxY - el.scrollTop > 2,
  };
}
