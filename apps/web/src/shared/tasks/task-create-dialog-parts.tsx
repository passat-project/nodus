import { ErrorCode, errorMessages, ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';

import type { CreateFailure } from './task-create-errors.js';
import { TaskCreateFailure } from './task-create-secret-members.js';

/**
 * Вспомогательные части окна создания задачи (#468, #1808, #1969):
 * алерт ошибки загрузки типов, алерт подбора формы и закреплённый подвал ошибок/валидации.
 */

/** Алерт сбоя загрузки списка типов задач с кнопкой повтора (#1969). */
export function TaskCreateTypesAlert({ onRetry }: { onRetry?: () => void }) {
  return (
    <div
      role="alert"
      data-task-create-types-error=""
      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-danger/30 bg-danger-soft/50 px-3 py-2.5 text-sm text-danger"
    >
      <span>{ui.taskCreate.typesLoadError}</span>
      {onRetry ? (
        <Button type="button" variant="ghost" size="sm" onClick={onRetry}>
          {ui.taskCreate.typesLoadRetry}
        </Button>
      ) : null}
    </div>
  );
}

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

/** Закреплённый над кнопками подвал ошибок и подсказок обязательных полей окна создания
 *  (#1969, #1978): зарезервированный слот `min-h-5` держит постоянную высоту диалога
 *  (`Δh = 0px`, канон `nodus-ui-style`), чтобы окно не прыгало при заполнении последнего поля. */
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
  const hasFailure = Boolean(failure && (failure.secretMembers || failure.message));
  return (
    <div data-task-create-alerts="" data-slot="task-create-alerts" className="shrink-0 px-4 pt-2">
      <div className="flex min-h-5 flex-col gap-1.5">
        {hasFailure && failure ? <TaskCreateFailure failure={failure} {...notice} /> : null}
        {pastDateKeys.length > 0 ? (
          <p
            id="task-create-past-date"
            className="text-xs leading-5 text-danger"
            aria-live="polite"
          >
            {errorMessages[ErrorCode.PROCESS_TYPE_DATE_IN_PAST]}
          </p>
        ) : null}
        {missingCount > 0 ? (
          <p
            id="task-create-missing"
            className="text-xs leading-5 text-muted-foreground"
            aria-live="polite"
          >
            {ui.taskCreate.missing} <span className="text-foreground">{missingText}</span>
          </p>
        ) : null}
      </div>
    </div>
  );
}
