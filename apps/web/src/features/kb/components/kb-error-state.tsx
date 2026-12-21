import { AlertTriangle, BookOpen, RefreshCw } from 'lucide-react';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';

import { ApiError } from '../../../shared/api-client.js';

const t = ui.kb;

/** Определяет, относится ли ошибка к отказу в доступе или отсутствию сущности (`403`/`404`). */
export function isKbNotFoundOrForbidden(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 403 || error.status === 404);
}

/**
 * Универсальный экран ошибки для Базы знаний (#1709):
 * различает «не найдено / нет доступа» (`403`/`404`) и временную ошибку сети/сервера (`5xx`)
 * с явной кнопкой повтора запроса (`refetch`), исключая вечные скелетоны и ложные пустые экраны.
 */
export function KbErrorState({
  error,
  notFoundTitle = t.notFoundTitle,
  notFoundHint = t.notFoundHint,
  onRetry,
  onBack,
  compact = false,
}: {
  error: unknown;
  notFoundTitle?: string;
  notFoundHint?: string;
  onRetry?: () => void;
  onBack?: () => void;
  compact?: boolean;
}) {
  const isAccessOrMissing = isKbNotFoundOrForbidden(error);
  const title = isAccessOrMissing ? notFoundTitle : t.loadErrorTitle;
  const hint = isAccessOrMissing ? notFoundHint : t.loadErrorHint;

  return (
    <div
      className={
        compact
          ? 'flex flex-col items-center justify-center px-3 py-6 text-center'
          : 'flex h-full flex-1 flex-col items-center justify-center bg-card p-8 text-center'
      }
    >
      {isAccessOrMissing ? (
        <BookOpen
          className={
            compact
              ? 'mb-2 size-6 text-muted-foreground/50'
              : 'mb-3 size-10 text-muted-foreground/50'
          }
        />
      ) : (
        <AlertTriangle
          className={compact ? 'mb-2 size-6 text-warning' : 'mb-3 size-10 text-warning'}
        />
      )}
      <h2
        className={
          compact ? 'text-sm font-medium text-foreground' : 'text-lg font-semibold text-foreground'
        }
      >
        {title}
      </h2>
      <p
        className={
          compact
            ? 'mt-1 max-w-xs text-xs text-muted-foreground'
            : 'mt-1 max-w-md text-sm text-muted-foreground'
        }
      >
        {hint}
      </p>
      <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
        {!isAccessOrMissing && onRetry ? (
          <Button type="button" size="sm" variant="outline" onClick={onRetry}>
            <RefreshCw className="mr-1.5 size-3.5" />
            {t.retryLoad}
          </Button>
        ) : null}
        {onBack ? (
          <Button type="button" size="sm" onClick={onBack}>
            {t.backToKb}
          </Button>
        ) : null}
      </div>
    </div>
  );
}
