import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  Paginated,
  RunningTimer,
  TaskDetail,
  TaskRef,
  TimeEntry,
  TimeEntryCreateBody,
  TimeEntryHistoryItem,
  TimeEntryUpdateBody,
} from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { toast } from 'sonner';

import { api } from '../../../shared/api-client.js';
import { tasksKeys } from '../../../shared/api/tasks-keys.js';
import { isMobileViewport } from '../../../shared/lib/use-mobile.js';
import {
  captureTimerSnapshot,
  restoreTimerSnapshot,
  settleTaskTimeQueries,
  timeErrorText,
  timerElapsedSeconds,
  TIMER_MUTATION_SCOPE,
  useRunningTimerQuery,
} from '../../../shared/tasks/task-timer-live.js';

export { timerElapsedSeconds };

/** Учёт времени (I14): записи задачи, ручной ввод и таймер. Таймер у
 *  сотрудника один — запуск на другой задаче останавливает прежний. */

function useSettleTime() {
  const queryClient = useQueryClient();
  return (taskId: string | undefined) => settleTaskTimeQueries(queryClient, taskId);
}

export function useTimeEntries(taskId: string, enabled = true) {
  return useInfiniteQuery({
    queryKey: tasksKeys.timeEntries(taskId),
    queryFn: ({ pageParam }) =>
      api<Paginated<TimeEntry>>(
        // #1032: страницы по курсору — «Затрачено» не обрезается на 100 записях.
        `/tasks/${taskId}/time-entries?limit=100${
          pageParam === null ? '' : `&cursor=${encodeURIComponent(pageParam)}`
        }`,
      ),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
    enabled,
  });
}

export function useAddTimeEntry(taskId: string) {
  const settle = useSettleTime();
  return useMutation({
    mutationFn: (body: TimeEntryCreateBody) =>
      api<TimeEntry>(`/tasks/${taskId}/time-entries`, { method: 'POST', body }),
    onSuccess: () => {
      // На мобильном экране запись сразу видна в списке — всплывашка снизу перекрывает интерфейс (#1283).
      if (!isMobileViewport()) toast.success(ui.tasks.timeLogged);
    },
    onError: (error) => toast.error(timeErrorText(error)),
    onSettled: () => settle(taskId),
  });
}

/** Журнал изменений времени задачи (общий или по одной записи, #1374). */
export function useTimeEntryHistory(taskId: string, entryId?: string, enabled = true) {
  return useQuery({
    queryKey: tasksKeys.timeHistory(taskId, entryId),
    queryFn: () =>
      api<TimeEntryHistoryItem[]>(
        `/tasks/${taskId}/time-entries/history${entryId ? `?entryId=${encodeURIComponent(entryId)}` : ''}`,
      ),
    enabled,
  });
}

/** Редактирование существующей записи времени (автор или task.manage_any, #1374). */
export function useUpdateTimeEntry(taskId: string) {
  const settle = useSettleTime();
  return useMutation({
    mutationFn: ({ entryId, body }: { entryId: string; body: TimeEntryUpdateBody }) =>
      api<TimeEntry>(`/tasks/time-entries/${entryId}`, { method: 'PATCH', body }),
    onSuccess: () => {
      if (!isMobileViewport()) toast.success(ui.tasks.timeUpdated);
    },
    onError: (error) => toast.error(timeErrorText(error)),
    onSettled: () => settle(taskId),
  });
}

export function useDeleteTimeEntry(taskId: string) {
  const settle = useSettleTime();
  return useMutation({
    mutationFn: (entryId: string) =>
      api<void>(`/tasks/time-entries/${entryId}`, { method: 'DELETE' }),
    onError: (error) => toast.error(timeErrorText(error)),
    onSettled: () => settle(taskId),
  });
}

/** Идущий таймер текущего пользователя (null — не идёт). */
export function useRunningTimer() {
  return useRunningTimerQuery();
}

export function useStartTimer(taskId: string, fallbackTask?: TaskRef) {
  const queryClient = useQueryClient();
  return useMutation({
    scope: TIMER_MUTATION_SCOPE,
    mutationFn: () => api<RunningTimer>(`/tasks/${taskId}/timer/start`, { method: 'POST' }),
    onMutate: async () => {
      await queryClient.cancelQueries({ queryKey: tasksKeys.timer() });
      const snapshot = captureTimerSnapshot(queryClient);
      // Оптимистичный старт: кнопка/чип раскрываются с клика, без ожидания
      // ответа; ошибка откатывает к previous с прежним dataUpdatedAt.
      const detail = queryClient.getQueryData<TaskDetail>(tasksKeys.detail(taskId));
      const taskRef: TaskRef | undefined = detail
        ? { id: detail.id, number: detail.number, title: detail.title }
        : fallbackTask;
      if (taskRef) {
        const now = Date.now();
        const prev = snapshot.previous;
        const todayClosedMinutes =
          prev && typeof prev.todayClosedMinutes === 'number'
            ? prev.todayClosedMinutes +
              (prev.startedToday === false
                ? 0
                : Math.round(timerElapsedSeconds(prev, snapshot.previousUpdatedAt ?? 0, now) / 60))
            : undefined;
        queryClient.setQueryData<RunningTimer>(tasksKeys.timer(), {
          // entryId синтетический до ответа сервера — сейчас его никто не читает.
          entryId: crypto.randomUUID(),
          task: taskRef,
          startedAt: new Date(now).toISOString(),
          // Табло с нуля от момента клика: дрейф считается от dataUpdatedAt
          // этой записи, серверный ответ заменит базу точным значением (#1049).
          state: 'running',
          accumulatedSeconds: 0,
          pausedAt: null,
          elapsedSeconds: 0,
          ...(todayClosedMinutes !== undefined ? { todayClosedMinutes, startedToday: true } : {}),
        });
      }
      return snapshot;
    },
    onSuccess: (timer, _vars, context) => {
      queryClient.setQueryData(tasksKeys.timer(), timer);
      // Таймер один на сотрудника: прежний остановлен — его минуты записаны.
      const prevId =
        context?.previous && context.previous.task.id !== taskId ? context.previous.task.id : null;
      if (prevId && !isMobileViewport()) {
        toast.info(`${ui.tasks.timerSwitched}${context?.previous?.task.number}`);
      }
      settleTaskTimeQueries(queryClient, taskId, {
        full: false,
        previousTaskId: prevId,
        skipTimerRefetch: true,
      });
    },
    onError: (error, _vars, context) => {
      restoreTimerSnapshot(queryClient, context);
      toast.error(timeErrorText(error));
    },
  });
}

export function useStopTimer() {
  const queryClient = useQueryClient();
  return useMutation({
    scope: TIMER_MUTATION_SCOPE,
    mutationFn: () => api<void>('/tasks/timer/stop', { method: 'POST' }),
    onMutate: async () => {
      await queryClient.cancelQueries({ queryKey: tasksKeys.timer() });
      const snapshot = captureTimerSnapshot(queryClient);
      queryClient.setQueryData(tasksKeys.timer(), null);
      return snapshot;
    },
    onSuccess: (_data, _vars, context) =>
      settleTaskTimeQueries(queryClient, context?.previous?.task.id, { skipTimerRefetch: true }),
    onError: (error, _vars, context) => {
      restoreTimerSnapshot(queryClient, context);
      toast.error(timeErrorText(error));
    },
  });
}

/** Пауза/продолжение обновляют открытую запись и открытые BI-виджеты без лишнего GET /timer (#1974). */
function useSettleTimerToggle() {
  const queryClient = useQueryClient();
  return (taskId: string | undefined) =>
    settleTaskTimeQueries(queryClient, taskId, { full: false, skipTimerRefetch: true });
}

/** Пауза таймера (#1049): табло замирает на видимом числе с клика, плашка
 *  НЕ пропадает — из паузы выходят продолжением или остановкой. Ошибка
 *  откатывает к снапшоту с сохранением `dataUpdatedAt`. */
export function usePauseTimer() {
  const queryClient = useQueryClient();
  const settle = useSettleTimerToggle();
  return useMutation({
    scope: TIMER_MUTATION_SCOPE,
    mutationFn: () => api<RunningTimer>('/tasks/timer/pause', { method: 'POST' }),
    onMutate: async () => {
      await queryClient.cancelQueries({ queryKey: tasksKeys.timer() });
      const snapshot = captureTimerSnapshot(queryClient);
      if (snapshot.previous) {
        const now = Date.now();
        // Заморозка на том числе, что видит пользователь: без пересчёта
        // табло «прыгало» бы назад на серверную базу ответа (#1049).
        const frozen = timerElapsedSeconds(snapshot.previous, snapshot.previousUpdatedAt ?? 0, now);
        queryClient.setQueryData<RunningTimer>(tasksKeys.timer(), {
          ...snapshot.previous,
          state: 'paused',
          pausedAt: new Date(now).toISOString(),
          elapsedSeconds: frozen,
          // Сегмент закрыт — его секунды уходят в накопленное (серверный
          // ответ заменит точными значениями).
          accumulatedSeconds: frozen,
        });
      }
      return snapshot;
    },
    onSuccess: (timer, _vars, context) => {
      queryClient.setQueryData(tasksKeys.timer(), timer);
      // На мобильном статус виден на самой капсуле/кнопке — лишние тосты снизу отключены (#1283).
      if (!isMobileViewport()) toast.success(ui.tasks.timerPaused);
      settle(context?.previous?.task.id);
    },
    onError: (error, _vars, context) => {
      restoreTimerSnapshot(queryClient, context);
      toast.error(timeErrorText(error));
    },
  });
}

/** Продолжение таймера с паузы (#1049): тикание идёт от замороженной базы —
 *  дрейф считается от момента записи в кэш, а не от startedAt сегмента. */
export function useResumeTimer() {
  const queryClient = useQueryClient();
  const settle = useSettleTimerToggle();
  return useMutation({
    scope: TIMER_MUTATION_SCOPE,
    mutationFn: () => api<RunningTimer>('/tasks/timer/resume', { method: 'POST' }),
    onMutate: async () => {
      await queryClient.cancelQueries({ queryKey: tasksKeys.timer() });
      const snapshot = captureTimerSnapshot(queryClient);
      if (snapshot.previous) {
        const now = Date.now();
        queryClient.setQueryData<RunningTimer>(tasksKeys.timer(), {
          ...snapshot.previous,
          state: 'running',
          pausedAt: null,
          // Новый рабочий сегмент — с момента клика (как сделает сервер).
          startedAt: new Date(now).toISOString(),
        });
      }
      return snapshot;
    },
    onSuccess: (timer, _vars, context) => {
      queryClient.setQueryData(tasksKeys.timer(), timer);
      if (!isMobileViewport()) toast.success(ui.tasks.timerResumed);
      settle(context?.previous?.task.id);
    },
    onError: (error, _vars, context) => {
      restoreTimerSnapshot(queryClient, context);
      toast.error(timeErrorText(error));
    },
  });
}
