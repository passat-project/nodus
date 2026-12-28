import type { ExecuteTransitionBody, TaskDetail, WorkflowTransition } from '@nodus/contracts';

import { useTaskConversation } from '../../../shared/chat/chat-queries.js';
import { useCustomFieldDefinitions } from '../../../shared/custom-fields/queries.js';
import {
  TransitionWindow,
  type TransitionWindowError,
} from '../../../shared/workflow/transition-window/transition-window.js';
import { TransitionDialog, windowContextOf } from './task-transition-dialog.js';

/** Состояние модалки перехода в «В работе», вызванной при старте таймера (#1974). */
export interface ActiveTransitionModalState {
  task: TaskDetail;
  transition: WorkflowTransition;
}

/** Пропсы лениво подгружаемого набора модалок умного старта таймера (#1974). */
export interface TimerStartTransitionModalsProps {
  windowState: ActiveTransitionModalState | null;
  windowSubmitting: boolean;
  windowError: TransitionWindowError | null;
  blockedState: ActiveTransitionModalState | null;
  blockedSubmitting: boolean;
  onCancelWindow: () => void;
  onSubmitWindow: (body: ExecuteTransitionBody) => void;
  onCloseBlocked: () => void;
  onExecuteBlocked: (vars: { override?: boolean; reason?: string }) => void;
  onOpenTask: (taskId: string) => void;
}

/** Окно заполнения полей перехода: загружает `conversationId` только когда реально открыто. */
function TimerTransitionWindowModal({
  state,
  submitting,
  error,
  onCancel,
  onSubmit,
  onOpenTask,
}: {
  state: ActiveTransitionModalState;
  submitting: boolean;
  error: TransitionWindowError | null;
  onCancel: () => void;
  onSubmit: (body: ExecuteTransitionBody) => void;
  onOpenTask: (taskId: string) => void;
}) {
  const { data: conversation } = useTaskConversation(state.task.id);
  const { data: definitions } = useCustomFieldDefinitions('task');
  const taskDefinitions = definitions ?? [];
  const openCurrentTask = () => {
    onCancel();
    onOpenTask(state.task.id);
  };

  return (
    <TransitionWindow
      open
      mode="live"
      transition={state.transition}
      context={windowContextOf(
        state.task,
        conversation?.id ?? null,
        taskDefinitions,
        state.transition.toStageId,
      )}
      submitting={submitting}
      error={error}
      onCancel={onCancel}
      onSubmit={(body, override) => onSubmit({ ...body, ...(override ?? {}) })}
      onOpenChecklist={openCurrentTask}
      onOpenSubtasks={openCurrentTask}
      gate={{
        task: state.task,
        definitions: taskDefinitions,
        onOpenSubtask: (id) => {
          onCancel();
          onOpenTask(id);
        },
      }}
    />
  );
}

/** Диалог причин блокировки перехода и обхода с причиной (#1974). */
function TimerBlockedTransitionModal({
  state,
  submitting,
  onClose,
  onExecute,
  onOpenTask,
}: {
  state: ActiveTransitionModalState;
  submitting: boolean;
  onClose: () => void;
  onExecute: (vars: { override?: boolean; reason?: string }) => void;
  onOpenTask: (taskId: string) => void;
}) {
  const { data: definitions } = useCustomFieldDefinitions('task');
  return (
    <TransitionDialog
      transition={state.transition}
      onClose={onClose}
      onExecute={onExecute}
      executing={submitting}
      gate={{
        task: state.task,
        definitions: definitions ?? [],
        onOpenSubtask: (id) => {
          onClose();
          onOpenTask(id);
        },
      }}
    />
  );
}

/**
 * Лениво загружаемый контейнер модалок перехода в «В работе» (`TransitionWindow` и `TransitionDialog`).
 * Вынесен из `TimerStartTransitionHost`, чтобы не утяжелять основной бандл `AppShell`.
 */
export function TimerStartTransitionModals({
  windowState,
  windowSubmitting,
  windowError,
  blockedState,
  blockedSubmitting,
  onCancelWindow,
  onSubmitWindow,
  onCloseBlocked,
  onExecuteBlocked,
  onOpenTask,
}: TimerStartTransitionModalsProps) {
  return (
    <>
      {windowState ? (
        <TimerTransitionWindowModal
          state={windowState}
          submitting={windowSubmitting}
          error={windowError}
          onCancel={onCancelWindow}
          onSubmit={onSubmitWindow}
          onOpenTask={onOpenTask}
        />
      ) : null}
      {blockedState ? (
        <TimerBlockedTransitionModal
          state={blockedState}
          submitting={blockedSubmitting}
          onClose={onCloseBlocked}
          onExecute={onExecuteBlocked}
          onOpenTask={onOpenTask}
        />
      ) : null}
    </>
  );
}
