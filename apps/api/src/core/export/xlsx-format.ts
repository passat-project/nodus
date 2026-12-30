import type { Cell } from 'write-excel-file/node';

import { companyTimeZone } from '../time/company-time.js';

/**
 * Общий слой оформления Excel-выгрузок портала (ADR-0061, #1121, #1466):
 * единая палитра «Инструмент», защита от Excel Formula Injection (SEC-13),
 * автофильтр OOXML без дубликата `<definedNames>` (#1350) и базовые фабрики ячеек.
 */
export const XLSX_TONE = {
  primary: '#4B57C8',
  primaryForeground: '#FBFAF8',
  green: '#2F7A1E',
  greenSoft: '#A6C393',
  foreground: '#26272A',
  muted: '#6B6D72',
  border: '#D9D7D2',
} as const;

/** Тонкая сетка таблиц: клеточки листа остаются, но таблицы визуально очерчены. */
export const XLSX_TABLE_BORDER = {
  borderStyle: 'thin',
  borderColor: XLSX_TONE.border,
} as const;

/** Диапазон автофильтра одного листа (имя листа + A1-диапазон). */
export interface AutoFilterRange {
  sheetName: string;
  range: string;
}

/**
 * Подключает автофильтр на выбранные листы и синхронные скрытые имена
 * `_xlnm._FilterDatabase` в `xl/workbook.xml`.
 *
 * По схеме OOXML (ECMA-376 Part 1, §18.2.28) в `<workbook>` допускается
 * не более одного `<definedNames>` (`maxOccurs="1"`), а `write-excel-file`
 * уже генерирует пустой `<definedNames/>` — поэтому заполняем существующий
 * тег вместо вставки дубликата и отбрасываем индексы сверх числа листов (#1350).
 */
export function autoFilterFeature(ranges: Array<AutoFilterRange | null>) {
  return {
    files: {
      transform: {
        'xl/worksheets/sheet{id}.xml': {
          transform: (
            content: string,
            _options: unknown,
            { sheetIndex }: { sheetIndex: number },
          ) => {
            const range = ranges[sheetIndex]?.range;
            if (!range) return content;
            const autoFilter = `</sheetData><autoFilter ref="${xmlEscape(range)}"/>`;
            return content.replace('</sheetData>', () => autoFilter);
          },
        },
        'xl/workbook.xml': {
          transform: (content: string, sheetsOptions?: unknown) => {
            const maxSheets = Array.isArray(sheetsOptions) ? sheetsOptions.length : ranges.length;
            const names = ranges
              .slice(0, maxSheets)
              .map((range, index) =>
                range
                  ? `<definedName name="_xlnm._FilterDatabase" localSheetId="${index}" hidden="1">${xmlEscape(
                      `'${range.sheetName.replace(/'/g, "''")}'!${absoluteRange(range.range)}`,
                    )}</definedName>`
                  : '',
              )
              .join('');
            if (!names) return content;
            return insertDefinedNames(content, names);
          },
        },
      },
    },
  };
}

/** Вставляет `<definedName>` в `xl/workbook.xml` без создания второго `<definedNames>`. */
function insertDefinedNames(workbookXml: string, namesXml: string): string {
  if (/<definedNames\s*\/>/.test(workbookXml)) {
    return workbookXml.replace(
      /<definedNames\s*\/>/,
      () => `<definedNames>${namesXml}</definedNames>`,
    );
  }
  if (workbookXml.includes('</definedNames>')) {
    return workbookXml.replace('</definedNames>', () => `${namesXml}</definedNames>`);
  }
  const definedNames = `<definedNames>${namesXml}</definedNames>`;
  const marker = workbookXml.includes('<calcPr') ? '<calcPr' : '</workbook>';
  return workbookXml.replace(marker, () => `${definedNames}${marker}`);
}

/** Экранирует XML-спецсимволы и вырезает невалидные XML 1.0 символы для безопасной вставки в OOXML. */
export function xmlEscape(value: string): string {
  return stripUnsafeXlsxChars(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/** A1:H3 → $A$1:$H$3: имена `_FilterDatabase` требуют абсолютных ссылок. */
function absoluteRange(range: string): string {
  return range.replace(
    /([A-Z]+)(\d+)/g,
    (_match, column: string, row: string) => `$${column}$${row}`,
  );
}

/** Номер колонки 1-based → буква Excel (1 → A, 27 → AA). */
export function columnLetter(index: number): string {
  let value = index;
  let letters = '';
  while (value > 0) {
    const remainder = (value - 1) % 26;
    letters = String.fromCharCode(65 + remainder) + letters;
    value = Math.floor((value - 1) / 26);
  }
  return letters;
}

/** Форматирует дату и время по часовому поясу компании для шапок выгрузок. */
export function formatXlsxDateTime(at: Date): string {
  return new Intl.DateTimeFormat('ru-RU', {
    timeZone: companyTimeZone(),
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(at);
}

/**
 * Удаляет символы, недопустимые или вырезаемые `write-excel-file` (`removeInvalidXmlCharacters.js`):
 * C0 кроме `\t`/`\n`/`\r`, C1 (`0x7F..0x9F`), непарные суррогаты (`0xD800..0xDFFF`),
 * noncharacters (`0xFDD0..0xFDEF`, `0xFFFD`, `(cp & 0xFFFF) >= 0xFFFE`) и zero-width/BOM/bidi
 * ДО проверки формул, чтобы префикс не вырезался сериализатором с оставлением чистой формулы.
 */
function stripUnsafeXlsxChars(value: string): string {
  let out = '';
  for (const ch of value) {
    const cp = ch.codePointAt(0);
    if (cp === undefined) continue;
    const isRemovedByXml =
      cp <= 0x08 ||
      cp === 0x0b ||
      cp === 0x0c ||
      (cp >= 0x0e && cp <= 0x1f) ||
      (cp >= 0x7f && cp <= 0x9f) ||
      (cp >= 0xd800 && cp <= 0xdfff) ||
      (cp >= 0xfdd0 && cp <= 0xfdef) ||
      cp === 0xfffd ||
      (cp & 0xffff) >= 0xfffe;
    const isInvisiblePrefix =
      (cp >= 0x200b && cp <= 0x200f) ||
      (cp >= 0x202a && cp <= 0x202e) ||
      (cp >= 0x2060 && cp <= 0x206f) ||
      cp === 0xfeff;
    if (!isRemovedByXml && !isInvisiblePrefix) {
      out += ch;
    }
  }
  return out;
}

/**
 * Excel Formula Injection (SEC-13): текст, начинающийся с = + - @ | (в т.ч. после
 * любых пробельных символов и полноширинных форм), исполняется Excel как формула.
 */
const FORMULA_START = /^\s*[=+\-@|＝＋－＠｜]/u;

/** Нейтрализует пользовательский текст от исполнения как Excel-формулы. */
export function excelSafeText(value: string): string {
  const cleaned = stripUnsafeXlsxChars(value);
  return FORMULA_START.test(cleaned) ? `'${cleaned}` : cleaned;
}

/** Заголовок листа отчёта или опроса. */
export function xlsxTitleCell(value: string): Cell {
  return {
    type: String,
    value: excelSafeText(value),
    format: '@',
    fontWeight: 'bold',
    fontSize: 18,
    textColor: XLSX_TONE.primary,
  };
}

/** Метка реквизита в шапке листа. */
export function xlsxLabelCell(value: string): Cell {
  return {
    type: String,
    value: excelSafeText(value),
    format: '@',
    fontWeight: 'bold',
    textColor: XLSX_TONE.muted,
  };
}

/** Значение реквизита в шапке листа. */
export function xlsxValueCell(value: string, emphasis = false): Cell {
  return {
    type: String,
    value: excelSafeText(value),
    format: '@',
    textColor: emphasis ? XLSX_TONE.primary : XLSX_TONE.foreground,
    fontWeight: emphasis ? 'bold' : undefined,
    wrap: true,
  };
}

/** Шапка столбца таблицы в фирменном цвете `--primary`. */
export function xlsxHeaderCell(value: string): Cell {
  return {
    type: String,
    value: excelSafeText(value),
    format: '@',
    fontWeight: 'bold',
    backgroundColor: XLSX_TONE.primary,
    textColor: XLSX_TONE.primaryForeground,
    borderStyle: 'thin',
    borderColor: XLSX_TONE.border,
    wrap: true,
    align: 'center',
    alignVertical: 'center',
  };
}

/** Произвольная текстовая ячейка листа. */
export function xlsxTextCell(
  value: string,
  fill?: string,
  options: { color?: string; italic?: boolean; columnSpan?: number } = {},
): Cell {
  return {
    type: String,
    value: excelSafeText(value),
    format: '@',
    wrap: true,
    backgroundColor: fill,
    textColor: options.color,
    fontStyle: options.italic ? 'italic' : undefined,
    columnSpan: options.columnSpan,
  };
}

/** Произвольная числовая ячейка листа. */
export function xlsxNumberCell(value: number, fill?: string): Cell {
  return { value, type: Number, align: 'right', backgroundColor: fill };
}

/**
 * Ячейка длительности в нативном формате Excel `[h]:mm` (#2070):
 * хранит долю суток (`minutes / 1440`), поэтому Excel отображает часы и минуты
 * без сброса через 24 часа и поддерживает формулы `СУММ()`.
 */
export function xlsxDurationCell(minutes: number, fill?: string): Cell {
  const safe = Number.isFinite(minutes) ? Math.round(minutes) : 0;
  return {
    value: safe / 1440,
    type: Number,
    format: '[h]:mm',
    align: 'right',
    backgroundColor: fill,
  };
}

/** Ячейка таблицы с тонкой границей (текст). */
export function xlsxTableTextCell(
  value: string,
  options: { color?: string; italic?: boolean } = {},
): Cell {
  return { ...xlsxTextCell(value, undefined, options), ...XLSX_TABLE_BORDER };
}

/** Ячейка таблицы с тонкой границей (число). */
export function xlsxTableNumberCell(value: number): Cell {
  return { ...xlsxNumberCell(value), ...XLSX_TABLE_BORDER };
}

/** Ячейка таблицы с тонкой границей (длительность Excel `[h]:mm`, #2070). */
export function xlsxTableDurationCell(minutes: number): Cell {
  return { ...xlsxDurationCell(minutes), ...XLSX_TABLE_BORDER };
}

/** Обрезает строку до `max` Unicode code points, не разрывая суррогатные пары (эмодзи). */
function sliceCodePoints(value: string, max: number): string {
  return Array.from(value).slice(0, max).join('');
}

/** Нормализует базовое имя листа Excel: без невалидных XML-символов, `\/:*?[]`, краевых `'` и зарезервированного `History`. */
function normalizeSheetBaseName(raw: string): string {
  const cleaned = sliceCodePoints(
    stripUnsafeXlsxChars(raw)
      .replace(/[\\/:*?[\]]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/^'+|'+$/g, ''),
    31,
  )
    .trim()
    .replace(/^'+|'+$/g, '');
  if (!cleaned) return 'Лист';
  // Excel запрещает имя листа `History` в любом регистре (ECMA-376 / Excel UI).
  if (cleaned.toLowerCase() === 'history') return 'История';
  return cleaned;
}

/** Безопасное имя листа Excel (≤ 31 символ, без `\/:*?[]`, краевых `'`, `History`, дедупликация суффиксом). */
export function safeXlsxSheetName(raw: string, used: Set<string>): string {
  const base = normalizeSheetBaseName(raw);
  if (!used.has(base.toLowerCase())) {
    used.add(base.toLowerCase());
    return base;
  }
  for (let i = 2; i < 999; i += 1) {
    const suffix = ` (${i})`;
    const prefix = sliceCodePoints(base, Math.max(1, 31 - suffix.length))
      .trim()
      .replace(/^'+|'+$/g, '');
    const candidate = `${prefix || 'Лист'}${suffix}`;
    if (!used.has(candidate.toLowerCase())) {
      used.add(candidate.toLowerCase());
      return candidate;
    }
  }
  const fallback = `Лист ${used.size + 1}`;
  used.add(fallback.toLowerCase());
  return fallback;
}
