import type { Cell } from 'write-excel-file/node';

import { companyTimeZone } from '../../../core/time/company-time.js';

/**
 * Оформление Excel-выгрузки опроса (#1121) в тонах портала: индиго действий
 * (`--primary`), светло-зелёная плашка своих сообщений (`--bubble-out`) и
 * тёплая нейтраль. Вынесено из сервиса (I5): сервис — сбор данных, здесь —
 * только стили/служебные преобразования листа.
 */
export const TONE = {
  primary: '#4B57C8',
  primaryForeground: '#FBFAF8',
  green: '#2F7A1E',
  greenSoft: '#A6C393',
  foreground: '#26272A',
  muted: '#6B6D72',
  border: '#D9D7D2',
} as const;

/** Тонкая сетка таблиц: клеточки листа остаются, но таблицы читаются. */
const TABLE_BORDER = { borderStyle: 'thin', borderColor: TONE.border } as const;

/** autoFilter — после sheetData и до mergeCells (порядок OOXML); диапазоны
 *  только по листам с данными. Excel ждёт и скрытое имя `_FilterDatabase`
 *  в workbook.xml — без него сортировка фильтра ведёт себя непредсказуемо. */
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
            // Ограничиваем индексы фактическим числом листов книги, чтобы
            // не создать битую ссылку `localSheetId` на отсутствующий лист.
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

/**
 * Вставляет элементы `<definedName>` в `xl/workbook.xml` без создания
 * второго `<definedNames>`: заполняет пустой `<definedNames/>`, дописывает
 * в уже открытый `<definedNames>...</definedNames>` или добавляет блок
 * перед `<calcPr`/`</workbook>`. Использует callback в `replace`, чтобы
 * спецпоследовательности `$` в тексте формулы не искажались.
 */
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

function xmlEscape(value: string): string {
  return value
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

export function formatDateTime(at: Date): string {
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

/** Excel Formula Injection (SEC-13): текст, начинающийся с = + - @ | (в т.ч. после
 *  пробелов/табов/переводов строк и полноширинных форм), исполняется как формула. */
const FORMULA_START = /^[\t\r\n ]*[=+\-@|＝＋－＠]/u;

export function excelSafeText(value: string): string {
  return FORMULA_START.test(value) ? `'${value}` : value;
}

export function titleCell(value: string): Cell {
  return {
    value: excelSafeText(value),
    format: '@',
    fontWeight: 'bold',
    fontSize: 18,
    textColor: TONE.primary,
  };
}

/** Вопрос как «пузырь»: зелёная плашка своих сообщений. */
export function questionCell(value: string): Cell {
  return {
    value: excelSafeText(value),
    format: '@',
    fontWeight: 'bold',
    fontSize: 13,
    textColor: TONE.foreground,
    backgroundColor: TONE.greenSoft,
    wrap: true,
    columnSpan: 3,
    alignVertical: 'center',
  };
}

export function labelCell(value: string): Cell {
  return { value: excelSafeText(value), format: '@', fontWeight: 'bold', textColor: TONE.muted };
}

export function valueCell(value: string, emphasis = false): Cell {
  return {
    value: excelSafeText(value),
    format: '@',
    textColor: emphasis ? TONE.primary : TONE.foreground,
    fontWeight: emphasis ? 'bold' : undefined,
    wrap: true,
  };
}

export function headerCell(value: string): Cell {
  return {
    value: excelSafeText(value),
    format: '@',
    fontWeight: 'bold',
    backgroundColor: TONE.primary,
    textColor: TONE.primaryForeground,
    borderStyle: 'thin',
    borderColor: TONE.border,
    wrap: true,
    align: 'center',
    alignVertical: 'center',
  };
}

export function textCell(
  value: string,
  fill?: string,
  options: { color?: string; italic?: boolean; columnSpan?: number } = {},
): Cell {
  return {
    value: excelSafeText(value),
    format: '@',
    wrap: true,
    backgroundColor: fill,
    textColor: options.color,
    fontStyle: options.italic ? 'italic' : undefined,
    columnSpan: options.columnSpan,
  };
}

export function numberCell(value: number, fill?: string): Cell {
  return { value, type: Number, align: 'right', backgroundColor: fill };
}

/** Ячейка таблицы с тонкой границей (сетка листа сохраняется). */
export function tableTextCell(
  value: string,
  options: { color?: string; italic?: boolean } = {},
): Cell {
  return { ...textCell(value, undefined, options), ...TABLE_BORDER };
}

export function tableNumberCell(value: number): Cell {
  return { ...numberCell(value), ...TABLE_BORDER };
}

export function optionTextCell(value: string): Cell {
  return tableTextCell(value);
}

export function optionCountCell(value: number): Cell {
  return tableNumberCell(value);
}

export function optionShareCell(value: number): Cell {
  return {
    value,
    type: Number,
    format: '0.0%',
    align: 'right',
    textColor: TONE.green,
    fontWeight: 'bold',
    ...TABLE_BORDER,
  };
}

/** 1/0 в «Голосах»: выбранный вариант — зелёный, невыбранный — без заливки. */
export function markCell(value: boolean): Cell {
  return {
    value: value ? 1 : 0,
    type: Number,
    align: 'center',
    backgroundColor: value ? TONE.greenSoft : undefined,
    textColor: value ? TONE.green : TONE.muted,
    fontWeight: value ? 'bold' : undefined,
    ...TABLE_BORDER,
  };
}
