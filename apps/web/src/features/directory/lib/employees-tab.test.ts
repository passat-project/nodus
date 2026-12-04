import { describe, expect, it } from 'vitest';

import {
  canonicalEmployeesView,
  employeesTabSearch,
  resolveEmployeesTab,
} from './employees-tab.js';

describe('вкладки сотрудников раздела «Компания» (#768, #1239)', () => {
  it('список сотрудников — дефолт, «Структура» — ?view=structure', () => {
    expect(resolveEmployeesTab(undefined)).toBe('list');
    expect(resolveEmployeesTab('structure')).toBe('structure');
    expect(employeesTabSearch('list')).toEqual({});
    expect(employeesTabSearch('structure')).toEqual({ view: 'structure' });
  });

  it('неизвестные view сбрасываются на дефолт; канонические не трогаются', () => {
    expect(resolveEmployeesTab('absences')).toBe('list');
    expect(resolveEmployeesTab('what-is-it')).toBe('list');

    expect(canonicalEmployeesView(undefined)).toBeNull();
    expect(canonicalEmployeesView('structure')).toBeNull();
    expect(canonicalEmployeesView('absences')).toBeUndefined();
    expect(canonicalEmployeesView('unknown')).toBeUndefined();
  });
});
