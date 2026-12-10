import type {
  ConditionPredicate,
  CustomFieldDefinition,
  FolderIndicatorDef,
} from '@nodus/contracts';
import { ancestorKindIdOfKey, customFieldIdOfKey, indicatorIdOfKey } from '@nodus/contracts';

/**
 * Очистка удалённых полей сохранённого вида и каноническое сравнение предикатов (#435, #865, #469).
 */

/** Жив ли атрибут, показатель или вид родительской папки поля (удалённый — false). */
export function isLiveListField(
  field: string,
  definitions: readonly CustomFieldDefinition[],
  indicators?: readonly FolderIndicatorDef[],
  ancestorKindIds?: ReadonlySet<string>,
): boolean {
  const ancKindId = ancestorKindIdOfKey(field);
  if (ancKindId !== null) return ancestorKindIds ? ancestorKindIds.has(ancKindId) : true;
  const indId = indicatorIdOfKey(field);
  if (indId !== null) return indicators ? indicators.some((ind) => ind.id === indId) : true;
  const id = customFieldIdOfKey(field);
  return id === null ? true : definitions.some((d) => d.id === id);
}

/** Удалённые атрибуты/показатели/виды предков из настройки вида (#435, #865, #469): предикаты и
 *  сортировки такого поля НЕ шлются (сервер — 422 LIST_FIELD_INVALID). */
export function sanitizeSavedViewExt<
  V extends {
    filter: readonly ConditionPredicate[];
    sort: readonly { field: string; dir?: unknown }[];
    group?: { field: string };
    totals: readonly { fn: string; field?: string }[];
  },
>(
  view: V,
  definitions: readonly CustomFieldDefinition[],
  indicators?: readonly FolderIndicatorDef[],
  ancestorKindIds?: ReadonlySet<string>,
): V {
  return {
    ...view,
    filter: view.filter.filter(
      (p) =>
        p.kind !== 'field' || isLiveListField(p.field, definitions, indicators, ancestorKindIds),
    ),
    sort: view.sort.filter((s) =>
      isLiveListField(s.field, definitions, indicators, ancestorKindIds),
    ),
    group:
      view.group && isLiveListField(view.group.field, definitions, indicators, ancestorKindIds)
        ? view.group
        : undefined,
    totals: view.totals.filter(
      (t) =>
        t.fn === 'count' ||
        (t.field !== undefined &&
          isLiveListField(t.field, definitions, indicators, ancestorKindIds)),
    ),
  };
}

/** JSON с упорядоченными ключами на всех уровнях: одно и то же условие,
 *  собранное в другом порядке полей, сравнивается как равное. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, item]) => `${JSON.stringify(k)}:${canonicalJson(item)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}
