import type { TimeEntryHistoryItem } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { formatDuration } from '../../../../shared/lib/minutes.js';
import { formatDateRu, parseIsoDate } from '../../../../shared/ui/date-time-grid.js';

/** Форматирует дату `YYYY-MM-DD` в полную деловую дату `ДД.ММ.ГГГГ`. */
export function formatWorkDateFull(iso: string): string {
  const parsed = parseIsoDate(iso);
  return parsed ? formatDateRu(parsed) : iso;
}

/** Форматирует timestamp события в `ДД.ММ.ГГГГ ЧЧ:ММ`. */
function formatEventDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${formatDateRu(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Собирает человекочитаемое описание события истории времени (#1374). */
export function describeTimeHistoryItem(item: TimeEntryHistoryItem): string {
  const dur = (m: number) => formatDuration(m, ui.tasks.hoursShort, ui.tasks.minutesShort);
  if (item.kind === 'created') {
    const prefix =
      item.method === 'timer' ? ui.tasks.timeHistoryAddedTimer : ui.tasks.timeHistoryAdded;
    const parts: string[] = [prefix];
    if (item.minutes !== null) parts.push(dur(item.minutes));
    if (item.date) parts.push(`(${formatWorkDateFull(item.date)})`);
    if (item.comment) parts.push(`«${item.comment}»`);
    return parts.join(' ');
  }
  if (item.kind === 'deleted') {
    const parts: string[] = [ui.tasks.timeHistoryDeleted];
    if (item.entryAuthor && item.entryAuthor.id !== item.actor?.id) {
      parts.push(item.entryAuthor.displayName);
    }
    if (item.minutes !== null) parts.push(dur(item.minutes));
    if (item.date) parts.push(`(${formatWorkDateFull(item.date)})`);
    if (item.comment) parts.push(`«${item.comment}»`);
    return parts.join(' ');
  }
  const diffs: string[] = [];
  if (item.changes?.date) {
    diffs.push(
      `${ui.tasks.timeHistoryFieldDate}: ${formatWorkDateFull(item.changes.date.from)} → ${formatWorkDateFull(item.changes.date.to)}`,
    );
  }
  if (item.changes?.minutes) {
    diffs.push(
      `${ui.tasks.timeHistoryFieldDuration}: ${dur(item.changes.minutes.from)} → ${dur(item.changes.minutes.to)}`,
    );
  }
  if (item.changes?.comment) {
    const from = item.changes.comment.from ? `«${item.changes.comment.from}»` : '—';
    const to = item.changes.comment.to ? `«${item.changes.comment.to}»` : '—';
    diffs.push(`${ui.tasks.timeHistoryFieldComment}: ${from} → ${to}`);
  }
  const authorHint =
    item.entryAuthor && item.entryAuthor.id !== item.actor?.id
      ? ` (${item.entryAuthor.displayName})`
      : '';
  return diffs.length > 0
    ? `${ui.tasks.timeHistoryEdited}${authorHint}: ${diffs.join(', ')}`
    : `${ui.tasks.timeHistoryEdited}${authorHint}`;
}

/** Компактная история правок одной записи (раскрывается под строкой по клику на «изм.», #1374). */
export function TimeEntryInlineHistory({
  items,
  isLoading,
}: {
  items: readonly TimeEntryHistoryItem[] | undefined;
  isLoading: boolean;
}) {
  if (isLoading) {
    return (
      <div className="mt-2 border-l-2 border-border pl-3 text-xs text-muted-foreground">
        {ui.common.loading}
      </div>
    );
  }
  if (!items || items.length === 0) {
    return (
      <div className="mt-2 border-l-2 border-border pl-3 text-xs text-muted-foreground">
        {ui.tasks.timeHistoryEmpty}
      </div>
    );
  }
  return (
    <div className="mt-2 space-y-1 border-l-2 border-border pl-3">
      {items.map((item) => (
        <div key={item.id} className="text-xs leading-snug">
          <span className="font-mono text-label-sm text-muted-foreground tabular-nums">
            {formatEventDateTime(item.createdAt)}
          </span>
          {item.actor ? (
            <span className="font-medium text-foreground"> · {item.actor.displayName}: </span>
          ) : (
            <span className="text-muted-foreground"> · </span>
          )}
          <span className={item.kind === 'deleted' ? 'text-danger' : 'text-muted-foreground'}>
            {describeTimeHistoryItem(item)}
          </span>
        </div>
      ))}
    </div>
  );
}

/** Полный экран журнала изменений времени по задаче (включая удалённые записи, #1374). */
export function TimeHistoryPanel({
  items,
  isLoading,
}: {
  items: readonly TimeEntryHistoryItem[] | undefined;
  isLoading: boolean;
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 space-y-2 overflow-y-auto px-3 py-3 @min-[480px]:px-5">
        {isLoading ? (
          <p className="py-4 text-sm text-muted-foreground">{ui.common.loading}</p>
        ) : !items || items.length === 0 ? (
          <p className="py-4 text-sm text-muted-foreground">{ui.tasks.timeHistoryEmpty}</p>
        ) : (
          items.map((item) => (
            <div
              key={item.id}
              className="flex flex-col gap-1 rounded-lg bg-muted/40 px-3 py-2.5 @min-[420px]:flex-row @min-[420px]:items-start @min-[420px]:justify-between @min-[420px]:gap-4 @min-[480px]:px-3.5"
            >
              <div className="min-w-0 space-y-0.5">
                {item.actor ? (
                  <div className="text-xs font-medium text-foreground">
                    {item.actor.displayName}
                  </div>
                ) : null}
                <div
                  className={cn(
                    'text-xs leading-snug break-words',
                    item.kind === 'deleted' ? 'text-danger' : 'text-muted-foreground',
                  )}
                >
                  {describeTimeHistoryItem(item)}
                </div>
              </div>
              <span className="shrink-0 font-mono text-label-sm whitespace-nowrap text-muted-foreground tabular-nums">
                {formatEventDateTime(item.createdAt)}
              </span>
            </div>
          ))
        )}
      </div>
      <div className="flex h-12 shrink-0 items-center justify-between gap-3 border-t border-border px-3 @min-[480px]:px-5">
        <span className="text-xs text-muted-foreground">{ui.tasks.timeHistoryFooterHint}</span>
        <span className="shrink-0 font-mono text-label-sm text-muted-foreground tabular-nums">
          {items?.length ?? 0}
        </span>
      </div>
    </div>
  );
}
