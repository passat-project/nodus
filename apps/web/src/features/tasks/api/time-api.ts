import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  Paginated,
  RunningTimer,
  TaskDetail,
  TimeEntry,
  TimeEntryCreateBody,
  TimeEntryHistoryItem,
  TimeEntryUpdateBody,
} from '@nodus/contracts';
import { errorMessages, ui, type ErrorCode } from '@nodus/contracts';
import { toast } from 'sonner';

import { api, ApiError } from '../../../shared/api-client.js';
import { invalidateAfterTaskMutation } from '../../../shared/api/task-invalidate.js';
import { tasksKeys } from '../../../shared/api/tasks-keys.js';
import { isMobileViewport } from '../../../shared/lib/use-mobile.js';

/** Учёт времени (I14): записи задачи, ручной ввод и таймер. Таймер у
 *  сотрудника один — запуск на другой задаче останавливает прежний. */

function errorText(error: unknown): string {
  if (error instanceof ApiError) {
    const known = errorMessages[error.code as ErrorCode];
    if (known) return known;
  }
  return ui.common.saveError;
}

function useSettleTime() {
  const queryClient = useQueryClient();
  return (taskId: string | undefined) => {
    void queryClient.invalidateQueries({ queryKey: tasksKeys.timer() });
    // Списание/правка/удаление времени и стоп таймера сразу обновляют открытые виджеты трудозатрат (#1843).
    void queryClient.invalidateQueries({ queryKey: ['dashboard-widget'] });
    if (!taskId) return;
    void queryClient.invalidateQueries({ queryKey: tasksKeys.timeEntries(taskId) });
    void queryClient.invalidateQueries({ queryKey: tasksKeys.timeHistory(taskId) });
    // spentMinutes — в детали, гейт time_logged — в переходах, часы — в
    // агрегатах узлов; доски и журнал догоняет эхо task.time_* (#1051).
    invalidateAfterTaskMutation(queryClient, taskId, { structure: true });
  };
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
    onError: (error) => toast.error(errorText(error)),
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
    onError: (error) => toast.error(errorText(error)),
    onSettled: () => settle(taskId),
  });
}

export function useDeleteTimeEntry(taskId: string) {
  const settle = useSettleTime();
  return useMutation({
    mutationFn: (entryId: string) =>
      api<void>(`/tasks/time-entries/${entryId}`, { method: 'DELETE' }),
    onError: (error) => toast.error(errorText(error)),
    onSettled: () => settle(taskId),
  });
}

/** Идущий таймер текущего пользователя (null — не идёт). */
export function useRunningTimer() {
  return useQuery({
    queryKey: tasksKeys.timer(),
    queryFn: () => api<RunningTimer | null>('/tasks/timer'),
    staleTime: 30_000,
    // Модуль задач может быть выключен флагом (404) — без повторов в топбаре.
    retry: false,
  });
}

/**
 * Секунды на табло таймера в момент `now` (#1049): серверная база
 * `elapsedSeconds` (посчитана на момент ответа/записи в кэш) + дрейф с
 * момента записи кэша `dataUpdatedAt` — обе точки отсчёта на часах КЛИЕНТА,
 * поэтому расхождение часов клиента и сервера на табло не влияет. На паузе
 * база заморожена сервером — без дрейфа. Фолбэк для переходного бэкенда без
 * полей паузы — прежний расчёт от `startedAt`.
 */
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

/** Общий scope сериализует параллельные мутации таймера из разных виджетов. */
const TIMER_MUTATION_SCOPE = { id: 'tasks-timer' } as const;

/** Снапшот кэша таймера для отката ошибки без потери клиентского дрейфа `dataUpdatedAt`. */
interface TimerSnapshot {
  previous: RunningTimer | null;
  previousUpdatedAt: number | undefined;
}

/** Снимает текущее состояние и метку обновления кэша таймера перед оптимистичной правкой. */
function captureTimerSnapshot(queryClient: ReturnType<typeof useQueryClient>): TimerSnapshot {
  return {
    previous: queryClient.getQueryData<RunningTimer | null>(tasksKeys.timer()) ?? null,
    previousUpdatedAt: queryClient.getQueryState(tasksKeys.timer())?.dataUpdatedAt,
  };
}

/** Восстанавливает прежнее состояние таймера с исходным `updatedAt`, чтобы табло не сбрасывалось в 00:00:00. */
function restoreTimerSnapshot(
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

export function useStartTimer(taskId: string) {
  const queryClient = useQueryClient();
  const settle = useSettleTime();
  return useMutation({
    scope: TIMER_MUTATION_SCOPE,
    mutationFn: () => api<RunningTimer>(`/tasks/${taskId}/timer/start`, { method: 'POST' }),
    onMutate: async () => {
      await queryClient.cancelQueries({ queryKey: tasksKeys.timer() });
      const snapshot = captureTimerSnapshot(queryClient);
      // Оптимистичный старт: кнопка/чип раскрываются с клика, без ожидания
      // ответа; ошибка откатывает к previous с прежним dataUpdatedAt.
      const detail = queryClient.getQueryData<TaskDetail>(tasksKeys.detail(taskId));
      if (detail) {
        queryClient.setQueryData(tasksKeys.timer(), {
          // entryId синтетический до ответа сервера — сейчас его никто не читает.
          entryId: crypto.randomUUID(),
          task: { id: detail.id, number: detail.number, title: detail.title },
          startedAt: new Date().toISOString(),
          // Табло с нуля от момента клика: дрейф считается от dataUpdatedAt
          // этой записи, серверный ответ заменит базу точным значением (#1049).
          state: 'running',
          accumulatedSeconds: 0,
          pausedAt: null,
          elapsedSeconds: 0,
        });
      }
      return snapshot;
    },
    onSuccess: (timer, _vars, context) => {
      queryClient.setQueryData(tasksKeys.timer(), timer);
      // Таймер один на сотрудника: прежний остановлен — его минуты записаны.
      if (context?.previous && context.previous.task.id !== taskId) {
        if (!isMobileViewport())
          toast.info(`${ui.tasks.timerSwitched}${context.previous.task.number}`);
        settle(context.previous.task.id);
      }
    },
    onError: (error, _vars, context) => {
      restoreTimerSnapshot(queryClient, context);
      toast.error(errorText(error));
    },
    onSettled: () => settle(taskId),
  });
}

export function useStopTimer() {
  const queryClient = useQueryClient();
  const settle = useSettleTime();
  return useMutation({
    scope: TIMER_MUTATION_SCOPE,
    mutationFn: () => api<void>('/tasks/timer/stop', { method: 'POST' }),
    onMutate: async () => {
      await queryClient.cancelQueries({ queryKey: tasksKeys.timer() });
      const snapshot = captureTimerSnapshot(queryClient);
      queryClient.setQueryData(tasksKeys.timer(), null);
      return snapshot;
    },
    onError: (error, _vars, context) => {
      restoreTimerSnapshot(queryClient, context);
      toast.error(errorText(error));
    },
    onSettled: (_data, _error, _vars, context) => settle(context?.previous?.task.id),
  });
}

/** Пауза/продолжение минут не пишут — догоняем только табло и открытую
 *  запись (её pausedAt виден в поповере «Учёт времени»), не трогая витрины. */
function useSettleTimerToggle() {
  const queryClient = useQueryClient();
  return (taskId: string | undefined) => {
    void queryClient.invalidateQueries({ queryKey: tasksKeys.timer() });
    if (taskId) {
      void queryClient.invalidateQueries({ queryKey: tasksKeys.timeEntries(taskId) });
    }
  };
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
    onSuccess: (timer) => {
      queryClient.setQueryData(tasksKeys.timer(), timer);
      // На мобильном статус виден на самой капсуле/кнопке — лишние тосты снизу отключены (#1283).
      if (!isMobileViewport()) toast.success(ui.tasks.timerPaused);
    },
    onError: (error, _vars, context) => {
      restoreTimerSnapshot(queryClient, context);
      toast.error(errorText(error));
    },
    onSettled: (_data, _error, _vars, context) => settle(context?.previous?.task.id),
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
    onSuccess: (timer) => {
      queryClient.setQueryData(tasksKeys.timer(), timer);
      if (!isMobileViewport()) toast.success(ui.tasks.timerResumed);
    },
    onError: (error, _vars, context) => {
      restoreTimerSnapshot(queryClient, context);
      toast.error(errorText(error));
    },
    onSettled: (_data, _error, _vars, context) => settle(context?.previous?.task.id),
  });
}
