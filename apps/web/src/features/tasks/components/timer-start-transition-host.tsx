import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  ui,
  type ExecuteTransitionBody,
  type ExecuteTransitionResult,
  type TaskDetail,
  type WorkflowTransition,
} from '@nodus/contracts';
import { toast } from 'sonner';

import { useOpenCard } from '../../../app/shell/use-card-stack.js';
import { api } from '../../../shared/api-client.js';
import { toastApiError } from '../../../shared/api/error-toast.js';
import {
  invalidateAfterTaskMutation,
  invalidateKanbanColumnsHolding,
  invalidateParentTaskGates,
  stampRecentInvalidation,
} from '../../../shared/api/task-invalidate.js';
import { tasksKeys } from '../../../shared/api/tasks-keys.js';
import {
  isNumberConfirmCancelled,
  withEmptyNumberConfirm,
} from '../../../shared/custom-fields/number-confirm.js';
import { useQuickStartTimer } from '../../../shared/tasks/task-timer-mutations.js';
import {
  isTimerStartBlockedState,
  registerTimerStartHandler,
  type SmartTimerStartTask,
} from '../../../shared/tasks/timer-start-bridge.js';
import { transitionErrorText } from '../../../shared/tasks/transition-error.js';
import { toastStepFailure } from '../../../shared/workflow/step-failure.js';
import type { TransitionWindowError } from '../../../shared/workflow/transition-window/transition-window.js';
import { patchTask, transitionWindowError } from '../api/transitions-api.js';
import { needsActiveTransitionWindow, pickTransitionToActive } from '../lib/smart-timer-start.js';
import type { ActiveTransitionModalState } from './timer-start-transition-modals.js';

const LazyTimerStartTransitionModals = lazy(() =>
  import('./timer-start-transition-modals.js').then((mod) => ({
    default: mod.TimerStartTransitionModals,
  })),
);

/**
 * Глобальный хост умного запуска таймера (#1974): монтируется в `AppShell`
 * (единообразно на десктопе и мобильном экране; диалоги `TransitionWindow`/`TransitionDialog`
 * грузятся лениво при первом открытии).
 * Все запросы старта сериализуются через `useQuickStartTimer` (`TIMER_MUTATION_SCOPE`),
 * а монотонный счётчик `seqRef` отменяет устаревшие асинхронные намерения при быстром переключении.
 */
export function TimerStartTransitionHost() {
  const queryClient = useQueryClient();
  const openCard = useOpenCard();
  const startTimer = useQuickStartTimer();
  const startTimerRef = useRef(startTimer.mutateAsync);
  startTimerRef.current = startTimer.mutateAsync;
  const seqRef = useRef(0);
  const [windowState, setWindowState] = useState<ActiveTransitionModalState | null>(null);
  const [windowError, setWindowError] = useState<TransitionWindowError | null>(null);
  const [windowSubmitting, setWindowSubmitting] = useState(false);
  const [blockedState, setBlockedState] = useState<ActiveTransitionModalState | null>(null);
  const [blockedSubmitting, setBlockedSubmitting] = useState(false);

  const openTask = useCallback(
    (taskId: string) => {
      openCard({ kind: 'task', id: taskId });
    },
    [openCard],
  );

  /** Запускает таймер в общей очереди `TIMER_MUTATION_SCOPE` (ошибки обрабатывает `useQuickStartTimer`). */
  const runSerializedStart = useCallback(
    async (
      task: SmartTimerStartTask,
      opts?: { transitioned?: boolean; quietNotActive?: boolean },
    ) => {
      try {
        await startTimerRef.current({
          task: { id: task.id, number: task.number, title: task.title },
          transitioned: opts?.transitioned,
          quietNotActive: opts?.quietNotActive,
        });
      } catch {
        // Откат кэша и тост уже выполнены в `useQuickStartTimer.onError`.
      }
    },
    [],
  );

  /** Выполняет переход, патчит кэш списков/канбана и стартует таймер только при фактическом `active`. */
  const executeTransitionThenStart = useCallback(
    async (
      task: TaskDetail,
      transition: WorkflowTransition,
      body: ExecuteTransitionBody = {},
      reqId?: number,
    ) => {
      const result = await withEmptyNumberConfirm((confirmed) =>
        api<ExecuteTransitionResult>(`/tasks/${task.id}/transitions/${transition.id}`, {
          method: 'POST',
          body: confirmed ? { ...body, confirmEmptyNumberParts: true } : body,
        }),
      );
      stampRecentInvalidation(tasksKeys.transitions(task.id));
      patchTask(queryClient, task.id, result.task);
      queryClient.setQueryData(tasksKeys.transitions(task.id), result.transitions);
      invalidateAfterTaskMutation(queryClient, task.id, { structure: true });
      invalidateKanbanColumnsHolding(queryClient, [task.id], result.task.stage);
      invalidateParentTaskGates(queryClient, result.task.parentId ?? task.parentId);

      if (reqId !== undefined && seqRef.current !== reqId) return;
      if (result.task.stage.systemState !== 'active') {
        toast.info(ui.tasks.timer.startNeedsWork);
        return;
      }
      await runSerializedStart(
        { id: task.id, number: task.number, title: task.title, stageSystemState: 'active' },
        { transitioned: true },
      );
    },
    [queryClient, runSerializedStart],
  );

  const handleSmartStart = useCallback(
    async (task: SmartTimerStartTask) => {
      const reqId = ++seqRef.current;
      if (isTimerStartBlockedState(task.stageSystemState)) {
        toast.info(ui.tasks.timer.onlyInWorkHint);
        return;
      }
      if (task.stageSystemState === 'active') {
        await runSerializedStart(task);
        return;
      }

      try {
        const cached = queryClient.getQueryData<TaskDetail>(tasksKeys.detail(task.id));
        const detail =
          cached && (!task.stageSystemState || cached.stage.systemState === task.stageSystemState)
            ? cached
            : await api<TaskDetail>(`/tasks/${task.id}`);
        if (seqRef.current !== reqId) return;

        if (detail.stage.systemState === 'active') {
          await runSerializedStart({
            id: detail.id,
            number: detail.number,
            title: detail.title,
            stageSystemState: 'active',
          });
          return;
        }
        if (isTimerStartBlockedState(detail.stage.systemState)) {
          toast.info(ui.tasks.timer.onlyInWorkHint);
          return;
        }

        const transitions = await api<WorkflowTransition[]>(`/tasks/${task.id}/transitions`);
        if (seqRef.current !== reqId) return;

        const activePressId =
          detail.press && !detail.press.completed ? detail.press.transitionId : null;
        const match = pickTransitionToActive(transitions, detail.access, activePressId);
        if (!match) {
          // Либо нет прямого перехода в `active`, либо в маршруте вообще нет стадии `active`.
          await runSerializedStart(
            { id: detail.id, number: detail.number, title: detail.title },
            { quietNotActive: true },
          );
          return;
        }

        // Коллективный сбор отметок не выполняется прямым POST /transitions/:id (ADR-0025 п.5):
        // открываем карточку задачи, чтобы пользователь поучаствовал в сборе.
        if (activePressId && match.id === activePressId) {
          openTask(detail.id);
          return;
        }

        if (needsActiveTransitionWindow(match, detail)) {
          setWindowError(null);
          setWindowState({ task: detail, transition: match });
          return;
        }
        if (match.blockedBy.length > 0) {
          setBlockedState({ task: detail, transition: match });
          return;
        }
        await executeTransitionThenStart(detail, match, {}, reqId);
      } catch (error) {
        if (seqRef.current !== reqId || isNumberConfirmCancelled(error)) return;
        if (!toastStepFailure(error)) toastApiError(error);
      }
    },
    [executeTransitionThenStart, openTask, queryClient, runSerializedStart],
  );

  useEffect(() => registerTimerStartHandler(handleSmartStart), [handleSmartStart]);

  async function handleWindowSubmit(body: ExecuteTransitionBody) {
    if (!windowState || windowSubmitting) return;
    const reqId = ++seqRef.current;
    setWindowSubmitting(true);
    setWindowError(null);
    try {
      await executeTransitionThenStart(windowState.task, windowState.transition, body, reqId);
      if (seqRef.current === reqId) setWindowState(null);
    } catch (error) {
      if (seqRef.current !== reqId || isNumberConfirmCancelled(error)) return;
      const formErr = transitionWindowError(error);
      if (formErr) {
        setWindowError(formErr);
      } else if (!toastStepFailure(error)) {
        toast.error(transitionErrorText(error));
      }
    } finally {
      if (seqRef.current === reqId) setWindowSubmitting(false);
    }
  }

  async function handleBlockedExecute(vars: { override?: boolean; reason?: string }) {
    if (!blockedState || blockedSubmitting) return;
    const reqId = ++seqRef.current;
    setBlockedSubmitting(true);
    try {
      await executeTransitionThenStart(
        blockedState.task,
        blockedState.transition,
        {
          ...(vars.override ? { override: true } : {}),
          ...(vars.reason ? { reason: vars.reason } : {}),
        },
        reqId,
      );
      if (seqRef.current === reqId) setBlockedState(null);
    } catch (error) {
      if (seqRef.current !== reqId || isNumberConfirmCancelled(error)) return;
      if (!toastStepFailure(error)) toast.error(transitionErrorText(error));
    } finally {
      if (seqRef.current === reqId) setBlockedSubmitting(false);
    }
  }

  if (!windowState && !blockedState) return null;

  return (
    <Suspense fallback={null}>
      <LazyTimerStartTransitionModals
        windowState={windowState}
        windowSubmitting={windowSubmitting}
        windowError={windowError}
        blockedState={blockedState}
        blockedSubmitting={blockedSubmitting}
        onCancelWindow={() => {
          seqRef.current++;
          setWindowState(null);
          setWindowError(null);
        }}
        onSubmitWindow={(body) => void handleWindowSubmit(body)}
        onCloseBlocked={() => {
          seqRef.current++;
          setBlockedState(null);
        }}
        onExecuteBlocked={(vars) => void handleBlockedExecute(vars)}
        onOpenTask={openTask}
      />
    </Suspense>
  );
}
