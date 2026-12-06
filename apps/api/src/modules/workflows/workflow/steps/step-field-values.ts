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

/** Данные окна кнопки цели из значений шага (включая комментарий и итог перевода, #557). */
export function formOf(
  values: StepFieldValues,
  comment: string,
  resultText?: string,
): TransitionFormInput | undefined {
  const fields: NonNullable<TransitionFormInput['fields']> = {};
  if (values.deadline !== undefined) fields.deadline = values.deadline;
  if (values.system?.endDate !== undefined) fields.endDate = values.system.endDate;
  if (values.customFields && Object.keys(values.customFields).length > 0) {
    fields.customFields = values.customFields as NonNullable<
      NonNullable<TransitionFormInput['fields']>['customFields']
    >;
  }
  const form: TransitionFormInput = {
    ...(Object.keys(fields).length > 0 ? { fields } : {}),
    ...(comment.trim() ? { comment: comment.trim() } : {}),
    ...(resultText?.trim() ? { result: { text: resultText.trim(), messageIds: [] } } : {}),
  };
  return Object.keys(form).length > 0 ? form : undefined;
}

/** Системные поля письма в шаге «Изменить поля» (#463). */
export function isLetterSystemField(
  field: string,
): field is 'resolution' | 'executor' | 'resolver' | 'addressee' {
  return (
    field === 'resolution' || field === 'executor' || field === 'resolver' || field === 'addressee'
  );
}

/** ISO-дата `YYYY-MM-DD` или `null` (крайний срок проекта `endDate`, #856). */
export function isIsoDate(value: unknown): value is string | null {
  return value === null || (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value));
}

/** Системный актор правил без владельца (`workflow-rules.worker.ts`). */
export const NIL_ACTOR_ID = '00000000-0000-0000-0000-000000000000';
