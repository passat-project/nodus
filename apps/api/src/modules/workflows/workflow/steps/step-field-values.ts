import { taskPrioritySchema, type TransitionFormInput } from '@nodus/contracts';

import type { StepFieldValues } from '../../../../core/ports/workflow-step-target.port.js';

/**
 * Значения полей шага (#634): проверка системных полей и данные окна кнопки
 * цели. Вынесено из `StepRunner`, чтобы проверки значения жили рядом с
 * преобразованием в ввод окна (I5: файл исполнителя уже на лимите строк).
 */

/** Срок шага: ISO-момент или `null` (осознанная очистка). */
export function isDeadline(value: unknown): value is string | null {
  return value === null || (typeof value === 'string' && !Number.isNaN(Date.parse(value)));
}

/** Приоритет шага — словарь задачи (`taskPrioritySchema`). */
export function isPriority(value: unknown): value is NonNullable<StepFieldValues['priority']> {
  return taskPrioritySchema.safeParse(value).success;
}

/** Данные окна кнопки цели из значений шага. */
export function formOf(values: StepFieldValues, comment: string): TransitionFormInput | undefined {
  const fields: NonNullable<TransitionFormInput['fields']> = {};
  if (values.deadline !== undefined) fields.deadline = values.deadline;
  if (values.customFields && Object.keys(values.customFields).length > 0) {
    fields.customFields = values.customFields as NonNullable<
      NonNullable<TransitionFormInput['fields']>['customFields']
    >;
  }
  const form: TransitionFormInput = {
    ...(Object.keys(fields).length > 0 ? { fields } : {}),
    ...(comment.trim() ? { comment: comment.trim() } : {}),
  };
  return Object.keys(form).length > 0 ? form : undefined;
}
