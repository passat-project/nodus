import { z } from 'zod';

/**
 * Единый префикс и разбор ключей показателей папки (`ind.<uuid>`) —
 * симметрично `custom-field-key.ts` (`cf.<uuid>`). Вынесен в отдельный
 * безцикловый файл, чтобы импортироваться и в `condition-query.ts`, и в
 * `list-view.schemas.ts`, и в `folder-indicator.schemas.ts`.
 */

export const INDICATOR_KEY_PREFIX = 'ind.' as const;

export const indicatorFieldKeySchema = z.templateLiteral([INDICATOR_KEY_PREFIX, z.uuid()]);
export type IndicatorFieldKey = z.infer<typeof indicatorFieldKeySchema>;

/** Собрать ключ поля показателя `ind.<uuid>`. */
export function indicatorFieldKey(indicatorId: string): IndicatorFieldKey {
  return `${INDICATOR_KEY_PREFIX}${indicatorId}`;
}

/** Извлечь UUID показателя из ключа `ind.<uuid>` (иначе `null`). */
export function indicatorIdOfKey(key: string): string | null {
  if (!key.startsWith(INDICATOR_KEY_PREFIX)) return null;
  const id = key.slice(INDICATOR_KEY_PREFIX.length);
  return z.uuid().safeParse(id).success ? id : null;
}
