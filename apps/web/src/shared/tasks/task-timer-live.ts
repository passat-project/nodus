import { useContext, useEffect, useState } from 'react';
import {
  QueryClient,
  QueryClientContext,
  useQuery,
  type useQueryClient,
} from '@tanstack/react-query';
import {
  errorMessages,
  Permission,
  ui,
  type ErrorCode,
  type RunningTimer,
  type TaskListItem,
} from '@nodus/contracts';

import { api, ApiError } from '../api-client.js';
import {
  invalidateAfterTaskMutation,
  invalidateNow,
  stampRecentInvalidation,
} from '../api/task-invalidate.js';
import { tasksKeys } from '../api/tasks-keys.js';

/** Общий scope сериализует параллельные мутации таймера из любых виджетов (I4). */
export const TIMER_MUTATION_SCOPE = { id: 'tasks-timer' } as const;

/** Снапшот кэша таймера для отката ошибки без потери клиентского дрейфа `dataUpdatedAt`. */
export interface TimerSnapshot {
  previous: RunningTimer | null;
  previousUpdatedAt: number | undefined;
}

/** Текст ошибки мутаций времени/таймера из общего словаря кодов. */
export function timeErrorText(error: unknown): string {
  if (error instanceof ApiError) {
    const known = errorMessages[error.code as ErrorCode];
    if (known) return known;
  }
  return ui.common.saveError;
}

/** Снимает текущее состояние и метку обновления кэша таймера перед оптимистичной правкой. */
export function captureTimerSnapshot(
  queryClient: ReturnType<typeof useQueryClient>,
): TimerSnapshot {
  return {
    previous: queryClient.getQueryData<RunningTimer | null>(tasksKeys.timer()) ?? null,
    previousUpdatedAt: queryClient.getQueryState(tasksKeys.timer())?.dataUpdatedAt,
  };
}

/** Восстанавливает прежнее состояние таймера с исходным `updatedAt`, чтобы табло не сбрасывалось в 00:00:00. */
export function restoreTimerSnapshot(
  queryClient: ReturnType<typeof useQueryClient>,
  context: TimerSnapshot | undefined,
): void {
  if (!context) return;
  queryClient.setQueryData(
    tasksKeys.timer(),
    context.previous,
    context.previousUpdatedAt ? { updatedAt: context.previousUpdatedAt } : undefined,
  );
}

/** Секунды на табло таймера в момент `now` (#1049): серверная база + дрейф (на паузе заморожено). */
export function timerElapsedSeconds(
  timer: RunningTimer,
  dataUpdatedAt: number,
  now: number,
): number {
  if (typeof timer.elapsedSeconds === 'number') {
    const drift =
      timer.state === 'paused' || dataUpdatedAt <= 0
        ? 0
        : Math.max(0, Math.floor((now - dataUpdatedAt) / 1000));
    return Math.max(0, timer.elapsedSeconds + drift);
  }
  return Math.max(0, Math.floor((now - Date.parse(timer.startedAt)) / 1000));
}

/** Секунды открытой записи `time_entries` (своей или коллеги): накопленное + текущий рабочий сегмент (#1974). */
export function openEntryElapsedSeconds(
  entry: { accumulatedSeconds: number; pausedAt: string | null; startedAt: string | null },
  now: number,
): number {
  const activeSeg =
    !entry.pausedAt && entry.startedAt
      ? Math.max(0, Math.floor((now - Date.parse(entry.startedAt)) / 1000))
      : 0;
  return Math.max(0, entry.accumulatedSeconds + activeSeg);
}

/** Суммарные секунды работы сотрудника за сегодня (#1974): закрытые записи дня + текущий таймер. */
export function timerTodayTotalSeconds(
  timer: RunningTimer,
  dataUpdatedAt: number,
  now: number,
): number {
  const closedSec = Math.max(0, timer.todayClosedMinutes ?? 0) * 60;
  const activeSec =
    timer.startedToday === false ? 0 : timerElapsedSeconds(timer, dataUpdatedAt, now);
  return closedSec + activeSec;
}

/** Форматирует секунды в «ЧЧ:ММ:СС» (`00:14:32`). */
export function formatClockHms(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(Math.floor(safe / 3600))}:${pad(Math.floor((safe % 3600) / 60))}:${pad(safe % 60)}`;
}

/** Форматирует минуты в «ЧЧ:ММ» с ведущим нулём у часов (`00:00`, `01:35`, `40:10`, #1974). */
export function formatClockHm(totalMinutes: number): string {
  const safe = Math.max(0, Math.floor(totalMinutes));
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(Math.floor(safe / 60))}:${pad(safe % 60)}`;
}

/** Клиентская проверка права вести учёт времени (зеркалит `taskAccess.canLogTime`; сервер перепроверяет в tx, I8). */
export function canUserLogTime(
  task: Pick<TaskListItem, 'assignee'> & { participants?: TaskListItem['participants'] },
  user: { id: string; permissions?: readonly string[] } | null | undefined,
): boolean {
  if (!user) return false;
  if (user.permissions?.includes(Permission.TASK_MANAGE_ANY)) return true;
  if (task.assignee?.id === user.id) return true;
  return (task.participants ?? []).some((p) => p.id === user.id);
}

/** Единая инвалидация после мутаций времени/таймера через `invalidateNow` (гасит повторное WS-эхо, #1974). */
export function settleTaskTimeQueries(
  queryClient: ReturnType<typeof useQueryClient>,
  taskId: string | undefined,
  opts?: { full?: boolean; previousTaskId?: string | null; skipTimerRefetch?: boolean },
): void {
  if (opts?.skipTimerRefetch) {
    stampRecentInvalidation(tasksKeys.timer());
  } else {
    void invalidateNow(queryClient, tasksKeys.timer());
  }
  void invalidateNow(queryClient, ['dashboard-widget']);
  if (opts?.previousTaskId && opts.previousTaskId !== taskId) {
    void invalidateNow(queryClient, tasksKeys.timeEntries(opts.previousTaskId));
    void invalidateNow(queryClient, tasksKeys.timeHistory(opts.previousTaskId));
    invalidateAfterTaskMutation(queryClient, opts.previousTaskId, { structure: true });
  }
  if (!taskId) return;
  void invalidateNow(queryClient, tasksKeys.timeEntries(taskId));
  if (opts?.full === false) return;
  void invalidateNow(queryClient, tasksKeys.timeHistory(taskId));
  invalidateAfterTaskMutation(queryClient, taskId, { structure: true });
}

/** Синхронно гасит кэш таймера, если задача покинула «В работе» (сервер остановил её в StageMover, #1974). */
export function clearStoppedTimerOnLeaveActive(
  queryClient: ReturnType<typeof useQueryClient>,
  taskId: string,
  nextSystemState: string | undefined,
): void {
  if (!nextSystemState || nextSystemState === 'active') return;
  const active = queryClient.getQueryData<RunningTimer | null>(tasksKeys.timer());
  if (active?.task.id !== taskId) return;
  stampRecentInvalidation(tasksKeys.timer());
  queryClient.setQueryData(tasksKeys.timer(), null);
  void invalidateNow(queryClient, ['dashboard-widget']);
  void invalidateNow(queryClient, tasksKeys.timeEntries(taskId));
}

/** Статический заглушечный клиент для изолированных рендеров без `QueryClientProvider`. */
export const FALLBACK_QUERY_CLIENT = new QueryClient({
  defaultOptions: { queries: { enabled: false, retry: false } },
});

/** Идущий таймер текущего пользователя (null — не идёт). Безопасно деградирует вне `QueryClientProvider`. */
export function useRunningTimerQuery() {
  const client = useContext(QueryClientContext);
  return useQuery(
    {
      queryKey: tasksKeys.timer(),
      queryFn: () => api<RunningTimer | null>('/tasks/timer'),
      staleTime: 30_000,
      retry: false,
      enabled: Boolean(client),
    },
    client ?? FALLBACK_QUERY_CLIENT,
  );
}

/** Точечная подписка на активный таймер задачи через `select` (неактивные строки не ре-рендерятся). */
export function useTaskActiveTimer(taskId: string) {
  const client = useContext(QueryClientContext);
  return useQuery(
    {
      queryKey: tasksKeys.timer(),
      queryFn: () => api<RunningTimer | null>('/tasks/timer'),
      staleTime: 30_000,
      retry: false,
      enabled: Boolean(client && taskId),
      select: (timer) => (timer?.task.id === taskId ? timer : null),
    },
    client ?? FALLBACK_QUERY_CLIENT,
  );
}

/** Живые секунды открытого таймера: интервал 1 с запускается ТОЛЬКО для тикающего таймера. */
export function useLiveElapsedSeconds(
  timer: RunningTimer | null | undefined,
  dataUpdatedAt = 0,
): number {
  const running = Boolean(timer && timer.state !== 'paused');
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [running, timer?.entryId, dataUpdatedAt]);
  if (!timer) return 0;
  return timerElapsedSeconds(timer, dataUpdatedAt, now);
}
