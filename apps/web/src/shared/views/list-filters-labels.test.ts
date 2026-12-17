import { describe, expect, it } from 'vitest';
import { filtersStrings, type ActorToken } from '@nodus/contracts';

import {
  actorTokenChipText,
  filterValueLabel,
  isActiveFilter,
  isFilteringActive,
  type FilterFieldDef,
} from './list-filters.js';

/** Базовый селект с опциями и булевым флагом для проверки подписей чипов. */
const selectDef: FilterFieldDef<unknown> = {
  id: 'status',
  label: 'Статус',
  type: 'select',
  booleanValue: true,
  options: [
    { value: 'open', label: 'Открыта' },
    { value: 'done', label: 'Закрыта' },
    { value: 'true', label: 'Да' },
  ],
  match: () => true,
};

/** Поле даты для проверки форматирования одиночной даты и диапазонов. */
const dateDef: FilterFieldDef<unknown> = {
  id: 'regDate',
  label: 'Дата',
  type: 'dateRange',
  match: () => true,
};

/** Поле числового диапазона с длительностью в минутах («ч:мм»). */
const durationDef: FilterFieldDef<unknown> = {
  id: 'spent',
  label: 'Затрачено',
  type: 'numberRange',
  numberFormat: 'duration',
  match: () => true,
};

/** Поле обычного числового диапазона. */
const numberDef: FilterFieldDef<unknown> = {
  id: 'amount',
  label: 'Сумма',
  type: 'numberRange',
  match: () => true,
};

describe('list-filters: isActiveFilter и isFilteringActive', () => {
  it('распознаёт активность для FilterConditionValue всех видов', () => {
    expect(isActiveFilter({ __cond: true, op: 'empty' })).toBe(true);
    expect(isActiveFilter({ __cond: true, op: 'not_empty' })).toBe(true);
    expect(isActiveFilter({ __cond: true, op: 'eq', value: '' })).toBe(false);
    expect(isActiveFilter({ __cond: true, op: 'eq', value: undefined })).toBe(false);
    expect(isActiveFilter({ __cond: true, op: 'in', value: [] })).toBe(false);
    expect(isActiveFilter({ __cond: true, op: 'in', value: ['a'] })).toBe(true);
    expect(isActiveFilter({ __cond: true, op: 'date_relative', value: { preset: 'today' } })).toBe(
      true,
    );
    expect(
      isActiveFilter({ __cond: true, op: 'in', value: { kind: 'me' } as unknown as ActorToken[] }),
    ).toBe(true);
    expect(isActiveFilter({ __cond: true, op: 'between', value: {} })).toBe(false);
    expect(isActiveFilter({ __cond: true, op: 'between', value: { from: 1 } })).toBe(true);
    expect(isActiveFilter({ __cond: true, op: 'eq', value: false })).toBe(true);
  });

  it('isFilteringActive проверяет наличие строки поиска или активных фильтров', () => {
    expect(isFilteringActive(undefined)).toBe(false);
    expect(isFilteringActive({ defs: [selectDef], state: {}, query: '  ' })).toBe(false);
    expect(isFilteringActive({ defs: [selectDef], state: {}, query: 'акт' })).toBe(true);
    expect(isFilteringActive({ defs: [selectDef], state: { status: 'open' }, query: '' })).toBe(
      true,
    );
  });
});

describe('list-filters: filterValueLabel для всех форматов и операторов', () => {
  it('форматирует undefined, диапазоны чисел, длительность и неполные даты', () => {
    expect(filterValueLabel(selectDef, undefined)).toBe('');
    expect(filterValueLabel(durationDef, { from: 90 })).toBe('1:30 — …');
    expect(filterValueLabel(numberDef, { to: 100 })).toBe('… — 100');
    expect(filterValueLabel(dateDef, { from: 'raw-date' })).toBe('raw-date — …');
  });

  it('форматирует пустые операторы и относительные периоды дат', () => {
    expect(filterValueLabel(selectDef, { __cond: true, op: 'empty' })).toBe(
      filtersStrings.operators.empty,
    );
    expect(filterValueLabel(selectDef, { __cond: true, op: 'not_empty' })).toBe(
      filtersStrings.operators.not_empty,
    );
    expect(
      filterValueLabel(dateDef, { __cond: true, op: 'date_relative', value: { preset: 'today' } }),
    ).toBe(filtersStrings.relativeDates.today);
    expect(
      filterValueLabel(dateDef, {
        __cond: true,
        op: 'date_relative',
        value: { preset: 'last_n_days', days: 7 },
      }),
    ).toBe(`за 7 ${filtersStrings.panel.daysLabel}`);
    expect(
      filterValueLabel(dateDef, {
        __cond: true,
        op: 'date_relative',
        value: { preset: 'next_n_days' },
      }),
    ).toBe(`след. 1 ${filtersStrings.panel.daysLabel}`);
  });

  it('форматирует массивы (включая >2 элементов и not_in) и диапазоны внутри условия', () => {
    expect(
      filterValueLabel(selectDef, {
        __cond: true,
        op: 'in',
        value: ['open', 'done'],
      }),
    ).toBe('Открыта, Закрыта');
    expect(
      filterValueLabel(selectDef, {
        __cond: true,
        op: 'not_in',
        value: ['a', 'b', 'c'],
        labels: { a: 'Альфа' },
      }),
    ).toBe(`${filtersStrings.shortOperators.not_in}: Альфа, +2`);
    expect(
      filterValueLabel(dateDef, {
        __cond: true,
        op: 'between',
        value: { from: '2026-05-01', to: '2026-05-09' },
      }),
    ).toBe('01.05.2026 — 09.05.2026');
    expect(filterValueLabel(numberDef, { __cond: true, op: 'between', value: { from: 10 } })).toBe(
      '10 — …',
    );
  });

  it('форматирует одиночные значения, ActorToken, booleanValue и операторы сравнения', () => {
    const me = { kind: 'me' } as ActorToken;
    expect(filterValueLabel(selectDef, { __cond: true, op: 'in', value: [me] })).toBe(
      filtersStrings.subjectPicker.currentUserMe,
    );
    expect(
      filterValueLabel(selectDef, { __cond: true, op: 'ne', value: me as unknown as string }),
    ).toBe(`${filtersStrings.shortOperators.ne} ${filtersStrings.subjectPicker.currentUserMe}`);
    expect(filterValueLabel(dateDef, { __cond: true, op: 'eq', value: '2026-06-15' })).toBe(
      '15.06.2026',
    );
    expect(filterValueLabel(selectDef, { __cond: true, op: 'eq', value: true })).toBe('Да');
    expect(filterValueLabel(numberDef, { __cond: true, op: 'gt', value: 50 })).toBe(
      `${filtersStrings.shortOperators.gt} 50`,
    );
    expect(filterValueLabel(selectDef, { __cond: true, op: 'contains', value: 'поиск' })).toBe(
      'поиск',
    );
  });
});

describe('list-filters: actorTokenChipText для всех видов субъектов', () => {
  it('формирует подписи для me, user, department, department_head и role', () => {
    const s = filtersStrings.subjectPicker;
    expect(actorTokenChipText({ kind: 'me' })).toBe(s.currentUserMe);
    expect(
      actorTokenChipText({ kind: 'user', id: '12345678-aaaa' }, { 'user:12345678-aaaa': 'Иван' }),
    ).toBe('Иван');
    expect(actorTokenChipText({ kind: 'user', id: '12345678-aaaa' })).toBe('12345678');

    expect(
      actorTokenChipText(
        { kind: 'department', id: 'd-1', includeSubdepartments: false },
        { 'dept:d-1': 'ГИП' },
      ),
    ).toBe(`${s.departmentPrefix} ГИП`);
    expect(
      actorTokenChipText(
        { kind: 'department', id: 'd-1', includeSubdepartments: true },
        { 'd-1': 'BIM' },
      ),
    ).toBe(`${s.departmentPrefix} BIM ${s.departmentWithSubsSuffix}`);

    expect(actorTokenChipText({ kind: 'department_head', id: 'd-2' }, { 'head:d-2': 'ПТО' })).toBe(
      `${s.headPrefix} ПТО`,
    );
    expect(actorTokenChipText({ kind: 'role', id: 'r-12345678' })).toBe(`${s.rolePrefix} r-123456`);
  });

  it('filterValueLabel использует догруженные actorLabels и def.options, когда в условии нет кэша labels', () => {
    const s = filtersStrings.subjectPicker;
    const userId = '12345678-0000-4000-8000-000000000001';
    const deptId = 'db547a03-0000-4000-8000-000000000002';
    const roleId = 'a1111111-0000-4000-8000-000000000003';
    const personDef: FilterFieldDef<unknown> = {
      id: 'user',
      label: 'Сотрудник',
      type: 'person',
      options: [{ value: userId, label: 'Иванов Иван' }],
      match: () => true,
    };
    const extraLabels = {
      [`dept:${deptId}`]: 'Группа BIM-технологий',
      [`head:${deptId}`]: 'Группа BIM-технологий',
      [`role:${roleId}`]: 'ГИПы',
    };
    expect(
      filterValueLabel(
        personDef,
        {
          __cond: true,
          op: 'in',
          value: [{ kind: 'department', id: deptId, includeSubdepartments: false }],
        },
        extraLabels,
      ),
    ).toBe(`${s.departmentPrefix} Группа BIM-технологий`);
    expect(
      filterValueLabel(
        personDef,
        { __cond: true, op: 'in', value: [{ kind: 'user', id: userId }] },
        {},
      ),
    ).toBe('Иванов Иван');
    expect(
      filterValueLabel(
        personDef,
        { __cond: true, op: 'in', value: [{ kind: 'role', id: roleId }] },
        extraLabels,
      ),
    ).toBe(`${s.rolePrefix} ГИПы`);
  });
});
