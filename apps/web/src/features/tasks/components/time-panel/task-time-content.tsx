import { Plus } from 'lucide-react';
import { useMemo, useState, type FormEvent } from 'react';
import { Permission, type TaskDetail, type TimeEntryUpdateBody } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { toast } from 'sonner';

import { useAuthStore } from '../../../../shared/auth-store.js';
import { formatDuration } from '../../../../shared/lib/minutes.js';
import { plural } from '../../../../shared/lib/format.js';
import {
  EMPTY_TIME_ENTRY,
  TimeEntryFields,
  timeEntryBody,
  timeEntryError,
  timeEntryErrorMessage,
  timeEntryHasInput,
  type TimeEntryDraft,
} from '../../../../shared/tasks/time-entry-fields.js';
import {
  formatClockHms,
  openEntryElapsedSeconds,
  useLiveElapsedSeconds,
} from '../../../../shared/tasks/task-timer-live.js';
import { PersonAvatar } from '../../../../shared/ui/person-avatar.js';
import {
  useAddTimeEntry,
  useDeleteTimeEntry,
  useRunningTimer,
  useTimeEntries,
  useUpdateTimeEntry,
} from '../../api/time-api.js';
import { TimeEntryRow } from './time-entry-row.js';

/**
 * Основное содержимое карточки «Учёт времени» (#1374):
 * - Форма добавления записи на едином чистом фоне `bg-card` (Дата + Часы + Минуты + Комментарий + «Добавить запись»).
 * - Таблица записей в порядке: Дата (`ДД.ММ.ГГГГ`) → Время (в 1 строку) → Сотрудник (+ комментарий на всю ширину).
 * - Подвал: Итого (+ плановое время, если задано), стек аватаров участников с их часами, счётчик записей.
 */
export function TaskTimeContent({
  task,
  autoFocus = true,
  onOpenEntryHistory,
}: {
  task: TaskDetail;
  autoFocus?: boolean;
  /** Переключает карточку во вкладку «История изменений» с фильтром по конкретной записи. */
  onOpenEntryHistory?: (entryId: string) => void;
}) {
  const user = useAuthStore((s) => s.user);
  const meId = user?.id;
  const canManageAny = Boolean(user?.permissions?.includes(Permission.TASK_MANAGE_ANY));
  const query = useTimeEntries(task.id);
  const add = useAddTimeEntry(task.id);
  const update = useUpdateTimeEntry(task.id);
  const remove = useDeleteTimeEntry(task.id);
  const { data: timer, dataUpdatedAt } = useRunningTimer();
  const activeHere = timer?.task.id === task.id;
  const liveElapsedSec = useLiveElapsedSeconds(activeHere ? timer : null, dataUpdatedAt);
  const liveAddedMinutes = activeHere ? Math.round(liveElapsedSec / 60) : 0;

  const [draft, setDraft] = useState<TimeEntryDraft>(EMPTY_TIME_ENTRY);
  const [submitAttempted, setSubmitAttempted] = useState(false);

  const entries = useMemo(
    () => query.data?.pages.flatMap((page) => page.items) ?? [],
    [query.data],
  );

  // Сводка по авторам загруженных записей для стека аватаров в подвале (с учётом живого таймера, #1974).
  const contributors = useMemo(() => {
    const map = new Map<
      string,
      { id: string; displayName: string; avatarUrl: string | null; minutes: number }
    >();
    const now = Date.now();
    for (const e of entries) {
      const entryMinutes =
        e.method === 'timer' && e.endedAt === null
          ? timer?.entryId === e.id
            ? liveAddedMinutes
            : Math.round(openEntryElapsedSeconds(e, now) / 60)
          : e.minutes;
      const prev = map.get(e.user.id);
      if (prev) {
        prev.minutes += entryMinutes;
      } else {
        map.set(e.user.id, {
          id: e.user.id,
          displayName: e.user.displayName,
          avatarUrl: e.user.avatarUrl,
          minutes: entryMinutes,
        });
      }
    }
    return [...map.values()];
  }, [entries, timer?.entryId, liveAddedMinutes]);

  const errKind = timeEntryError(draft);
  const fieldError =
    submitAttempted || errKind === 'limit' || errKind === 'future' || errKind === 'comment'
      ? timeEntryErrorMessage(draft)
      : null;

  function submit(event: FormEvent) {
    event.preventDefault();
    const body = timeEntryBody(draft);
    if (!body) {
      setSubmitAttempted(true);
      toast.error(timeEntryErrorMessage(draft) ?? ui.tasks.timeInvalidHoursMinutes);
      return;
    }
    setSubmitAttempted(false);
    add.mutate(body, { onSuccess: () => setDraft(EMPTY_TIME_ENTRY) });
  }

  function handleUpdate(entryId: string, body: TimeEntryUpdateBody, onSuccess: () => void) {
    update.mutate({ entryId, body }, { onSuccess });
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Форма добавления записи на чистом фоне `bg-card` без отдельной плашки. */}
      {task.access.canLogTime ? (
        <form onSubmit={submit} className="shrink-0 px-3 py-3 @min-[480px]:px-5">
          <TimeEntryFields
            value={draft}
            onChange={(next) => {
              setDraft(next);
              if (submitAttempted) setSubmitAttempted(false);
            }}
            disabled={add.isPending}
            autoFocus={autoFocus}
            error={fieldError}
            layout="inline"
            action={
              <Button
                type="submit"
                size="sm"
                className="shrink-0 whitespace-nowrap"
                disabled={!timeEntryHasInput(draft) || add.isPending}
              >
                <Plus className="size-4 shrink-0" strokeWidth={1.75} />
                {ui.tasks.timeAdd}
              </Button>
            }
          />
        </form>
      ) : null}

      {/* Шапка столбцов: единая сетка со строками `TimeEntryRow` (Δx = 0px). */}
      <div className="grid h-8 shrink-0 grid-cols-[5.25rem_minmax(0,1fr)_auto] items-center gap-x-2.5 border-y border-border px-3 text-label font-semibold tracking-wider text-muted-foreground uppercase @min-[500px]:grid-cols-[5.25rem_4.75rem_minmax(0,1fr)_3.25rem] @min-[500px]:gap-x-4 @min-[480px]:px-5">
        <span>{ui.tasks.timeColumnDate}</span>
        <span>{ui.tasks.timeColumnDuration}</span>
        <span className="hidden truncate @min-[500px]:block">{ui.tasks.timeColumnAuthor}</span>
        <span />
      </div>

      {/* Единый прокручиваемый список записей. */}
      <div className="min-h-0 flex-1 divide-y divide-border/60 overflow-x-hidden overflow-y-auto">
        {entries.length === 0 ? (
          <p className="px-3 py-6 text-sm text-muted-foreground @min-[480px]:px-5">
            {ui.tasks.timeEmpty}
          </p>
        ) : (
          entries.map((entry) => (
            <TimeEntryRow
              key={entry.id}
              entry={entry}
              timer={timer}
              timerUpdatedAt={dataUpdatedAt}
              canModify={canManageAny || entry.user.id === meId}
              isUpdating={update.isPending}
              isDeleting={remove.isPending}
              onUpdate={handleUpdate}
              onDelete={(entryId) => remove.mutate(entryId)}
              onOpenHistory={onOpenEntryHistory}
            />
          ))
        )}
        {query.hasNextPage ? (
          <div className="px-3 py-2 @min-[480px]:px-5">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="w-full text-muted-foreground"
              onClick={() => void query.fetchNextPage()}
              disabled={query.isFetchingNextPage}
            >
              {ui.tasks.timeShowMore}
            </Button>
          </div>
        ) : null}
      </div>

      {/* Подвал: итоговое время, плановое время (если задано), стек участников и счётчик. */}
      <div className="flex h-12 shrink-0 items-center justify-between gap-3 border-t border-border px-3 @min-[480px]:px-5">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="shrink-0 text-xs text-muted-foreground">{ui.tasks.timeTotalLabel}:</span>
          <span className="font-mono text-label-sm font-semibold whitespace-nowrap tabular-nums">
            {formatDuration(
              task.spentMinutes + liveAddedMinutes,
              ui.tasks.hoursShort,
              ui.tasks.minutesShort,
            )}
            {activeHere && liveElapsedSec > 0 && liveAddedMinutes === 0 ? (
              <span className="ml-1 font-normal text-success">
                (+{formatClockHms(liveElapsedSec)})
              </span>
            ) : null}
            {task.plannedMinutes ? (
              <span className="font-normal text-muted-foreground">
                {' / '}
                {formatDuration(task.plannedMinutes, ui.tasks.hoursShort, ui.tasks.minutesShort)}
              </span>
            ) : null}
          </span>
          {contributors.length > 0 ? (
            <div className="hidden items-center -space-x-1.5 pl-1 @min-[440px]:flex">
              {contributors.slice(0, 6).map((person) => (
                <span
                  key={person.id}
                  title={`${person.displayName}: ${formatDuration(person.minutes, ui.tasks.hoursShort, ui.tasks.minutesShort)}`}
                  className="inline-flex rounded-full ring-2 ring-card"
                >
                  <PersonAvatar
                    name={person.displayName}
                    avatarUrl={person.avatarUrl}
                    className="size-5"
                  />
                </span>
              ))}
              {contributors.length > 6 ? (
                <span className="pl-2.5 font-mono text-label-sm text-muted-foreground tabular-nums">
                  +{contributors.length - 6}
                </span>
              ) : null}
            </div>
          ) : null}
        </div>
        <span className="shrink-0 font-mono text-label-sm whitespace-nowrap text-muted-foreground tabular-nums">
          {entries.length} {plural(entries.length, ui.tasks.timeEntriesCountForms)}
        </span>
      </div>
    </div>
  );
}
