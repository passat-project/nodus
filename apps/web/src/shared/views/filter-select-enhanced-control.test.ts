import { describe, expect, it } from 'vitest';
import { ui } from '@nodus/contracts';

import {
  buildSelectFilterValue,
  extractSelectValues,
  formatMultiSelectSummary,
  resolveMultiSelectOp,
} from './filter-select-enhanced-control.js';

describe('filter-select-enhanced-control helpers (#1962)', () => {
  it('извлекает одиночные и множественные значения из FilterValue', () => {
    expect(extractSelectValues(undefined)).toEqual([]);
    expect(extractSelectValues('s1')).toEqual(['s1']);
    expect(extractSelectValues({ __cond: true, op: 'ne', value: 's1' })).toEqual(['s1']);
    expect(extractSelectValues({ __cond: true, op: 'in', value: ['s1', 's2', 's3'] })).toEqual([
      's1',
      's2',
      's3',
    ]);
  });

  it('собирает каноничный FilterValue для 0, 1 и нескольких значений', () => {
    expect(buildSelectFilterValue('in', [])).toBeUndefined();
    expect(buildSelectFilterValue('in', ['s1'])).toBe('s1');
    expect(buildSelectFilterValue('not_in', ['s1'])).toEqual({
      __cond: true,
      op: 'ne',
      value: 's1',
    });
    expect(buildSelectFilterValue('in', ['s1', 's2'])).toEqual({
      __cond: true,
      op: 'in',
      value: ['s1', 's2'],
    });
    expect(buildSelectFilterValue('not_in', ['s1', 's2'])).toEqual({
      __cond: true,
      op: 'not_in',
      value: ['s1', 's2'],
    });
  });

  it('нормализует оператор и форматирует сводку для мобильного триггера', () => {
    expect(resolveMultiSelectOp({ __cond: true, op: 'ne', value: 's1' }, null)).toBe('not_in');
    expect(resolveMultiSelectOp({ __cond: true, op: 'in', value: ['s1', 's2'] }, null)).toBe('in');
    expect(resolveMultiSelectOp({ __cond: true, op: 'empty' }, null)).toBe('empty');
    expect(resolveMultiSelectOp(undefined, 'not_in')).toBe('not_in');

    const opts = [
      { value: 's1', label: 'Тип · Ожидает', shortLabel: 'Ожидает' },
      { value: 's2', label: 'Тип · В работе', shortLabel: 'В работе' },
      { value: 's3', label: 'Тип · Готово', shortLabel: 'Готово' },
    ];
    expect(formatMultiSelectSummary(opts, [])).toBe(ui.filters.any);
    expect(formatMultiSelectSummary(opts, ['s1', 's2'])).toBe('Ожидает, В работе');
    expect(formatMultiSelectSummary(opts, ['s1', 's2', 's3'])).toBe('Ожидает +2');
  });
});
