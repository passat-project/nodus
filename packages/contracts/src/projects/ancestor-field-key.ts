import { z } from 'zod';

/**
 * Единый префикс и разбор ключей поля «Папка выше типа …» (`ancestor.<kindId>`, #469) —
 * симметрично `custom-field-key.ts` (`cf.<uuid>`) и `indicator-field-key.ts` (`ind.<uuid>`).
 * Вынесен в безцикловый файл для использования в `condition-query.ts` и `list-view.schemas.ts`.
 */

export const ANCESTOR_KEY_PREFIX = 'ancestor.' as const;

export const ancestorFieldKeySchema = z.templateLiteral([ANCESTOR_KEY_PREFIX, z.uuid()]);
export type AncestorFieldKey = z.infer<typeof ancestorFieldKeySchema>;

/** Собрать ключ поля ближайшей родительской папки заданного типа `ancestor.<kindId>`. */
export function ancestorFieldKey(kindId: string): AncestorFieldKey {
  return `${ANCESTOR_KEY_PREFIX}${kindId}`;
}

/** Извлечь UUID типа родительской папки из ключа `ancestor.<kindId>` (иначе `null`). */
export function ancestorKindIdOfKey(key: string): string | null {
  if (!key.startsWith(ANCESTOR_KEY_PREFIX)) return null;
  const id = key.slice(ANCESTOR_KEY_PREFIX.length);
  return z.uuid().safeParse(id).success ? id : null;
}

/** Проверить, является ли ключ полем «Папка выше типа …». */
export function isAncestorFieldKey(key: string): key is AncestorFieldKey {
  return ancestorKindIdOfKey(key) !== null;
}
