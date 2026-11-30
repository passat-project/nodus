import type {
  CustomFieldRef,
  CustomFieldValue,
  CustomFieldValues,
  UpdateMyProfileDto,
  UpdateUserDto,
  UserCard,
} from '@nodus/contracts';

/** Переменные правки карточки: тело (`PATCH`) + подсказки имён ссылок для
 *  оптимистичного кэша (#814): редактор значения отдаёт выбранную запись
 *  сразу, не дожидаясь ответа сервера с `customFieldRefs`. */
export interface UpdateUserVars {
  body: UpdateUserDto;
  customFieldRefs?: readonly CustomFieldRef[];
}

/** Своя карточка через `/me`: та же подсказка ссылок, тело — strict-allowlist
 *  профиля (свои значения атрибутов входят с #814). */
export interface UpdateMyProfileVars {
  body: UpdateMyProfileDto;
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

/**
 * Оптимистичный патч карточки сотрудника (#441, #814): один хелпер для
 * админской правки и `/me`. `roleIds` — не поле карточки, в кэш не кладём;
 * `customFields` — ПАТЧ ключей, а не весь JSONB: мержим (null удаляет), иначе
 * правка одного атрибута стирала бы остальные (Р15). Ссылки — свежие поверх
 * прежних. `undefined`-поля контракта не затирают карточку (частичный PATCH).
 */
export function applyCardPatch(
  card: UserCard,
  body: UpdateUserDto | UpdateMyProfileDto,
  customFieldRefs?: readonly CustomFieldRef[],
): UserCard {
  const fields: Record<string, unknown> = { ...body };
  delete fields.roleIds;
  delete fields.customFields;
  const next = { ...card, ...fields } as UserCard;
  if (body.customFields) {
    next.customFields = patchedValues(card.customFields, body.customFields);
  }
  const refs = mergedRefs(card.customFieldRefs, customFieldRefs);
  if (refs.length > 0) next.customFieldRefs = refs;
  return next;
}
