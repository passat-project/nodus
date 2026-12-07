import { z } from 'zod';

import type { CustomFieldDefinition } from './custom-field.schemas.js';
import { isCustomFieldValueFilled, type CustomFieldValues } from './custom-field-values.js';

/**
 * Обязательные при приглашении атрибуты сотрудника (#815). Флаг живёт у
 * определения (`requiredOnInvite`), но действует только на атрибут с местом
 * «Карточка сотрудника»; сервер дополнительно проверяет это при сохранении.
 *
 * «Заполнено» — по каноническому `isCustomFieldValueFilled`: непустая строка
 * (не дефис-маркер `"-"`/`"—"`), конечное число (в т.ч. `0`), деньги, `true`,
 * непустой массив. Умолчания карточка сотрудника не исполняет (#814), поэтому
 * они обязательность не закрывают.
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

/** Из обязательных не заполнены: значения нет или оно пустое по правилам кастомных полей. */
export function missingRequiredOnInvite<T extends InviteEmployeeField>(
  definitions: readonly T[],
  values: CustomFieldValues,
): T[] {
  return requiredOnInviteFields(definitions).filter(
    (definition) => !isCustomFieldValueFilled(values[definition.id]),
  );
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
