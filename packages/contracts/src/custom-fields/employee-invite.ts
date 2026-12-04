import { z } from 'zod';

import type { CustomFieldDefinition } from './custom-field.schemas.js';
import type { CustomFieldValues } from './custom-field-values.js';

/**
 * Обязательные при приглашении атрибуты сотрудника (#815). Флаг живёт у
 * определения (`requiredOnInvite`), но действует только на атрибут с местом
 * «Карточка сотрудника»; сервер дополнительно проверяет это при сохранении.
 *
 * «Заполнено» — значение реально есть в карте значений. У флага значение
 * `false` в текущей грамматике означает отсутствие (хранится только `true`),
 * у списков пустота — отсутствие ключа. Умолчания карточка сотрудника не
 * исполняет (#814), поэтому они обязательность не закрывают.
 */
export type InviteEmployeeField = Pick<
  CustomFieldDefinition,
  'id' | 'name' | 'requiredOnInvite' | 'bindings'
>;

/** Атрибуты, которые нужно заполнить при приглашении. */
export function requiredOnInviteFields<T extends InviteEmployeeField>(
  definitions: readonly T[],
): T[] {
  return definitions.filter(
    (definition) => definition.requiredOnInvite === true && definition.bindings.employeeCard,
  );
}

/** Из обязательных не заполнены: ключа значения нет. */
export function missingRequiredOnInvite<T extends InviteEmployeeField>(
  definitions: readonly T[],
  values: CustomFieldValues,
): T[] {
  return requiredOnInviteFields(definitions).filter((definition) => {
    const value = values[definition.id];
    // `false` у флага — тоже «пусто» (грамматика хранит только true); значение
    // другого типа false не бывает, поэтому проверка безопасна для всех типов.
    return value === undefined || value === false;
  });
}

/** `details` ошибки `CUSTOM_FIELD_REQUIRED`: что именно не заполнено. */
export const missingOnInviteDetailsSchema = z
  .object({
    fields: z
      .array(
        z
          .object({
            fieldId: z.uuid(),
            name: z.string().min(1),
          })
          .strict(),
      )
      .min(1),
  })
  .strict();
export type MissingOnInviteDetails = z.infer<typeof missingOnInviteDetailsSchema>;
