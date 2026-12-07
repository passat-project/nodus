import type { CustomFieldDefinition, FolderIndicatorDef, ListEntity } from '@nodus/contracts';
import { indicatorFieldKey, listSystemFieldLabel } from '@nodus/contracts';

import { GROUPABLE_SYSTEM_FIELDS } from './list-ext-query.js';

/** Вариант выбора поля в панели (группировка/итог). */
export interface ListFieldOption {
  value: string;
  label: string;
}

/**
 * Поля группировки панели (#435, #865): системные, чьё значение есть в DTO строк
 * (GROUPABLE_SYSTEM_FIELDS), атрибуты места и показатели типов папок (`ind.*`).
 */
export function groupFieldOptions(
  entity: ListEntity,
  definitions: readonly CustomFieldDefinition[] | undefined,
  indicators?: readonly FolderIndicatorDef[],
): ListFieldOption[] {
  const system = GROUPABLE_SYSTEM_FIELDS[entity].map((field) => ({
    value: field,
    label: listSystemFieldLabel(entity, field),
  }));
  const attributes = (definitions ?? [])
    .map<ListFieldOption>((definition) => ({
      value: `cf.${definition.id}`,
      label: definition.name,
    }))
    .filter((option, index, all) => all.findIndex((o) => o.value === option.value) === index);
  const indOptions: ListFieldOption[] =
    entity === 'folder'
      ? (indicators ?? [])
          .map<ListFieldOption>((ind) => ({ value: indicatorFieldKey(ind.id), label: ind.name }))
          .filter((option, index, all) => all.findIndex((o) => o.value === option.value) === index)
      : [];
  return [...system, ...indOptions, ...attributes];
}

/** Поля числовых итогов: системные, числовые атрибуты и числовые сводки папок (#865). */
export function numericFieldOptions(
  entity: ListEntity,
  definitions: readonly CustomFieldDefinition[] | undefined,
  indicators?: readonly FolderIndicatorDef[],
): ListFieldOption[] {
  const system: ListFieldOption[] =
    entity === 'task'
      ? [{ value: 'number', label: listSystemFieldLabel(entity, 'number') }]
      : entity === 'letter'
        ? [
            { value: 'assignmentsCount', label: listSystemFieldLabel(entity, 'assignmentsCount') },
            { value: 'spentMinutes', label: listSystemFieldLabel(entity, 'spentMinutes') },
          ]
        : [];
  const attributes = (definitions ?? [])
    .filter(
      (definition) =>
        definition.type === 'number' ||
        definition.type === 'money' ||
        definition.type === 'duration',
    )
    .map<ListFieldOption>((definition) => ({
      value: `cf.${definition.id}`,
      label: definition.name,
    }));
  const indOptions: ListFieldOption[] =
    entity === 'folder'
      ? (indicators ?? [])
          .filter(
            (ind) =>
              ind.kind === 'summary' &&
              (ind.aggregate.fn === 'count' ||
                ind.aggregate.fn === 'ratio' ||
                ind.aggregate.fn === 'sum' ||
                ind.aggregate.fn === 'min' ||
                ind.aggregate.fn === 'max'),
          )
          .map<ListFieldOption>((ind) => ({ value: indicatorFieldKey(ind.id), label: ind.name }))
          .filter((option, index, all) => all.findIndex((o) => o.value === option.value) === index)
      : [];
  return [...system, ...indOptions, ...attributes];
}
