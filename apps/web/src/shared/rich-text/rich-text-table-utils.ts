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
    .map((row) => row.map((cell) => cell.replaceAll('\t', ' ').replaceAll('\n', ' ')).join('\t'))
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
          `<tr>${row.map((c) => `<${cellTag}>${escapeTableHtml(c)}</${cellTag}>`).join('')}</tr>`,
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
