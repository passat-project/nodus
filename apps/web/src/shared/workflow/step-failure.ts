import { ErrorCode, stepFailureDetailsSchema, ui } from '@nodus/contracts';
import { toast } from 'sonner';

import { ApiError } from '../api-client.js';

/**
 * Отказ шага при нажатии кнопки (#634, 409 `WORKFLOW_STEP_FAILED`): шаг
 * выполняется в транзакции нажатия, поэтому его ошибка отменяет нажатие
 * целиком. Нажавшему показываем номер и вид шага, причину и запись, на
 * которой шаг упал, — без этого «кнопка не сработала» не объясняет ничего.
 */

/** Описание отказа шага одной строкой: «Шаг 3 «Уведомить»: … — «Задача»».
 *  null — `details` не похожи на отказ шага (вызывающий покажет общий текст). */
export function stepFailureText(details: unknown): string | null {
  const parsed = stepFailureDetailsSchema.safeParse(details);
  if (!parsed.success) return null;
  const failure = parsed.data;
  const s = ui.automation.steps;
  const kindNames: Readonly<Record<string, string | undefined>> = s.kinds;
  const kind = kindNames[failure.stepKind] ?? failure.stepKind;
  const record = failure.record
    ? ` — «${failure.record.name}»`
    : failure.hiddenRecord
      ? ` — ${s.failure.hiddenRecord}`
      : '';
  const detail = failure.detail ? `. ${failure.detail}` : '';
  return `${s.stepNumber} ${failure.step} «${kind}»: ${s.failure.reasons[failure.reason]}${record}${detail}`;
}

/** Тост отказа шага: заголовок «Кнопка не сработала» и описание с шагом,
 *  причиной и записью. false — ошибка не про шаг: вызывающий показывает
 *  свой текст (причины проверок, общий словарь). */
export function toastStepFailure(error: unknown): boolean {
  if (!(error instanceof ApiError) || error.code !== ErrorCode.WORKFLOW_STEP_FAILED) return false;
  const description = stepFailureText(error.details);
  if (description === null) return false;
  toast.error(ui.automation.steps.failure.title, { description });
  return true;
}
