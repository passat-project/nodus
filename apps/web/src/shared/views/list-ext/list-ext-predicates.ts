import type {
  ConditionPredicate,
  CustomFieldDefinition,
  FolderIndicatorDef,
  TaskSystemState,
} from '@nodus/contracts';
import {
  ancestorFieldKey,
  ancestorKindIdOfKey,
  customFieldIdOfKey,
  customFieldKey,
  indicatorFieldKey,
  indicatorIdOfKey,
} from '@nodus/contracts';

import { indicatorFilterKind, indicatorMoneyCurrencyId } from '../folder-indicator-filter-defs.js';
import { isActiveFilter, type FilterState, type FilterValue } from '../list-filters.js';
import { canonicalJson, sanitizeSavedViewExt } from './list-ext-sanitize.js';
import { predicatesToFilterState } from './predicates-to-filter-state.js';

export { sanitizeSavedViewExt };

/**
 * Перевод значений атрибутных полей панели фильтра в предикаты общей выборки
 * #635 (#435): панель пишет их в ту же FilterState (чипы/пресеты не меняются),
 * а ext-список шлёт на сервер. Грамматика ввода — прежние контролы панели
 * (диапазоны дат/чисел, справочники, сотрудник): диапазон становится парой
 * gte/lte (конъюнкция), справочник — eq, мультивыбор/несколько людей — in_any.
 *
 * Поля, которые перевести нельзя (деньги без валюты в настройках атрибута),
 * остаются клиентскими: перевод возвращает null, потребитель не исключает их
 * из локальной фильтрации. Удалённый атрибут (нет определения) на сервер НЕ
 * шлётся (422 LIST_FIELD_INVALID) и помечается в панели.
 */

/** Дата диапазона «по» с запасом до конца суток: значения хранятся и датой,
 *  и полным ISO, сравнение на сервере текстовое — «2026-10-31T08:00» не
 *  проходит лексикографическое <= «2026-10-31». */
const END_OF_DAY = 'T23:59:59.999';

function fieldPredicate(
  field: `cf.${string}`,
  op: 'gte' | 'lte',
  value: number | string,
): ConditionPredicate {
  return { kind: 'field', field, op, value };
}

/** Предикаты одного атрибутного поля панели; null — поле остаётся клиентским. */
function predicatesOf(
  definition: CustomFieldDefinition,
  value: FilterValue,
): ConditionPredicate[] | null {
  const field = customFieldKey(definition.id);
  const range =
    typeof value === 'object' && value !== undefined
      ? (value as { from?: number | string; to?: number | string })
      : undefined;

  switch (definition.type) {
    case 'text':
    case 'long_text':
    case 'link':
    case 'counter':
      return typeof value === 'string' && value !== ''
        ? [{ kind: 'field', field, op: 'contains', value }]
        : [];
    case 'number':
    case 'duration': {
      if (!range) return [];
      const predicates: ConditionPredicate[] = [];
      if (typeof range.from === 'number') predicates.push(fieldPredicate(field, 'gte', range.from));
      if (typeof range.to === 'number') predicates.push(fieldPredicate(field, 'lte', range.to));
      return predicates;
    }
    case 'money': {
      // Деньги сравнимы только в одной валюте (семантика #635): без явной
      // валюты в настройках атрибута предикат не построить — фильтр
      // остаётся клиентским.
      const currencyId = definition.settings.currencyId;
      if (!currencyId) return null;
      if (!range) return [];
      const predicates: ConditionPredicate[] = [];
      if (typeof range.from === 'number')
        predicates.push({
          kind: 'field',
          field,
          op: 'gte',
          value: { amount: range.from, currencyId },
        });
      if (typeof range.to === 'number')
        predicates.push({
          kind: 'field',
          field,
          op: 'lte',
          value: { amount: range.to, currencyId },
        });
      return predicates;
    }
    case 'date':
    case 'datetime': {
      if (!range) return [];
      const predicates: ConditionPredicate[] = [];
      if (typeof range.from === 'string' && range.from !== '')
        predicates.push(fieldPredicate(field, 'gte', range.from));
      if (typeof range.to === 'string' && range.to !== '')
        predicates.push(fieldPredicate(field, 'lte', range.to + END_OF_DAY));
      return predicates;
    }
    case 'bool':
      return typeof value === 'string'
        ? // «нет» — НЕ заполнено: eq с null (пустое значение — не значение).
          [{ kind: 'field', field, op: 'eq', value: value === 'true' ? true : null }]
        : [];
    case 'enum':
    case 'department':
    case 'project':
      return typeof value === 'string' && value !== ''
        ? [{ kind: 'field', field, op: 'eq', value }]
        : [];
    case 'multienum':
      return typeof value === 'string' && value !== ''
        ? [{ kind: 'field', field, op: 'in_any', value: [value] }]
        : [];
    case 'user':
      return typeof value === 'string' && value !== ''
        ? [{ kind: 'field', field, op: 'eq', value }]
        : [];
    case 'users':
      return typeof value === 'string' && value !== ''
        ? [{ kind: 'field', field, op: 'in_any', value: [value] }]
        : [];
    // Ссылки на записи и контрагент: фильтра в панели нет (filter-defs).
    case 'counterparty':
    case 'task':
    case 'letter':
    case 'node':
    case 'registry_row':
      return [];
  }
}

/** Атрибутные поля панели, ушедшие на сервер (остальные — локальные). */
export interface AttributeFilterSplit {
  predicates: ConditionPredicate[];
  /** id полей (cf.…), чьи значения переведены в предикаты. */
  serverFieldIds: Set<string>;
  /** id полей с удалённым атрибутом — не шлюсятся, панель помечает «удалён». */
  removedFieldIds: Set<string>;
}

/** Предикаты одного показателя типа папки (`ind.<uuid>`, #865); null — клиентский остаток. */
function indicatorPredicatesOf(
  ind: FolderIndicatorDef,
  value: FilterValue,
  cfDefs: readonly CustomFieldDefinition[],
): ConditionPredicate[] | null {
  const field = indicatorFieldKey(ind.id);
  const kind = indicatorFilterKind(ind, cfDefs);
  const range =
    typeof value === 'object' && value !== undefined
      ? (value as { from?: number; to?: number })
      : undefined;

  if (kind === 'numeric') {
    if (!range) return [];
    const predicates: ConditionPredicate[] = [];
    if (typeof range.from === 'number')
      predicates.push({ kind: 'field', field, op: 'gte', value: range.from });
    if (typeof range.to === 'number')
      predicates.push({ kind: 'field', field, op: 'lte', value: range.to });
    return predicates;
  }
  if (kind === 'money') {
    const currencyId = indicatorMoneyCurrencyId(ind, cfDefs);
    if (!currencyId) return null;
    if (!range) return [];
    const predicates: ConditionPredicate[] = [];
    if (typeof range.from === 'number')
      predicates.push({
        kind: 'field',
        field,
        op: 'gte',
        value: { amount: range.from, currencyId },
      });
    if (typeof range.to === 'number')
      predicates.push({ kind: 'field', field, op: 'lte', value: { amount: range.to, currencyId } });
    return predicates;
  }
  if (kind === 'boolean') {
    return typeof value === 'string' && value !== ''
      ? [{ kind: 'field', field, op: 'eq', value: value === 'true' }]
      : [];
  }
  return typeof value === 'string' && value !== ''
    ? [{ kind: 'field', field, op: 'contains', value }]
    : [];
}

/** Разделение атрибутных фильтров, показателей и предков панели на серверные предикаты и остаток. */
export function splitAttributeFilter(
  state: FilterState,
  definitions: readonly CustomFieldDefinition[],
  indicators?: readonly FolderIndicatorDef[],
  indicatorCfDefs: readonly CustomFieldDefinition[] = [],
  ancestorKindIds?: ReadonlySet<string>,
): AttributeFilterSplit {
  const byId = new Map(definitions.map((d) => [d.id, d]));
  const indById = new Map((indicators ?? []).map((ind) => [ind.id, ind]));
  const predicates: ConditionPredicate[] = [];
  const serverFieldIds = new Set<string>();
  const removedFieldIds = new Set<string>();
  for (const [fieldId, value] of Object.entries(state)) {
    if (!isActiveFilter(value)) continue;
    const ancKindId = ancestorKindIdOfKey(fieldId);
    if (ancKindId !== null) {
      if (ancestorKindIds && !ancestorKindIds.has(ancKindId)) {
        removedFieldIds.add(fieldId);
        continue;
      }
      if (typeof value === 'string' && value !== '') {
        predicates.push({ kind: 'field', field: ancestorFieldKey(ancKindId), op: 'eq', value });
        serverFieldIds.add(fieldId);
      }
      continue;
    }
    const indId = indicatorIdOfKey(fieldId);
    if (indId !== null) {
      if (!indicators) continue;
      const ind = indById.get(indId);
      if (!ind) {
        removedFieldIds.add(fieldId);
        continue;
      }
      const translated = indicatorPredicatesOf(ind, value, indicatorCfDefs);
      if (translated === null || translated.length === 0) continue;
      predicates.push(...translated);
      serverFieldIds.add(fieldId);
      continue;
    }
    const id = customFieldIdOfKey(fieldId);
    if (id === null) continue; // системное поле журнала — клиентское, как было
    const definition = byId.get(id);
    if (!definition) {
      removedFieldIds.add(fieldId);
      continue;
    }
    const translated = predicatesOf(definition, value);
    if (translated === null || translated.length === 0) continue;
    predicates.push(...translated);
    serverFieldIds.add(fieldId);
  }
  return { predicates, serverFieldIds, removedFieldIds };
}

/** Поля журнала, которые вид умеет СОХРАНИТЬ (#435, #1076, #469): кроме атрибутов
 *  cf.*, показателей ind.* и предков ancestor.* — «Стадия», «Состояние» и «Вид папки». */
export const PERSISTABLE_JOURNAL_FIELDS: ReadonlySet<string> = new Set([
  'stage',
  'systemState',
  'kind',
]);

export function isPersistableFilterField(fieldId: string): boolean {
  return (
    customFieldIdOfKey(fieldId) !== null ||
    indicatorIdOfKey(fieldId) !== null ||
    ancestorKindIdOfKey(fieldId) !== null ||
    PERSISTABLE_JOURNAL_FIELDS.has(fieldId)
  );
}

/** Условия панели, которые сохраняются в вид: атрибуты + показатели + предки + стадия/состояние/вид папки. */
export function persistablePredicates(
  state: FilterState,
  definitions: readonly CustomFieldDefinition[],
  indicators?: readonly FolderIndicatorDef[],
  indicatorCfDefs: readonly CustomFieldDefinition[] = [],
  ancestorKindIds?: ReadonlySet<string>,
): ConditionPredicate[] {
  const predicates = [
    ...splitAttributeFilter(state, definitions, indicators, indicatorCfDefs, ancestorKindIds)
      .predicates,
  ];
  const stage = state.stage;
  if (typeof stage === 'string' && stage) predicates.push({ kind: 'stage_is', stageId: stage });
  const systemState = state.systemState;
  if (typeof systemState === 'string' && systemState) {
    predicates.push({ kind: 'system_state', state: systemState as TaskSystemState });
  }
  const kind = state.kind;
  if (ancestorKindIds !== undefined && typeof kind === 'string' && kind) {
    predicates.push({ kind: 'type_is', typeId: kind });
  }
  return predicates;
}

/**
 * Раздел сохранённых условий вида (#1076, ревью): `panel` — то, что панель
 * фильтра выражает БЕЗ потерь (из него строится её состояние), `base` — всё
 * остальное.
 */
export function splitViewFilter(
  filter: readonly ConditionPredicate[],
  definitions: readonly CustomFieldDefinition[],
  indicators?: readonly FolderIndicatorDef[],
  indicatorCfDefs: readonly CustomFieldDefinition[] = [],
  ancestorKindIds?: ReadonlySet<string>,
): { panel: ConditionPredicate[]; base: ConditionPredicate[] } {
  const key = (predicate: ConditionPredicate) => canonicalJson(predicate);
  const roundTrip = (list: readonly ConditionPredicate[]) =>
    new Set(
      persistablePredicates(
        predicatesToFilterState([...list], { includeKind: ancestorKindIds !== undefined }),
        definitions,
        indicators,
        indicatorCfDefs,
        ancestorKindIds,
      ).map(key),
    );
  const reproduced = roundTrip(filter);
  let panel = filter.filter((predicate) => reproduced.has(key(predicate)));
  const again = roundTrip(panel);
  if (again.size !== panel.length || panel.some((predicate) => !again.has(key(predicate)))) {
    panel = [];
  }
  const inPanel = new Set(panel.map(key));
  return { panel, base: filter.filter((predicate) => !inPanel.has(key(predicate))) };
}
