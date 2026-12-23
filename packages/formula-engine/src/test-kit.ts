import type {
  FormulaAggregateFrom,
  FormulaNode,
  FormulaSource,
  RecordUserRole,
} from '@nodus/contracts';

import type { FormulaFieldMeta, FormulaRecord, FormulaResolver, FormulaValue } from './types.js';

/** Фикстуры тестов движка: запись-значения, резолвер источников и выборок,
 *  короткие конструкторы AST. Не входит в сборку пакета. */

export function record(
  values: Record<number, FormulaValue>,
  system?: Record<string, FormulaValue | undefined>,
): FormulaRecord {
  return {
    value: (number) => values[number],
    ...(system ? { system: (key) => system[key] } : {}),
  };
}

/** Приводит объект значений или готовый `FormulaRecord` к записи резолвера. */
function asRecord(input: FormulaRecord | Record<number, FormulaValue>): FormulaRecord {
  return typeof (input as FormulaRecord).value === 'function'
    ? (input as FormulaRecord)
    : record(input as Record<number, FormulaValue>);
}

export function resolver(opts: {
  self?: Record<number, FormulaValue> | FormulaRecord;
  parent?: Record<number, FormulaValue> | FormulaRecord | null;
  company?: Record<number, FormulaValue> | FormulaRecord;
  project?: Record<number, FormulaValue> | FormulaRecord;
  ref?: Record<number, FormulaValue> | FormulaRecord | null;
  currentUser?: Record<number, FormulaValue> | FormulaRecord | null;
  recordUsers?: Partial<
    Record<RecordUserRole, Record<number, FormulaValue> | FormulaRecord | null>
  >;
  selections?: Partial<Record<string, Record<number, FormulaValue>[]>>;
}): FormulaResolver {
  const single = (source: FormulaSource): FormulaRecord | null => {
    switch (source.kind) {
      case 'self':
        return asRecord(opts.self ?? {});
      case 'parent_task':
        return opts.parent === undefined || opts.parent === null ? null : asRecord(opts.parent);
      case 'company':
        return asRecord(opts.company ?? {});
      case 'project':
        return asRecord(opts.project ?? {});
      case 'ref_field':
        return opts.ref === undefined || opts.ref === null ? null : asRecord(opts.ref);
      case 'folder_nearest':
        return asRecord(opts.self ?? {});
      case 'current_user':
        return opts.currentUser === undefined || opts.currentUser === null
          ? null
          : asRecord(opts.currentUser);
      case 'record_user': {
        const target = opts.recordUsers?.[source.role];
        return target === undefined || target === null ? null : asRecord(target);
      }
      default:
        return null;
    }
  };
  return {
    single: single as FormulaResolver['single'],
    select: (from: FormulaAggregateFrom) => {
      if (from.kind === 'folder_chain') {
        return (opts.selections?.['chain'] ?? []).map((row) => record(row));
      }
      const key =
        from.selector.kind === 'relations'
          ? `relations:${from.selector.relation}:${from.selector.direction}`
          : from.selector.kind;
      return (opts.selections?.[key] ?? []).map((row) => record(row));
    },
  };
}

export const self = (number: number, name = 'Атрибут'): FormulaNode => ({
  kind: 'field',
  source: { kind: 'self' },
  number,
  name,
});

export const lit = (value: number | string | boolean): FormulaNode => ({ kind: 'literal', value });

export const op = (
  opName: Extract<FormulaNode, { kind: 'op' }>['op'],
  left: FormulaNode,
  right: FormulaNode,
): FormulaNode => ({
  kind: 'op',
  op: opName,
  args: [left, right],
});

export const meta = (
  ...fields: [number, FormulaFieldMeta['type'], boolean?][]
): { byNumber: Map<number, FormulaFieldMeta> } => ({
  byNumber: new Map(
    fields.map(([number, type, multiple]) => [
      number,
      { number, type, ...(multiple ? { multiple } : {}) },
    ]),
  ),
});
