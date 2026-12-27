import { useQueries } from '@tanstack/react-query';
import { useMemo } from 'react';
import type { CustomFieldDefinition, CustomFieldModule, CustomFieldValues } from '@nodus/contracts';
import {
  customFieldKey,
  isCustomFieldValueFilled,
  matchesWithLayout,
  readCustomFieldValue,
  ui,
} from '@nodus/contracts';

import { useDepartmentsList } from '../api/departments-list.js';
import { projectsAvailable } from '../api/projects-available.js';
import { useProjectsList } from '../api/projects-list.js';
import { useActiveUsersList } from '../api/users-list.js';
import { dictionariesKeys, fetchDictionaryItems } from '../dictionaries/queries.js';
import { localIsoDay } from '../lib/local-day.js';
import {
  isFilterConditionValue,
  type FilterFieldDef,
  type FilterOption,
  type FilterValue,
} from '../views/list-filters.js';
import { useCustomFieldDefinitions } from './queries.js';

/**
 * Фильтры по атрибутам (#431/#631) — в группе «Атрибуты» панели фильтра:
 * «содержит» для текстов и ссылок, диапазоны чисел/денег/продолжительности/
 * дат, выбор для списков и подразделений, сотрудник. Клиентские, по
 * загруженным страницам — как все фильтры списков (О4); серверные
 * `filter[cf.<id>]` — #435. Группа строится из атрибутов, привязанных
 * к модулю (module=task/letter/project/node) — список уже отфильтрован
 * сервером по привязкам; опция `enabled` отключает запросы определений и справочников.
 */
export function useCustomFieldFilterDefs<T>(
  module: Extract<
    CustomFieldModule,
    'task' | 'letter' | 'project' | 'node' | 'registry' | 'employee' | 'resource'
  >,
  valuesOf: (item: T) => CustomFieldValues,
  opts?: { registryId?: string; enabled?: boolean },
): FilterFieldDef<T>[] {
  const enabled = opts?.enabled ?? true;
  const { data } = useCustomFieldDefinitions(module, enabled);
  const definitions = useMemo(() => {
    if (!enabled) return [];
    const list = data ?? [];
    if (module === 'registry' && opts?.registryId) {
      return list.filter((d) => d.bindings.registryIds.includes(opts.registryId!));
    }
    return list;
  }, [data, enabled, module, opts?.registryId]);
  const hasUserField = enabled && definitions.some((d) => d.type === 'user');
  const hasDeptField = enabled && definitions.some((d) => d.type === 'department');
  const hasProjectField = enabled && definitions.some((d) => d.type === 'project');
  const { data: users } = useActiveUsersList({ enabled: hasUserField });
  const departments = useDepartmentsList({ enabled: hasDeptField });
  const projectsAvailableNow = projectsAvailable();
  const { data: projects } = useProjectsList({ enabled: projectsAvailableNow && hasProjectField });
  const dictionaryCodes = useMemo(
    () =>
      [
        ...new Set(
          definitions
            .map((d) => d.dictionary?.code)
            .filter((c): c is string => typeof c === 'string'),
        ),
      ].sort(),
    [definitions],
  );
  const dictionaryQueries = useQueries({
    queries: dictionaryCodes.map((code) => ({
      queryKey: dictionariesKeys.items(code, false),
      queryFn: () => fetchDictionaryItems(code, false),
      staleTime: 60_000,
    })),
  });
  // `useQueries` отдаёт новый массив результатов каждый рендер: зависимость
  // от него ломала memo и пересобирала фильтры (а с ними — все строки списка).
  // Версия данных меняется только при реальном обновлении справочника.
  const dictionaryVersion = dictionaryQueries.map((query) => query.dataUpdatedAt).join('|');
  const itemsByCode = useMemo(() => {
    const map = new Map<string, FilterOption[]>();
    dictionaryCodes.forEach((code, index) => {
      map.set(
        code,
        (dictionaryQueries[index]?.data ?? [])
          .filter((item) => item.isActive)
          .map((item) => ({ value: item.id, label: item.name })),
      );
    });
    return map;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- версия данных покрывает справочники
  }, [dictionaryCodes, dictionaryVersion]);

  return useMemo(() => {
    const userOpts = (users?.items ?? []).map((u) => ({
      value: u.id,
      label: u.displayName,
      avatarUrl: u.avatarUrl,
    }));
    const deptOpts = departments.map((d) => ({ value: d.id, label: d.name }));
    const projOpts = projectsAvailableNow
      ? (projects?.items ?? []).map((p) => ({ value: p.id, label: p.name }))
      : [];
    return definitions.flatMap((d) =>
      customFieldFilterDef(
        d,
        valuesOf,
        itemsByCode.get(d.dictionary?.code ?? '') ?? [],
        userOpts,
        deptOpts,
        projOpts,
      ),
    );
  }, [definitions, valuesOf, itemsByCode, users, departments, projects, projectsAvailableNow]);
}

/** Сравнение диапазона: пустые границы не ограничивают. */
function inRange(value: number | undefined, range: { from?: number; to?: number }): boolean {
  return (
    value !== undefined &&
    (range.from === undefined || value >= range.from) &&
    (range.to === undefined || value <= range.to)
  );
}

/** Таблица числовых операторов фильтра. */
const NUM_OPS: Record<string, (a: number, b: number) => boolean> = {
  eq: (a, b) => a === b,
  ne: (a, b) => a !== b,
  gt: (a, b) => a > b,
  gte: (a, b) => a >= b,
  lt: (a, b) => a < b,
  lte: (a, b) => a <= b,
};

/** Извлекает число (и валюту для денег) из значения поля или правила фильтра. */
function moneyOrNum(raw: unknown): { amount: number; currencyId?: string } | null {
  if (typeof raw === 'number' && Number.isFinite(raw)) return { amount: raw };
  if (typeof raw !== 'object' || raw === null || !('amount' in raw)) return null;
  const m = raw as { amount?: unknown; currencyId?: unknown };
  if (typeof m.amount !== 'number' || !Number.isFinite(m.amount)) return null;
  return {
    amount: m.amount,
    currencyId: typeof m.currencyId === 'string' ? m.currencyId : undefined,
  };
}

/** Клиентское сопоставление числовых/денежных/длительностных условий и диапазонов (#1919). */
function matchNumericFilter(raw: unknown, value: FilterValue): boolean {
  const actual = moneyOrNum(raw);
  if (!isFilterConditionValue(value)) {
    return typeof value === 'object' && value !== undefined
      ? inRange(actual?.amount, value as { from?: number; to?: number })
      : true;
  }
  if (value.op === 'empty') return actual === null;
  if (value.op === 'not_empty') return actual !== null;
  if (value.op === 'between') {
    const r = value.value as { from?: unknown; to?: unknown } | undefined;
    if (!r || typeof r !== 'object') return true;
    const from = r.from !== undefined ? moneyOrNum(r.from) : null;
    const to = r.to !== undefined ? moneyOrNum(r.to) : null;
    if (!from && !to) return true;
    if (actual === null) return false;
    const sameCur = (t: { currencyId?: string }) =>
      !t.currencyId || actual.currencyId === t.currencyId;
    return (
      (!from || (sameCur(from) && actual.amount >= from.amount)) &&
      (!to || (sameCur(to) && actual.amount <= to.amount))
    );
  }
  const target = moneyOrNum(value.value);
  if (!target) return true;
  // Паритет с сервером (`NOT (filled AND eq)`): пустое значение подходит под `ne`.
  if (actual === null) return value.op === 'ne';
  if (target.currencyId && actual.currencyId !== target.currencyId) return value.op === 'ne';
  return NUM_OPS[value.op]?.(actual.amount, target.amount) ?? true;
}

/** Сопоставление одиночного или множественного ID-значения со строковым выбором фильтра. */
function matchIdValue(raw: unknown, value: FilterValue): boolean {
  if (typeof value !== 'string') return true;
  return Array.isArray(raw) ? raw.includes(value) : raw === value;
}

export function customFieldFilterDef<T>(
  definition: CustomFieldDefinition,
  valuesOf: (item: T) => CustomFieldValues,
  dictionaryOptions: FilterOption[],
  userOptions: FilterOption[],
  departmentOptions: FilterOption[],
  projectOptions: FilterOption[],
): FilterFieldDef<T>[] {
  const read = (item: T) => readCustomFieldValue(definition, valuesOf(item)[definition.id]);
  const base = {
    id: customFieldKey(definition.id),
    label: definition.name,
    group: ui.filters.groupFields,
  };

  const optionDef = (type: 'select' | 'person', options: FilterOption[]): FilterFieldDef<T>[] => [
    { ...base, type, options, match: (i, v) => matchIdValue(read(i), v) },
  ];

  switch (definition.type) {
    case 'text':
    case 'long_text':
    case 'link':
    case 'counter':
      return [
        {
          ...base,
          type: 'text',
          // Текстовый матчер с поддержкой раскладки для положительных проверок (без смены раскладки для ne/not_contains).
          match: (item, value) => {
            const text = String(read(item) ?? '');
            if (isFilterConditionValue(value)) {
              const lower = text.toLowerCase();
              if (value.op === 'empty') return lower.length === 0;
              if (value.op === 'not_empty') return lower.length > 0;
              const rawNeedle = typeof value.value === 'string' ? value.value : '';
              const needle = rawNeedle.trim().toLowerCase();
              if (value.op === 'eq') return lower === needle;
              if (value.op === 'ne') return lower !== needle;
              if (value.op === 'not_contains') return !lower.includes(needle);
              return matchesWithLayout(text, rawNeedle);
            }
            return typeof value === 'string' ? matchesWithLayout(text, value) : true;
          },
        },
      ];
    case 'number':
    case 'money':
    case 'duration':
      return [
        {
          ...base,
          type: 'numberRange',
          ...(definition.type === 'duration' ? { numberFormat: 'duration' as const } : {}),
          match: (item, value) => matchNumericFilter(read(item), value),
        },
      ];
    case 'date':
    case 'datetime':
      return [
        {
          ...base,
          type: 'dateRange',
          match: (item, value) => {
            if (typeof value !== 'object' || value === undefined || isFilterConditionValue(value))
              return true;
            const raw = read(item);
            if (typeof raw !== 'string') return false;
            // «Дата и время» — момент: день берём локальный, как в карточке;
            // «Дата» хранится готовым днём YYYY-MM-DD.
            const day =
              definition.type === 'datetime'
                ? (localIsoDay(raw) ?? raw.slice(0, 10))
                : raw.slice(0, 10);
            if (value.from && day < value.from) return false;
            if (value.to && day > value.to) return false;
            return true;
          },
        },
      ];
    case 'bool':
      return [
        {
          ...base,
          type: 'select',
          booleanValue: true,
          options: [
            { value: 'true', label: ui.customFields.value.yes },
            { value: 'false', label: ui.customFields.value.no },
          ],
          match: (item, value) => {
            if (typeof value !== 'string') return true;
            const filled = isCustomFieldValueFilled(read(item));
            return value === 'true' ? filled : !filled;
          },
        },
      ];
    case 'enum':
      return optionDef('select', dictionaryOptions);
    case 'user':
      return optionDef('person', userOptions);
    case 'department':
      return optionDef('select', departmentOptions);
    case 'project':
      return projectOptions.length === 0 ? [] : optionDef('select', projectOptions);
    // Ссылки на записи (контрагент, задача, письмо, папка, строка реестра, #1319 Р7, #1748).
    case 'counterparty':
    case 'task':
    case 'letter':
    case 'node':
    case 'registry_row': {
      const refRegistryId =
        definition.type === 'registry_row' && typeof definition.settings?.registryId === 'string'
          ? definition.settings.registryId
          : undefined;
      return [
        {
          ...base,
          type: 'entityRef',
          refKind: definition.type,
          ...(refRegistryId ? { refRegistryId } : {}),
          match: (i, v) => matchIdValue(read(i), v),
        },
      ];
    }
  }
}
