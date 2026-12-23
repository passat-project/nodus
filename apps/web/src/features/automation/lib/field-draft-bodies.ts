import {
  isFilterableRefType,
  isMultipleCapableType,
  type CreateCustomFieldBody,
  type CustomFieldDefault,
  type CustomFieldDefinition,
  type CustomFieldSettings,
  type CustomFieldSettingsPatch,
  type CustomFieldType,
  type FilterGroup,
  type UpdateCustomFieldBody,
} from '@nodus/contracts';

import { onCreateOf } from './counter-draft.js';
import { draftType, pruneBindingFormulas, type FieldDraft } from './field-draft.js';

/** Тела API окна атрибута (#431, ревизия #631/#630, расширение #1748/#1749):
 *  создание и правка из черновика — только изменённые ключи. */

/** Умолчание не-списка: режим «Нет» сбрасывает выбранное значение. */
export function scalarDefault(draft: FieldDraft): CustomFieldDefault | null {
  return draft.defaultMode === 'none' ? null : draft.defaultValue;
}

/** Умолчание списка из отмеченных вариантов (временные id → серверные). */
export function listDefault(
  draft: FieldDraft,
  _type: CustomFieldType,
  ids: ReadonlyMap<string, string>,
): CustomFieldDefault | null {
  const kept = new Set(draft.options.map((option) => option.id));
  const picked = draft.defaultOptionIds.filter((id) => kept.has(id)).map((id) => ids.get(id) ?? id);
  if (picked.length === 0) return null;
  return { kind: 'static', value: draft.modifier ? picked : picked[0]! };
}

/** Нормализует `filterTree`: пустое дерево без условий считается отсутствующим (`null`). */
function normalizedFilterTree(tree: FilterGroup | null | undefined): FilterGroup | null {
  if (!tree || tree.items.length === 0) return null;
  return tree;
}

/** Настройки нового атрибута по его типу и состоянию черновика. */
function settingsOf(draft: FieldDraft, type: CustomFieldType): CustomFieldSettings {
  const settings: CustomFieldSettings = {};
  if (type === 'number') settings.precision = draft.settings.precision ?? 0;
  if (type === 'money') settings.currencyId = draft.settings.currencyId ?? null;
  if (type === 'registry_row' && draft.settings.registryId) {
    settings.registryId = draft.settings.registryId;
  }
  if (isMultipleCapableType(type) && draft.modifier) {
    settings.multiple = true;
  }
  if (isFilterableRefType(type)) {
    const tree = normalizedFilterTree(draft.settings.filterTree);
    if (tree) settings.filterTree = tree;
  }
  return settings;
}

/** Тело `POST /custom-fields` для создания нового атрибута. */
export function createBody(
  draft: FieldDraft,
  extra: { dictionaryId?: string; defaultValue?: CustomFieldDefault | null },
): CreateCustomFieldBody {
  const type = draftType(draft)!;
  const hint = draft.hint.trim();
  const baseSettings = settingsOf(draft, type);
  return {
    type,
    name: draft.name.trim(),
    ...(hint ? { hint } : {}),
    settings: extra.dictionaryId
      ? { ...baseSettings, dictionaryId: extra.dictionaryId }
      : baseSettings,
    defaultValue: extra.defaultValue !== undefined ? extra.defaultValue : scalarDefault(draft),
    reportIndexed: draft.reportIndexed,
    isCompany: draft.isCompany,
    // #815: флаг существует только вместе с «Карточкой сотрудника».
    requiredOnInvite: draft.bindings.employeeCard ? draft.requiredOnInvite : false,
    // Глобальная переменная привязок не имеет; «Карточка сотрудника» живёт
    // внутри bindings (#814) и уходит вместе с набором.
    ...(draft.isCompany
      ? {}
      : {
          bindings: draft.bindings,
          ...(type === 'counter'
            ? {}
            : { bindingFormulas: pruneBindingFormulas(draft.bindingFormulas, draft.bindings) }),
        }),
    ...(type === 'counter'
      ? { numbering: draft.numbering, numberingOnCreate: onCreateOf(draft) }
      : {}),
    ...(type === 'counter' &&
    draft.numbering.containers.length === 0 &&
    draft.numberingNext !== null
      ? { numberingNext: draft.numberingNext }
      : {}),
  };
}

/** Тело правки — только изменённые ключи (null — правок нет). */
export function patchBody(
  definition: CustomFieldDefinition,
  draft: FieldDraft,
  defaultValue: CustomFieldDefault | null,
): UpdateCustomFieldBody | null {
  const type = draftType(draft)!;
  const body: UpdateCustomFieldBody = {};
  const name = draft.name.trim();
  const hint = draft.hint.trim() || null;
  if (name !== definition.name) body.name = name;
  if (hint !== definition.hint) body.hint = hint;
  if (type !== definition.type) body.type = type;

  const settingsPatch: CustomFieldSettingsPatch = {};
  if (
    type === 'number' &&
    (draft.settings.precision ?? 0) !== (definition.settings.precision ?? 0)
  ) {
    settingsPatch.precision = draft.settings.precision ?? 0;
  }
  if (type === 'money' && draft.settings.currencyId !== definition.settings.currencyId) {
    settingsPatch.currencyId = draft.settings.currencyId ?? null;
  }
  if (isMultipleCapableType(type)) {
    const prevMultiple = definition.settings.multiple === true;
    if (draft.modifier !== prevMultiple) {
      settingsPatch.multiple = draft.modifier;
    }
  }
  if (isFilterableRefType(type)) {
    const nextTree = normalizedFilterTree(draft.settings.filterTree);
    const prevTree = normalizedFilterTree(definition.settings.filterTree);
    if (JSON.stringify(nextTree) !== JSON.stringify(prevTree)) {
      settingsPatch.filterTree = nextTree;
    }
  }
  if (Object.keys(settingsPatch).length > 0) body.settings = settingsPatch;

  if (JSON.stringify(defaultValue) !== JSON.stringify(definition.defaultValue))
    body.defaultValue = defaultValue;
  if (
    !definition.isCompany &&
    JSON.stringify(draft.bindings) !== JSON.stringify(definition.bindings)
  )
    body.bindings = draft.bindings;
  if (draft.reportIndexed !== definition.reportIndexed) body.reportIndexed = draft.reportIndexed;
  if (draft.requiredOnInvite !== (definition.requiredOnInvite === true))
    body.requiredOnInvite = draft.requiredOnInvite;
  const nextBindingFormulas = pruneBindingFormulas(draft.bindingFormulas, draft.bindings);
  if (
    type !== 'counter' &&
    !definition.isCompany &&
    JSON.stringify(nextBindingFormulas) !== JSON.stringify(definition.bindingFormulas ?? {})
  )
    body.bindingFormulas = nextBindingFormulas;
  if (
    type === 'counter' &&
    JSON.stringify(draft.numbering) !== JSON.stringify(definition.numbering?.rule ?? null)
  )
    body.numbering = draft.numbering;
  const onCreate = onCreateOf(draft);
  if (
    type === 'counter' &&
    JSON.stringify([...onCreate].sort()) !==
      JSON.stringify([...(definition.numbering?.onCreate ?? [])].sort())
  )
    body.numberingOnCreate = onCreate;
  return Object.keys(body).length > 0 ? body : null;
}
