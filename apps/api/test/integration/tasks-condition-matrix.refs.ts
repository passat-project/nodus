import type { MatrixCase, MatrixType } from './tasks-condition-matrix.data.js';

/**
 * Ссылочные, списковые и строковые кейсы матрицы «оператор × тип атрибута» #635/#1748.
 * Вынесены из `tasks-condition-matrix.data.ts` для соблюдения лимита длины файла.
 */

const ITEM_A = 'b0000000-0000-4000-8000-00000000000a';
const ITEM_B = 'b0000000-0000-4000-8000-00000000000b';
const ITEM_C = 'b0000000-0000-4000-8000-00000000000c';
const ITEM_D = 'b0000000-0000-4000-8000-00000000000d';
const DEP_1 = 'd0000000-0000-4000-8000-000000000001';
const DEP_2 = 'd0000000-0000-4000-8000-000000000002';
const PROJ_1 = 'e0000000-0000-4000-8000-000000000001';
const PROJ_2 = 'e0000000-0000-4000-8000-000000000002';
const TASK_1 = 'f0000000-0000-4000-8000-000000000001';
const TASK_2 = 'f0000000-0000-4000-8000-000000000002';
const LETTER_1 = 'f0000000-0000-4000-8000-000000000003';
const LETTER_2 = 'f0000000-0000-4000-8000-000000000004';
const NODE_1 = 'f0000000-0000-4000-8000-000000000005';
const NODE_2 = 'f0000000-0000-4000-8000-000000000006';
const CP_1 = 'a0000000-0000-4000-8000-000000000001';
const CP_2 = 'a0000000-0000-4000-8000-000000000002';

/** Скалярная ссылка (uuid): eq/ne/filled/not_filled + «пусто». */
const REF_OPS = (at: string): MatrixCase[] => [
  { op: 'eq', value: at, expect: { at: true, other: false, absent: false } },
  { op: 'ne', value: at, expect: { at: false, other: true, absent: true } },
  { op: 'eq', value: null, expect: { at: false, other: false, absent: true } },
  { op: 'ne', value: null, expect: { at: true, other: true, absent: false } },
  { op: 'filled', expect: { at: true, other: true, absent: false } },
  { op: 'not_filled', expect: { at: false, other: false, absent: true } },
];

/** Кейсы списковых, ссылочных и служебных строковых типов матрицы. */
export const REF_MATRIX: readonly MatrixType[] = [
  {
    type: 'enum',
    variants: { at: ITEM_A, other: ITEM_B, absent: undefined },
    ops: [
      ...REF_OPS(ITEM_A),
      { op: 'in_any', value: [ITEM_A, ITEM_B], expect: { at: true, other: true, absent: false } },
      { op: 'in_any', value: [ITEM_C], expect: { at: false, other: false, absent: false } },
    ],
  },
  {
    type: 'enum',
    key: 'enum_multi',
    multiple: true,
    variants: {
      at: [ITEM_A, ITEM_B],
      reorder: [ITEM_B, ITEM_A],
      overlap: [ITEM_B, ITEM_C],
      disjoint: [ITEM_C],
      absent: undefined,
      empty: null,
    },
    ops: [
      // eq массивов — поэлементно, порядок значим (общая грамматика значений).
      {
        op: 'eq',
        value: [ITEM_A, ITEM_B],
        expect: {
          at: true,
          reorder: false,
          overlap: false,
          disjoint: false,
          absent: false,
          empty: false,
        },
      },
      {
        op: 'ne',
        value: [ITEM_A, ITEM_B],
        expect: {
          at: false,
          reorder: true,
          overlap: true,
          disjoint: true,
          absent: true,
          empty: true,
        },
      },
      {
        op: 'in_any',
        value: [ITEM_A],
        expect: {
          at: true,
          reorder: true,
          overlap: false,
          disjoint: false,
          absent: false,
          empty: false,
        },
      },
      {
        op: 'in_any',
        value: [ITEM_B, ITEM_C],
        expect: {
          at: true,
          reorder: true,
          overlap: true,
          disjoint: true,
          absent: false,
          empty: false,
        },
      },
      {
        op: 'in_any',
        value: [ITEM_D],
        expect: {
          at: false,
          reorder: false,
          overlap: false,
          disjoint: false,
          absent: false,
          empty: false,
        },
      },
      {
        op: 'filled',
        expect: {
          at: true,
          reorder: true,
          overlap: true,
          disjoint: true,
          absent: false,
          empty: false,
        },
      },
      {
        op: 'not_filled',
        expect: {
          at: false,
          reorder: false,
          overlap: false,
          disjoint: false,
          absent: true,
          empty: true,
        },
      },
    ],
  },
  {
    type: 'user',
    variants: { at: ITEM_A, other: ITEM_B, absent: undefined },
    ops: [
      ...REF_OPS(ITEM_A),
      { op: 'in_any', value: [ITEM_A, ITEM_B], expect: { at: true, other: true, absent: false } },
      { op: 'in_any', value: [ITEM_C], expect: { at: false, other: false, absent: false } },
    ],
  },
  {
    type: 'user',
    key: 'user_multi',
    multiple: true,
    variants: {
      at: [ITEM_A, ITEM_B],
      overlap: [ITEM_B, ITEM_C],
      disjoint: [ITEM_C],
      absent: undefined,
    },
    ops: [
      {
        op: 'eq',
        value: [ITEM_A, ITEM_B],
        expect: { at: true, overlap: false, disjoint: false, absent: false },
      },
      {
        op: 'ne',
        value: [ITEM_A, ITEM_B],
        expect: { at: false, overlap: true, disjoint: true, absent: true },
      },
      {
        op: 'in_any',
        value: [ITEM_A],
        expect: { at: true, overlap: false, disjoint: false, absent: false },
      },
      {
        op: 'in_any',
        value: [ITEM_C],
        expect: { at: false, overlap: true, disjoint: true, absent: false },
      },
      { op: 'filled', expect: { at: true, overlap: true, disjoint: true, absent: false } },
      { op: 'not_filled', expect: { at: false, overlap: false, disjoint: false, absent: true } },
    ],
  },
  {
    type: 'department',
    variants: { at: DEP_1, other: DEP_2, absent: undefined },
    ops: REF_OPS(DEP_1),
  },
  {
    type: 'project',
    variants: { at: PROJ_1, other: PROJ_2, absent: undefined },
    ops: REF_OPS(PROJ_1),
  },
  {
    type: 'counterparty',
    variants: { at: CP_1, other: CP_2, absent: undefined },
    ops: REF_OPS(CP_1),
  },
  {
    type: 'task',
    variants: { at: TASK_1, other: TASK_2, absent: undefined },
    ops: REF_OPS(TASK_1),
  },
  {
    type: 'letter',
    variants: { at: LETTER_1, other: LETTER_2, absent: undefined },
    ops: REF_OPS(LETTER_1),
  },
  {
    type: 'node',
    variants: { at: NODE_1, other: NODE_2, absent: undefined },
    ops: REF_OPS(NODE_1),
  },
  {
    type: 'link',
    variants: {
      at: 'https://example.com/docs/KZH',
      other: '\\\\file.local\\share\\ов1',
      absent: undefined,
    },
    ops: [
      {
        op: 'eq',
        value: 'https://example.com/docs/KZH',
        expect: { at: true, other: false, absent: false },
      },
      {
        op: 'ne',
        value: 'https://example.com/docs/KZH',
        expect: { at: false, other: true, absent: true },
      },
      { op: 'contains', value: 'docs', expect: { at: true, other: false, absent: false } },
      { op: 'not_contains', value: 'docs', expect: { at: false, other: true, absent: true } },
      { op: 'filled', expect: { at: true, other: true, absent: false } },
      { op: 'not_filled', expect: { at: false, other: false, absent: true } },
    ],
  },
  {
    type: 'counter',
    variants: { at: 'Вх-2026/118', other: 'Изм. 3', absent: undefined },
    ops: [
      { op: 'eq', value: 'Вх-2026/118', expect: { at: true, other: false, absent: false } },
      { op: 'ne', value: 'Вх-2026/118', expect: { at: false, other: true, absent: true } },
      { op: 'contains', value: 'вх-2026', expect: { at: true, other: false, absent: false } },
      { op: 'not_contains', value: 'вх-2026', expect: { at: false, other: true, absent: true } },
      { op: 'filled', expect: { at: true, other: true, absent: false } },
      { op: 'not_filled', expect: { at: false, other: false, absent: true } },
    ],
  },
];
