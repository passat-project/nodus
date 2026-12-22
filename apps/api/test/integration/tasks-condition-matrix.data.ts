import type { ConditionFieldOp, CustomFieldType } from '@nodus/contracts';
import { REF_MATRIX } from './tasks-condition-matrix.refs.js';

/**
 * Таблица матрицы «оператор × тип атрибута» общей выборки #635 (данные
 * интеграционного набора tasks-condition-matrix). Ожидания записаны явно
 * для каждой клетки: вариант значения хоста × оператор — кнопка видна
 * (условие истинно) или спрятана. Грани: ключа нет, null в JSONB,
 * массивы и пересечение in_any, деньги с чужой валютой, contains —
 * подстрока и регистр, eq/ne null («пусто»).
 */

export interface MatrixCase {
  op: ConditionFieldOp;
  value?: unknown;
  expect: Record<string, boolean>;
}

export interface MatrixType {
  type: CustomFieldType;
  /** Уникальный ключ строки матрицы (нужен для пар одиночный/множественный одного типа, #1748). */
  key?: string;
  /** Множественный режим (`settings.multiple = true`, #1748). */
  multiple?: boolean;
  /** Варианты значений хостов: ключ → значение; `undefined` — ключа нет. */
  variants: Record<string, unknown | undefined>;
  ops: MatrixCase[];
}

const CUR_1 = 'c0000000-0000-4000-8000-000000000001';
export { CUR_1 };
const CUR_2 = 'c0000000-0000-4000-8000-000000000002';

/** Порядковые операции (number-семантика) на вариантах low/at/high + пусто. */
const ORDER_OPS = (at: unknown): MatrixCase[] => [
  { op: 'eq', value: at, expect: { low: false, at: true, high: false, absent: false } },
  { op: 'ne', value: at, expect: { low: true, at: false, high: true, absent: true } },
  { op: 'eq', value: null, expect: { low: false, at: false, high: false, absent: true } },
  { op: 'ne', value: null, expect: { low: true, at: true, high: true, absent: false } },
  { op: 'gt', value: at, expect: { low: false, at: false, high: true, absent: false } },
  { op: 'gte', value: at, expect: { low: false, at: true, high: true, absent: false } },
  { op: 'lt', value: at, expect: { low: true, at: false, high: false, absent: false } },
  { op: 'lte', value: at, expect: { low: true, at: true, high: false, absent: false } },
  { op: 'filled', expect: { low: true, at: true, high: true, absent: false } },
  { op: 'not_filled', expect: { low: false, at: false, high: false, absent: true } },
];

export const MATRIX: readonly MatrixType[] = [
  {
    type: 'text',
    variants: { exact: 'КЖ1.1 Комплект', other: 'ОВ2', absent: undefined, empty: null },
    ops: [
      {
        op: 'eq',
        value: 'КЖ1.1 Комплект',
        expect: { exact: true, other: false, absent: false, empty: false },
      },
      {
        op: 'ne',
        value: 'КЖ1.1 Комплект',
        expect: { exact: false, other: true, absent: true, empty: true },
      },
      { op: 'eq', value: null, expect: { exact: false, other: false, absent: true, empty: true } },
      { op: 'ne', value: null, expect: { exact: true, other: true, absent: false, empty: false } },
      // Подстрока и регистр: значение с заглавными, искомое — строчными.
      {
        op: 'contains',
        value: 'кж1.1',
        expect: { exact: true, other: false, absent: false, empty: false },
      },
      {
        op: 'not_contains',
        value: 'кж1.1',
        expect: { exact: false, other: true, absent: true, empty: true },
      },
      { op: 'filled', expect: { exact: true, other: true, absent: false, empty: false } },
      { op: 'not_filled', expect: { exact: false, other: false, absent: true, empty: true } },
    ],
  },
  {
    type: 'long_text',
    variants: { exact: 'Комплект КЖ1.1\nВТОРОЙ ЛИСТ', other: 'Смета', absent: undefined },
    ops: [
      {
        op: 'eq',
        value: 'Комплект КЖ1.1\nВТОРОЙ ЛИСТ',
        expect: { exact: true, other: false, absent: false },
      },
      {
        op: 'ne',
        value: 'Комплект КЖ1.1\nВТОРОЙ ЛИСТ',
        expect: { exact: false, other: true, absent: true },
      },
      {
        op: 'contains',
        value: 'второй лист',
        expect: { exact: true, other: false, absent: false },
      },
      {
        op: 'not_contains',
        value: 'второй лист',
        expect: { exact: false, other: true, absent: true },
      },
      { op: 'filled', expect: { exact: true, other: true, absent: false } },
      { op: 'not_filled', expect: { exact: false, other: false, absent: true } },
    ],
  },
  {
    type: 'number',
    variants: { low: 3, at: 5, high: 10, absent: undefined },
    ops: ORDER_OPS(5),
  },
  {
    type: 'money',
    variants: {
      low: { amount: 50, currencyId: CUR_1 },
      at: { amount: 100, currencyId: CUR_1 },
      high: { amount: 150, currencyId: CUR_1 },
      otherCur: { amount: 100, currencyId: CUR_2 },
      absent: undefined,
    },
    ops: [
      {
        op: 'eq',
        value: { amount: 100, currencyId: CUR_1 },
        expect: { low: false, at: true, high: false, otherCur: false, absent: false },
      },
      {
        op: 'ne',
        value: { amount: 100, currencyId: CUR_1 },
        expect: { low: true, at: false, high: true, otherCur: true, absent: true },
      },
      {
        op: 'eq',
        value: null,
        expect: { low: false, at: false, high: false, otherCur: false, absent: true },
      },
      {
        op: 'ne',
        value: null,
        expect: { low: true, at: true, high: true, otherCur: true, absent: false },
      },
      // Чужая валюта несравнима: порядок — ложь даже при равной сумме.
      {
        op: 'gt',
        value: { amount: 100, currencyId: CUR_1 },
        expect: { low: false, at: false, high: true, otherCur: false, absent: false },
      },
      {
        op: 'gte',
        value: { amount: 100, currencyId: CUR_1 },
        expect: { low: false, at: true, high: true, otherCur: false, absent: false },
      },
      {
        op: 'lt',
        value: { amount: 100, currencyId: CUR_1 },
        expect: { low: true, at: false, high: false, otherCur: false, absent: false },
      },
      {
        op: 'lte',
        value: { amount: 100, currencyId: CUR_1 },
        expect: { low: true, at: true, high: false, otherCur: false, absent: false },
      },
      { op: 'filled', expect: { low: true, at: true, high: true, otherCur: true, absent: false } },
      {
        op: 'not_filled',
        expect: { low: false, at: false, high: false, otherCur: false, absent: true },
      },
    ],
  },
  {
    type: 'date',
    variants: { low: '2026-01-15', at: '2026-03-15', high: '2026-06-01', absent: undefined },
    ops: ORDER_OPS('2026-03-15'),
  },
  {
    type: 'datetime',
    variants: {
      low: '2026-01-15T08:00:00.000Z',
      at: '2026-03-15T10:30:00.000Z',
      high: '2026-06-01T23:59:59.000Z',
      absent: undefined,
    },
    ops: ORDER_OPS('2026-03-15T10:30:00.000Z'),
  },
  {
    type: 'duration',
    variants: { low: 30, at: 60, high: 120, absent: undefined },
    ops: ORDER_OPS(60),
  },
  {
    type: 'bool',
    variants: { at: true, absent: undefined },
    ops: [
      { op: 'eq', value: true, expect: { at: true, absent: false } },
      { op: 'ne', value: true, expect: { at: false, absent: true } },
      { op: 'eq', value: null, expect: { at: false, absent: true } },
      { op: 'ne', value: null, expect: { at: true, absent: false } },
      { op: 'filled', expect: { at: true, absent: false } },
      { op: 'not_filled', expect: { at: false, absent: true } },
    ],
  },
  ...REF_MATRIX,
];
