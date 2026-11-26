import type {
  CustomFieldRef,
  CustomFieldValue,
  CustomFieldValues,
  UpdateUserDto,
} from '@nodus/contracts';

/** Переменные правки карточки: тело (`PATCH`) + подсказки имён ссылок для
 *  оптимистичного кэша (#814): редактор значения отдаёт выбранную запись
 *  сразу, не дожидаясь ответа сервера с `customFieldRefs`. */
export interface UpdateUserVars {
  body: UpdateUserDto;
  customFieldRefs?: readonly CustomFieldRef[];
}

/** Частичный патч значений атрибутов: null удаляет ключ (сервер — так же). */
export function patchedValues(
  current: CustomFieldValues | undefined,
  patch: Record<string, CustomFieldValue | null>,
): CustomFieldValues {
  const next: CustomFieldValues = { ...(current ?? {}) };
  for (const [fieldId, value] of Object.entries(patch)) {
    if (value === null) delete next[fieldId];
    else next[fieldId] = value;
  }
  return next;
}

/** Свежие ссылки поверх прежних (ключ `kind:id`): выбранное имя видно сразу. */
export function mergedRefs(
  base: readonly CustomFieldRef[] | undefined,
  extra: readonly CustomFieldRef[] | undefined,
): CustomFieldRef[] {
  const merged = new Map((base ?? []).map((ref) => [`${ref.kind}:${ref.id}`, ref]));
  for (const ref of extra ?? []) merged.set(`${ref.kind}:${ref.id}`, ref);
  return [...merged.values()];
}
