import type { CustomFieldRef } from '@nodus/contracts';

/** Свежие ссылки выбранного значения поверх прежних (имя до ответа сервера).
 *  Вынесено из формы приглашения (#815) для прямого теста. */
export function mergeRefs(
  base: readonly CustomFieldRef[],
  picked?: readonly CustomFieldRef[],
): CustomFieldRef[] {
  const merged = new Map(base.map((ref) => [`${ref.kind}:${ref.id}`, ref]));
  for (const ref of picked ?? []) merged.set(`${ref.kind}:${ref.id}`, ref);
  return [...merged.values()];
}
