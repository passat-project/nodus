import type { Cell } from 'write-excel-file/node';

import {
  XLSX_TABLE_BORDER,
  XLSX_TONE,
  autoFilterFeature,
  columnLetter,
  excelSafeText,
  formatXlsxDateTime,
  xlsxHeaderCell,
  xlsxLabelCell,
  xlsxNumberCell,
  xlsxTableNumberCell,
  xlsxTableTextCell,
  xlsxTextCell,
  xlsxTitleCell,
  xlsxValueCell,
  type AutoFilterRange,
} from '../../../core/export/xlsx-format.js';

/**
 * Оформление Excel-выгрузки опроса (#1121, ADR-0061): общие примитивы
 * реэкспортируются из `core/export/xlsx-format.ts`, здесь остаются только
 * доменные ячейки опросов.
 */
export const TONE = XLSX_TONE;
export type { AutoFilterRange };
export {
  autoFilterFeature,
  columnLetter,
  excelSafeText,
  formatXlsxDateTime as formatDateTime,
  xlsxHeaderCell as headerCell,
  xlsxLabelCell as labelCell,
  xlsxNumberCell as numberCell,
  xlsxTableNumberCell as tableNumberCell,
  xlsxTableTextCell as tableTextCell,
  xlsxTextCell as textCell,
  xlsxTitleCell as titleCell,
  xlsxValueCell as valueCell,
};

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

/** Текст варианта ответа в таблице итогов опроса. */
export function optionTextCell(value: string): Cell {
  return xlsxTableTextCell(value);
}

/** Число голосов за вариант ответа в таблице итогов опроса. */
export function optionCountCell(value: number): Cell {
  return xlsxTableNumberCell(value);
}

/** Доля голосов варианта в процентах (`0.0%`). */
export function optionShareCell(value: number): Cell {
  return {
    value,
    type: Number,
    format: '0.0%',
    align: 'right',
    textColor: TONE.green,
    fontWeight: 'bold',
    ...XLSX_TABLE_BORDER,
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
    ...XLSX_TABLE_BORDER,
  };
}
