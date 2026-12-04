import { CSV_EXPORT } from '@nodus/contracts';

/**
 * CSV выгрузки списков (#435): русский Excel — UTF-8 c BOM, разделитель
 * «;», кавычка по RFC 4180, переводы строк CRLF. Чистая функция: сборка
 * строк — у источника сущности, здесь только формат.
 */

/** Регулярка OWASP CSV-инъекции (SEC-13): ведущие `= + - @ |`, полноширинные
 *  `＝ ＋ － ＠`, либо управляющие пробелы/переводы строк перед опасным символом. */
const CSV_FORMULA_PREFIX_RE = /^(?:[\t\r\n]|[\t\r\n ]*[=+\-@|＝＋－＠])/u;

/** Ячейка CSV: пустая — пусто, число — без кавычек, текст — в кавычках
 *  при любом спецсимволе; `"` удваивается (RFC 4180). Опасные префиксы
 *  экранируются ведущим апострофом (SEC-13). */
export function csvCell(value: string | number | null): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') return formatNumber(value);
  const safe = CSV_FORMULA_PREFIX_RE.test(value) ? `'${value}` : value;
  if (/[;"\r\n]/.test(safe)) return `"${safe.replaceAll('"', '""')}"`;
  return safe;
}

/** Число без экспоненциальной записи (Excel так читает надёжнее). */
function formatNumber(value: number): string {
  if (!Number.isFinite(value)) return '';
  return String(value);
}

/** Форматирует одну строку CSV с разделителем «;» и CRLF (для потоковой сборки, SEC-15). */
export function formatCsvLine(cells: readonly (string | number | null)[]): string {
  return `${cells.map(csvCell).join(CSV_EXPORT.delimiter)}\r\n`;
}

/** Полный CSV: BOM + строки, разделитель «;», CRLF. */
export function buildCsv(
  header: readonly string[],
  rows: readonly (readonly (string | number | null)[])[],
): string {
  const lines = [header, ...rows].map((cells) => cells.map(csvCell).join(CSV_EXPORT.delimiter));
  return `${CSV_EXPORT.bom}${lines.join('\r\n')}\r\n`;
}
