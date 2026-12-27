import { describe, expect, it } from 'vitest';
import type { CustomFieldDefinition, CustomFieldValues } from '@nodus/contracts';

import { customFieldFilterDef } from './filter-defs.js';
import { applyListFilters, type FilterState } from '../views/list-filters.js';

const FIELD = '50000000-0000-4000-8000-000000000001';
const ITEM = '50000000-0000-4000-8000-000000000002';
const USER = '10000000-0000-4000-8000-000000000001';

function definition(
  type: CustomFieldDefinition['type'],
  extra: Partial<CustomFieldDefinition> = {},
) {
  return {
    id: FIELD,
    number: 1,
    type,
    name: 'Поле',
    hint: null,
    settings: {},
    dictionary: null,
    defaultValue: null,
    defaultRefs: [],
    reportIndexed: false,
    isCompany: false,
    companyValue: null,
    bindings: {
      processTypeIds: [],
      projectTypeIds: [],
      nodeKindIds: [],
      registryIds: [],
      resourceTypeIds: [],
      employeeCard: false,
    },
    sortOrder: 0,
    createdAt: '2026-10-25T00:00:00.000Z',
    updatedAt: '2026-10-25T00:00:00.000Z',
    ...extra,
  } satisfies CustomFieldDefinition;
}

type Row = { id: string; customFields?: CustomFieldValues };
const rows: Row[] = [
  { id: 'a', customFields: { [FIELD]: '№ 118-2026' } },
  { id: 'b', customFields: { [FIELD]: '№ 77' } },
  { id: 'c', customFields: {} },
];

function filter(
  type: CustomFieldDefinition['type'],
  value: unknown,
  extra?: Partial<CustomFieldDefinition>,
) {
  const [def] = customFieldFilterDef<Row>(
    definition(type, extra),
    (row) => row.customFields ?? {},
    [{ value: ITEM, label: 'Проектирование' }],
    [{ value: USER, label: 'Иван Петров' }],
    [{ value: 'dep', label: 'BIM-отдел' }],
    [{ value: 'proj', label: 'Проект' }],
  );
  const state: FilterState = { [def!.id]: value as never };
  return applyListFilters(rows, [def!], state, '').map((row) => row.id);
}

/** Короткий хелпер для построения одного фильтра без справочников. */
const defOf = (type: CustomFieldDefinition['type'], extra?: Partial<CustomFieldDefinition>) =>
  customFieldFilterDef<Row>(
    definition(type, extra),
    (r) => r.customFields ?? {},
    [],
    [],
    [],
    [],
  )[0]!;

describe('фильтры кастомных полей (#431, Р8)', () => {
  it('текст: «содержит», пусто — все', () => {
    expect(filter('text', '118')).toEqual(['a']);
    expect(filter('text', '')).toEqual(['a', 'b', 'c']);
  });

  it('текст: автосмена раскладки работает для положительного поиска и не ломает ne/not_contains (#1807)', () => {
    const def = defOf('text');
    const data: Row[] = [
      { id: 'ru', customFields: { [FIELD]: 'Проектирование' } },
      { id: 'other', customFields: { [FIELD]: 'Согласование' } },
    ];
    const runText = (v: FilterState[string]) =>
      applyListFilters(data, [def], { [def.id]: v }, '').map((r) => r.id);
    // 'ghjtrn' в QWERTY = 'проект' в ЙЦУКЕН.
    expect(runText('ghjtrn')).toEqual(['ru']);
    expect(runText({ __cond: true, op: 'contains', value: 'ghjtrn' })).toEqual(['ru']);
    // Отрицательные операторы работают строго по введённому значению без переключения раскладки.
    expect(runText({ __cond: true, op: 'not_contains', value: 'ghjtrn' })).toEqual(['ru', 'other']);
    expect(runText({ __cond: true, op: 'not_contains', value: 'проект' })).toEqual(['other']);
    expect(runText({ __cond: true, op: 'ne', value: 'ghjtrn' })).toEqual(['ru', 'other']);
  });

  it('ссылка ищется как текст (URL/путь)', () => {
    expect(filter('link', 'srv')).toEqual([]);
  });

  it('число и деньги: диапазон и операторы условий (#1919)', () => {
    const number = defOf('number', { settings: { precision: 2 } });
    const data: Row[] = [
      { id: 'x', customFields: { [FIELD]: 5 } },
      { id: 'y', customFields: { [FIELD]: 50 } },
    ];
    expect(
      applyListFilters(data, [number], { [number.id]: { from: 10, to: 100 } }, '').map((r) => r.id),
    ).toEqual(['y']);

    // Денежное поле поддерживает операторы конструктора условий с числом и с валютой (#1919).
    const money = defOf('money');
    const curByn = '50000000-0000-4000-8000-000000000010';
    const curUsd = '50000000-0000-4000-8000-000000000011';
    const moneyData: Row[] = [
      { id: 'm1', customFields: { [FIELD]: { amount: 50, currencyId: curByn } } },
      { id: 'm2', customFields: { [FIELD]: { amount: 150, currencyId: curByn } } },
      { id: 'm3', customFields: { [FIELD]: { amount: 150, currencyId: curUsd } } },
      { id: 'm4', customFields: {} },
    ];
    const runMoney = (cond: FilterState[string]) =>
      applyListFilters(moneyData, [money], { [money.id]: cond }, '').map((r) => r.id);
    expect(runMoney({ __cond: true, op: 'gte', value: 100 })).toEqual(['m2', 'm3']);
    expect(runMoney({ __cond: true, op: 'eq', value: 50 })).toEqual(['m1']);
    expect(runMoney({ __cond: true, op: 'ne', value: 50 })).toEqual(['m2', 'm3', 'm4']);
    expect(runMoney({ __cond: true, op: 'gte', value: undefined })).toEqual([
      'm1',
      'm2',
      'm3',
      'm4',
    ]);
    expect(runMoney({ __cond: true, op: 'between', value: { from: 60, to: 200 } })).toEqual([
      'm2',
      'm3',
    ]);
    expect(runMoney({ __cond: true, op: 'empty' })).toEqual(['m4']);
  });

  it('продолжительность: диапазон в минутах', () => {
    const [duration] = customFieldFilterDef<Row>(
      definition('duration'),
      (row) => row.customFields ?? {},
      [],
      [],
      [],
      [],
    );
    expect(duration?.numberFormat).toBe('duration');
    const data: Row[] = [
      { id: 'x', customFields: { [FIELD]: 90 } },
      { id: 'y', customFields: { [FIELD]: 240 } },
    ];
    const state: FilterState = { [duration!.id]: { from: 120 } };
    expect(applyListFilters(data, [duration!], state, '').map((r) => r.id)).toEqual(['y']);
  });

  it('дата: диапазон по дню (время срезается)', () => {
    const data: Row[] = [
      { id: 'x', customFields: { [FIELD]: '2026-10-20T09:00:00.000Z' } },
      { id: 'y', customFields: { [FIELD]: '2026-11-02T10:00:00.000Z' } },
    ];
    const [date] = customFieldFilterDef<Row>(
      definition('datetime'),
      (row) => row.customFields ?? {},
      [],
      [],
      [],
      [],
    );
    const state: FilterState = { [date!.id]: { from: '2026-10-01', to: '2026-10-31' } };
    expect(applyListFilters(data, [date!], state, '').map((r) => r.id)).toEqual(['x']);
  });

  it('дата-время: день локальный, а не UTC-срез', () => {
    // 00:30 местного — в UTC ещё предыдущий день.
    const local = new Date(2026, 9, 25, 0, 30);
    const data: Row[] = [{ id: 'x', customFields: { [FIELD]: local.toISOString() } }];
    const [date] = customFieldFilterDef<Row>(
      definition('datetime'),
      (row) => row.customFields ?? {},
      [],
      [],
      [],
      [],
    );
    const state: FilterState = { [date!.id]: { from: '2026-10-25', to: '2026-10-25' } };
    expect(applyListFilters(data, [date!], state, '').map((r) => r.id)).toEqual(['x']);
  });

  it('список: выбор элемента; несколько — вхождение', () => {
    const single = customFieldFilterDef<Row>(
      definition('enum', { settings: { dictionaryId: 'dict' } }),
      (row) => row.customFields ?? {},
      [{ value: ITEM, label: 'Проектирование' }],
      [],
      [],
      [],
    )[0]!;
    expect(
      applyListFilters(
        [{ id: 'x', customFields: { [FIELD]: ITEM } }],
        [single],
        { [single.id]: ITEM },
        '',
      ),
    ).toHaveLength(1);

    const multi = customFieldFilterDef<Row>(
      definition('enum', { settings: { dictionaryId: 'dict', multiple: true } }),
      (row) => row.customFields ?? {},
      [{ value: ITEM, label: 'Проектирование' }],
      [],
      [],
      [],
    )[0]!;
    expect(
      applyListFilters(
        [{ id: 'x', customFields: { [FIELD]: ['50000000-0000-4000-8000-000000000099', ITEM] } }],
        [multi],
        { [multi.id]: ITEM },
        '',
      ),
    ).toHaveLength(1);
  });

  it('сотрудник: одиночный и несколько', () => {
    const [user] = customFieldFilterDef<Row>(
      definition('user'),
      (row) => row.customFields ?? {},
      [],
      [{ value: USER, label: 'Иван Петров' }],
      [],
      [],
    );
    expect(
      applyListFilters(
        [{ id: 'x', customFields: { [FIELD]: USER } }],
        [user!],
        { [user!.id]: USER },
        '',
      ),
    ).toHaveLength(1);

    const [users] = customFieldFilterDef<Row>(
      definition('user', { settings: { multiple: true } }),
      (row) => row.customFields ?? {},
      [],
      [{ value: USER, label: 'Иван Петров' }],
      [],
      [],
    );
    expect(
      applyListFilters(
        [{ id: 'x', customFields: { [FIELD]: [USER] } }],
        [users!],
        { [users!.id]: USER },
        '',
      ),
    ).toHaveLength(1);
  });

  it('флаг: Да/Нет', () => {
    const [bool] = customFieldFilterDef<Row>(
      definition('bool'),
      (row) => row.customFields ?? {},
      [],
      [],
      [],
      [],
    );
    const data: Row[] = [
      { id: 'x', customFields: { [FIELD]: true } },
      { id: 'y', customFields: {} },
    ];
    expect(applyListFilters(data, [bool!], { [bool!.id]: 'true' }, '').map((r) => r.id)).toEqual([
      'x',
    ]);
    expect(applyListFilters(data, [bool!], { [bool!.id]: 'false' }, '').map((r) => r.id)).toEqual([
      'y',
    ]);
  });

  it('контрагент — ссылочный фильтр entityRef (#1319)', () => {
    const [ref] = customFieldFilterDef<Row>(
      definition('counterparty'),
      (row) => row.customFields ?? {},
      [],
      [],
      [],
      [],
    );
    expect(ref).toMatchObject({
      id: `cf.${FIELD}`,
      type: 'entityRef',
      refKind: 'counterparty',
      group: 'Атрибуты',
    });
  });

  it('группа «Атрибуты» у всех фильтров', () => {
    const [def] = customFieldFilterDef<Row>(
      definition('text'),
      (row) => row.customFields ?? {},
      [],
      [],
      [],
      [],
    );
    expect(def?.group).toBe('Атрибуты');
  });
});
