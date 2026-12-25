import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';

import { ApiError } from '../../../shared/api-client.js';

/** Явное состояние ошибки загрузки проекта / журнала / структуры с кнопкой «Повторить» при сбое сети/5xx. */
export function ProjectErrorState({
  error,
  fallbackMessage,
  onRetry,
}: {
  error?: unknown;
  fallbackMessage: string;
  onRetry?: () => void;
}) {
  const isAccessOrMissing =
    error instanceof ApiError && (error.status === 403 || error.status === 404);
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center text-sm text-muted-foreground">
      <span>{isAccessOrMissing ? ui.projects.notFoundOrForbidden : fallbackMessage}</span>
      {!isAccessOrMissing && onRetry ? (
        <Button type="button" variant="ghost" onClick={onRetry}>
          {ui.common.retry}
        </Button>
      ) : null}
    </div>
  );
}
