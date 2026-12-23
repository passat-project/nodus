import { ErrorCode, errorMessages, ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';

import type { CreateFailure } from './task-create-errors.js';
import { TaskCreateFailure } from './task-create-secret-members.js';

/**
 * Вспомогательные части тела окна создания задачи (#468, #1808):
 * алерт ошибки подбора формы и подвал валидации.
 */

/** Алерт ошибки запроса `resolve-creation` с кнопкой повтора (#1808 Р9). */
export function TaskCreateResolveAlert({ onRetry }: { onRetry?: () => void }) {
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-danger/30 bg-danger-soft/50 px-3 py-2.5 text-sm text-danger"
    >
      <span>{ui.automation.creation.variants.resolveError}</span>
      {onRetry ? (
        <Button type="button" variant="ghost" size="sm" onClick={onRetry}>
          {ui.automation.creation.variants.resolveRetry}
        </Button>
      ) : null}
    </div>
  );
}

/** Подвал ошибок и подсказок обязательных полей формы создания задачи. */
export function TaskCreateBodyAlerts({
  failure,
  notice,
  pastDateKeys,
  missingCount,
  missingText,
}: {
  failure: CreateFailure | null;
  notice: { names: readonly string[]; canFix: boolean; projectName?: string };
  pastDateKeys: readonly string[];
  missingCount: number;
  missingText: string;
}) {
  return (
    <>
      {failure ? <TaskCreateFailure failure={failure} {...notice} /> : null}
      {pastDateKeys.length > 0 ? (
        <p id="task-create-past-date" className="text-xs text-danger" aria-live="polite">
          {errorMessages[ErrorCode.PROCESS_TYPE_DATE_IN_PAST]}
        </p>
      ) : null}
      {missingCount > 0 ? (
        <p id="task-create-missing" className="text-xs text-muted-foreground" aria-live="polite">
          {ui.taskCreate.missing} <span className="text-foreground">{missingText}</span>
        </p>
      ) : null}
    </>
  );
}
