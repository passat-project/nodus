import { useContext } from 'react';
import { QueryClientContext, useMutation } from '@tanstack/react-query';
import { ErrorCode, ui, type RunningTimer, type TaskDetail, type TaskRef } from '@nodus/contracts';
import { toast } from 'sonner';

import { api, ApiError } from '../api-client.js';
import { tasksKeys } from '../api/tasks-keys.js';
import { isMobileViewport } from '../lib/use-mobile.js';
import {
  captureTimerSnapshot,
  FALLBACK_QUERY_CLIENT,
  restoreTimerSnapshot,
  settleTaskTimeQueries,
  timeErrorText,
  timerElapsedSeconds,
  TIMER_MUTATION_SCOPE,
} from './task-timer-live.js';

/** Вычисляет оптимистичную базу закрытых минут за сегодня при переключении таймера. */
function optimisticTodayClosedMinutes(
  previous: RunningTimer | null,
  previousUpdatedAt: number | undefined,
  now: number,
): number | undefined {
  if (!previous || typeof previous.todayClosedMinutes !== 'number') return undefined;
  const prevAddedMin =
    previous.startedToday === false
      ? 0
      : Math.round(timerElapsedSeconds(previous, previousUpdatedAt ?? 0, now) / 60);
  return previous.todayClosedMinutes + prevAddedMin;
}

/** Входные параметры мутации старта таймера с опциями тостов (#1974). */
export interface QuickStartTimerInput {
  task: TaskRef;
  transitioned?: boolean;
  quietNotActive?: boolean;
}

/** Единая сериализованная мутация старта таймера в `TIMER_MUTATION_SCOPE` (I4). */
export function useQuickStartTimer() {
  const queryClient = useContext(QueryClientContext) ?? FALLBACK_QUERY_CLIENT;
  return useMutation(
    {
      scope: TIMER_MUTATION_SCOPE,
      mutationFn: ({ task }: QuickStartTimerInput) =>
        api<RunningTimer>(`/tasks/${task.id}/timer/start`, { method: 'POST' }),
      onMutate: async ({ task }) => {
        await queryClient.cancelQueries({ queryKey: tasksKeys.timer() });
        const snapshot = captureTimerSnapshot(queryClient);
        const now = Date.now();
        const detail = queryClient.getQueryData<TaskDetail>(tasksKeys.detail(task.id));
        const resolvedTask: TaskRef = detail
          ? { id: detail.id, number: detail.number, title: detail.title }
          : task;
        const todayClosedMinutes = optimisticTodayClosedMinutes(
          snapshot.previous,
          snapshot.previousUpdatedAt,
          now,
        );
        queryClient.setQueryData<RunningTimer>(tasksKeys.timer(), {
          entryId: crypto.randomUUID(),
          task: resolvedTask,
          startedAt: new Date(now).toISOString(),
          state: 'running',
          accumulatedSeconds: 0,
          pausedAt: null,
          elapsedSeconds: 0,
          ...(todayClosedMinutes !== undefined ? { todayClosedMinutes, startedToday: true } : {}),
        });
        return snapshot;
      },
      onSuccess: (timer, vars, context) => {
        queryClient.setQueryData(tasksKeys.timer(), timer);
        const prev = context?.previous;
        const switchedFrom = prev && prev.task.id !== vars.task.id ? prev.task : null;
        if (vars.transitioned) {
          toast.success(ui.tasks.timer.takeToWorkAndStart);
        } else if (switchedFrom && !isMobileViewport()) {
          toast.info(`${ui.tasks.timerSwitched}${switchedFrom.number}`);
        }
        settleTaskTimeQueries(queryClient, vars.task.id, {
          full: false,
          previousTaskId: switchedFrom?.id,
          skipTimerRefetch: true,
        });
      },
      onError: (error, vars, context) => {
        restoreTimerSnapshot(queryClient, context);
        if (
          vars.quietNotActive &&
          error instanceof ApiError &&
          error.code === ErrorCode.TASK_TIMER_STAGE_NOT_ACTIVE
        ) {
          toast.info(ui.tasks.timer.startNeedsWork);
          return;
        }
        toast.error(timeErrorText(error));
      },
    },
    queryClient,
  );
}

/** Мутации управления уже активным таймером (пауза/продолжить/стоп) — монтируются только на 1 активной задаче. */
export function useActiveTimerControls() {
  const queryClient = useContext(QueryClientContext) ?? FALLBACK_QUERY_CLIENT;
  const pause = useMutation(
    {
      scope: TIMER_MUTATION_SCOPE,
      mutationFn: () => api<RunningTimer>('/tasks/timer/pause', { method: 'POST' }),
      onMutate: async () => {
        await queryClient.cancelQueries({ queryKey: tasksKeys.timer() });
        const snapshot = captureTimerSnapshot(queryClient);
        if (snapshot.previous) {
          const now = Date.now();
          const frozen = timerElapsedSeconds(
            snapshot.previous,
            snapshot.previousUpdatedAt ?? 0,
            now,
          );
          queryClient.setQueryData<RunningTimer>(tasksKeys.timer(), {
            ...snapshot.previous,
            state: 'paused',
            pausedAt: new Date(now).toISOString(),
            elapsedSeconds: frozen,
            accumulatedSeconds: frozen,
          });
        }
        return snapshot;
      },
      onSuccess: (timer, _vars, context) => {
        queryClient.setQueryData(tasksKeys.timer(), timer);
        if (!isMobileViewport()) toast.success(ui.tasks.timerPaused);
        settleTaskTimeQueries(queryClient, context?.previous?.task.id, {
          full: false,
          skipTimerRefetch: true,
        });
      },
      onError: (error, _vars, context) => {
        restoreTimerSnapshot(queryClient, context);
        toast.error(timeErrorText(error));
      },
    },
    queryClient,
  );
  const resume = useMutation(
    {
      scope: TIMER_MUTATION_SCOPE,
      mutationFn: () => api<RunningTimer>('/tasks/timer/resume', { method: 'POST' }),
      onMutate: async () => {
        await queryClient.cancelQueries({ queryKey: tasksKeys.timer() });
        const snapshot = captureTimerSnapshot(queryClient);
        if (snapshot.previous) {
          queryClient.setQueryData<RunningTimer>(tasksKeys.timer(), {
            ...snapshot.previous,
            state: 'running',
            pausedAt: null,
            startedAt: new Date().toISOString(),
          });
        }
        return snapshot;
      },
      onSuccess: (timer, _vars, context) => {
        queryClient.setQueryData(tasksKeys.timer(), timer);
        if (!isMobileViewport()) toast.success(ui.tasks.timerResumed);
        settleTaskTimeQueries(queryClient, context?.previous?.task.id, {
          full: false,
          skipTimerRefetch: true,
        });
      },
      onError: (error, _vars, context) => {
        restoreTimerSnapshot(queryClient, context);
        toast.error(timeErrorText(error));
      },
    },
    queryClient,
  );
  const stop = useMutation(
    {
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
    },
    queryClient,
  );
  return { pause, resume, stop };
}
