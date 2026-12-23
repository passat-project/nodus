import { QueryClient, QueryClientContext, useQuery } from '@tanstack/react-query';
import { useContext, useMemo } from 'react';
import type { CustomFieldDefinition, FilterGroup } from '@nodus/contracts';

import { api } from '../api-client.js';

/** Ключ реестра определений (совпадает с `customFieldsKeys.definitions()` без импорта `queries.ts` для совместимости с частичными `vi.mock`). */
const DEFINITIONS_QUERY_KEY = ['custom-fields', 'definitions', 'all'] as const;

/** Запасной клиент для изолированных unit-тестов без `QueryClientProvider`. */
const FALLBACK_QUERY_CLIENT = new QueryClient();

/** Проверяет, содержит ли `filterTree` правило по указанному полю. */
export function filterTreeHasRuleField(
  tree: FilterGroup | null | undefined,
  field: string,
): boolean {
  if (!tree) return false;
  for (const item of tree.items) {
    if (item.kind === 'rule' && item.field === field) return true;
    if (item.kind === 'group' && item.items.some((rule) => rule.field === field)) return true;
  }
  return false;
}

/** Проверяет, содержит ли `filterTree` хотя бы одно правило по кастомному атрибуту `cf.*`. */
export function filterTreeHasCustomFieldRule(tree: FilterGroup | null | undefined): boolean {
  if (!tree) return false;
  for (const item of tree.items) {
    if (item.kind === 'rule' && item.field.startsWith('cf.')) return true;
    if (item.kind === 'group' && item.items.some((rule) => rule.field.startsWith('cf.'))) {
      return true;
    }
  }
  return false;
}

/**
 * Вырезает из `settings.filterTree` правила, ссылающиеся на удалённые кастомные атрибуты (`cf.<id>`),
 * чтобы пикеры не получали `422 LIST_FIELD_INVALID` от списковых эндпоинтов (#1749).
 * Если `liveFieldIds === null` (реестр ещё загружается), дерево возвращается без изменений.
 */
export function sanitizePickerFilterTree(
  tree: FilterGroup | null | undefined,
  liveFieldIds: ReadonlySet<string> | null,
): FilterGroup | null {
  if (!tree || tree.items.length === 0) return null;
  if (!liveFieldIds) return tree;

  const isLiveField = (field: string): boolean =>
    !field.startsWith('cf.') || liveFieldIds.has(field.slice(3));

  const nextItems: FilterGroup['items'] = [];
  for (const item of tree.items) {
    if (item.kind === 'rule') {
      if (isLiveField(item.field)) nextItems.push(item);
      continue;
    }
    const rules = item.items.filter((rule) => isLiveField(rule.field));
    if (rules.length > 0) {
      nextItems.push({ ...item, items: rules });
    }
  }
  if (nextItems.length === 0) return null;
  return { ...tree, items: nextItems };
}

/**
 * React-хук очистки `settings.filterTree` от удалённых `cf.*` перед передачей в пикеры (#1749).
 * Безопасен в unit-тестах без `QueryClientProvider`; не дергает сеть, если в дереве нет `cf.*`.
 */
export function useSanitizedFilterTree(tree: FilterGroup | null | undefined): FilterGroup | null {
  const client = useContext(QueryClientContext);
  const needsRegistry = Boolean(client && filterTreeHasCustomFieldRule(tree));
  const { data: defs } = useQuery(
    {
      queryKey: DEFINITIONS_QUERY_KEY,
      queryFn: () => api<CustomFieldDefinition[]>('/custom-fields/definitions'),
      enabled: needsRegistry,
      staleTime: 5 * 60_000,
      refetchOnWindowFocus: false,
    },
    client ?? FALLBACK_QUERY_CLIENT,
  );
  return useMemo(() => {
    if (!tree || tree.items.length === 0) return null;
    if (!needsRegistry || !defs) return tree;
    return sanitizePickerFilterTree(tree, new Set(defs.map((definition) => definition.id)));
  }, [tree, needsRegistry, defs]);
}
