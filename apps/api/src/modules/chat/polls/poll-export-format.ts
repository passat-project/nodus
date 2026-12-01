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
  greenSoft: '#EFFDDE',
  foreground: '#26272A',
  muted: '#6B6D72',
  border: '#D9D7D2',
} as const;

/** Тонкая сетка таблиц: клеточки листа остаются, но таблицы читаются. */
const TABLE_BORDER = { borderStyle: 'thin', borderColor: TONE.border } as const;

/** autoFilter — после sheetData и до mergeCells (порядок OOXML). */
export function autoFilterFeature(ranges: Array<string | null>) {
  return {
    files: {
      transform: {
        'xl/worksheets/sheet{id}.xml': {
          transform: (
            content: string,
            _options: unknown,
            { sheetIndex }: { sheetIndex: number },
          ) => {
            const range = ranges[sheetIndex];
            if (!range) return content;
            return content.replace('</sheetData>', `</sheetData><autoFilter ref="${range}"/>`);
          },
        },
      },
    },
  };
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
  }).format(at);
}

export function titleCell(value: string): Cell {
  return { value, fontWeight: 'bold', fontSize: 18, textColor: TONE.primary };
}

/** Вопрос как «пузырь»: светло-зелёная плашка своих сообщений. */
export function questionCell(value: string): Cell {
  return {
    value,
    fontWeight: 'bold',
    fontSize: 13,
    textColor: TONE.foreground,
    backgroundColor: TONE.greenSoft,
    wrap: true,
    columnSpan: 3,
    alignVertical: 'center',
    height: 26,
  };
}

export function labelCell(value: string): Cell {
  return { value, fontWeight: 'bold', textColor: TONE.muted };
}

export function valueCell(value: string, emphasis = false): Cell {
  return {
    value,
    textColor: emphasis ? TONE.primary : TONE.foreground,
    fontWeight: emphasis ? 'bold' : undefined,
    wrap: true,
  };
}

export function headerCell(value: string): Cell {
  return {
    value,
    fontWeight: 'bold',
    backgroundColor: TONE.primary,
    textColor: TONE.primaryForeground,
    borderStyle: 'thin',
    borderColor: TONE.border,
    wrap: true,
    align: 'center',
    alignVertical: 'center',
    height: 24,
  };
}

export function textCell(
  value: string,
  fill?: string,
  options: { color?: string; italic?: boolean } = {},
): Cell {
  return {
    value,
    wrap: true,
    backgroundColor: fill,
    textColor: options.color,
    fontStyle: options.italic ? 'italic' : undefined,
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
