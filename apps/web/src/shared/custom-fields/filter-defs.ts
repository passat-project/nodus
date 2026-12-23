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
  // Справочники пользователей, подразделений и проектов грузятся только при наличии таких атрибутов.
  const hasUserField = useMemo(
    () => enabled && definitions.some((d) => d.type === 'user'),
    [definitions, enabled],
  );
  const hasDeptField = useMemo(
    () => enabled && definitions.some((d) => d.type === 'department'),
    [definitions, enabled],
  );
  const hasProjectField = useMemo(
    () => enabled && definitions.some((d) => d.type === 'project'),
    [definitions, enabled],
  );
  const { data: users } = useActiveUsersList({ enabled: hasUserField });
  const departments = useDepartmentsList({ enabled: hasDeptField });
  const projectsAvailableNow = projectsAvailable();
  const { data: projects } = useProjectsList({ enabled: projectsAvailableNow && hasProjectField });
  const dictionaryCodes = useMemo(
    () =>
      [
        ...new Set(
          definitions
            .map((definition) => definition.dictionary?.code)
            .filter((code): code is string => typeof code === 'string'),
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

  return useMemo(
    () =>
      definitions.flatMap((definition) =>
        customFieldFilterDef(
          definition,
          valuesOf,
          itemsByCode.get(definition.dictionary?.code ?? '') ?? [],
          (users?.items ?? []).map((user) => ({
            value: user.id,
            label: user.displayName,
            avatarUrl: user.avatarUrl,
          })),
          departments.map((department) => ({ value: department.id, label: department.name })),
          projectsAvailableNow
            ? (projects?.items ?? []).map((project) => ({
                value: project.id,
                label: project.name,
              }))
            : [],
        ),
      ),
    [definitions, valuesOf, itemsByCode, users, departments, projects, projectsAvailableNow],
  );
}

/** Сравнение диапазона: пустые границы не ограничивают. */
function inRange(value: number | undefined, range: { from?: number; to?: number }): boolean {
  if (value === undefined) return false;
  if (range.from !== undefined && value < range.from) return false;
  if (range.to !== undefined && value > range.to) return false;
  return true;
}

function numericOf(definition: CustomFieldDefinition, raw: unknown): number | undefined {
  if (definition.type === 'money') {
    const money = raw as { amount?: unknown } | undefined;
    return typeof money?.amount === 'number' ? money.amount : undefined;
  }
  return typeof raw === 'number' ? raw : undefined;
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
          match: (item, value) =>
            typeof value === 'object' && value !== undefined
              ? inRange(numericOf(definition, read(item)), value as { from?: number; to?: number })
              : true,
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
      return [
        {
          ...base,
          type: 'select',
          options: dictionaryOptions,
          match: (item, value) => {
            if (typeof value !== 'string') return true;
            const raw = read(item);
            return Array.isArray(raw) ? raw.includes(value) : raw === value;
          },
        },
      ];
    case 'user':
      return [
        {
          ...base,
          type: 'person',
          options: userOptions,
          match: (item, value) => {
            if (typeof value !== 'string') return true;
            const raw = read(item);
            return Array.isArray(raw) ? raw.includes(value) : raw === value;
          },
        },
      ];
    case 'department':
      return [
        {
          ...base,
          type: 'select',
          options: departmentOptions,
          match: (item, value) => {
            if (typeof value !== 'string') return true;
            const raw = read(item);
            return Array.isArray(raw) ? raw.includes(value) : raw === value;
          },
        },
      ];
    case 'project':
      if (projectOptions.length === 0) return [];
      return [
        {
          ...base,
          type: 'select',
          options: projectOptions,
          match: (item, value) => {
            if (typeof value !== 'string') return true;
            const raw = read(item);
            return Array.isArray(raw) ? raw.includes(value) : raw === value;
          },
        },
      ];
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
          match: (item, value) => {
            if (typeof value !== 'string') return true;
            const raw = read(item);
            return Array.isArray(raw) ? raw.includes(value) : raw === value;
          },
        },
      ];
    }
  }
}
