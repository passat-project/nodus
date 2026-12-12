import { useState } from 'react';
import type { TaskDetail, WorkflowAction } from '@nodus/contracts';
import { splitTransitionBlockers, ui } from '@nodus/contracts';
import { toast } from 'sonner';

import { useTaskConversation } from '../../../shared/chat/chat-queries.js';
import { useCustomFieldDefinitions } from '../../../shared/custom-fields/queries.js';
import { gateReasonsText } from '../../../shared/tasks/transition-error.js';
import {
  TransitionWindow,
  type WindowSource,
} from '../../../shared/workflow/transition-window/transition-window.js';
import {
  transitionWindowError,
  usePressAction,
  useWorkflowActions,
} from '../api/transitions-api.js';
import { windowContextOf } from './task-transition-dialog.js';

/** Окно действия для общего диалога: без целевой стадии, гейтов и обхода —
 *  действие ничего не меняет, только пишет данные окна в журнал. */
function windowSourceOf(action: WorkflowAction): WindowSource {
  return {
    id: action.id,
    name: action.name,
    form: action.form,
    ...(action.formPrefill ? { formPrefill: action.formPrefill } : {}),
    ...(action.stepInputs ? { stepInputs: action.stepInputs } : {}),
    validators: action.validators,
    blockedBy: action.blockedBy,
    canOverride: action.canOverride ?? false,
  };
}

/**
 * Запуск действий карточки (#633): кнопка без смены статуса. Окно включено —
 * диалог с полями, отправка пессимистичная; окно выключено — сразу нажатие.
 * Тост и журнал — в мутации (`usePressAction`).
 */
export function useActionRunner(task: TaskDetail) {
  const { data: actions } = useWorkflowActions(task.id);
  const press = usePressAction(task.id);
  const { data: conversation } = useTaskConversation(task.id);
  const { data: definitions } = useCustomFieldDefinitions('task');
  const taskDefinitions = definitions ?? [];
  const [windowAction, setWindowAction] = useState<WorkflowAction | null>(null);

  function run(action: WorkflowAction) {
    if (press.isPending) return;
    if (action.form || (action.stepInputs?.length ?? 0) > 0) {
      press.reset();
      setWindowAction(action);
      return;
    }
    // Действие без явной формы, но с вводными гейтами (поля/итог/время/файлы)
    // открывает окно ввода, если текущий актор вправе их заполнить (#1441),
    // а при праве обхода администратора — окно подтверждения с причиной (#1449).
    if (action.blockedBy.length > 0) {
      const { windowFixable, external } = splitTransitionBlockers(action.blockedBy, task.access);
      if ((windowFixable.length > 0 && external.length === 0) || action.canOverride) {
        press.reset();
        setWindowAction(action);
        return;
      }
      toast.error(
        `${ui.tasks.processBlockedMissing} ${gateReasonsText(external.length > 0 ? external : action.blockedBy)}`,
      );
      return;
    }
    press.mutate({ action, body: {} });
  }

  const closeWindow = () => {
    setWindowAction(null);
    press.reset();
  };

  const dialog = windowAction ? (
    <TransitionWindow
      open
      mode="live"
      transition={windowSourceOf(windowAction)}
      context={windowContextOf(task, conversation?.id ?? null, taskDefinitions)}
      submitting={press.isPending}
      error={press.error ? transitionWindowError(press.error) : null}
      onCancel={closeWindow}
      onSubmit={(body, override) =>
        press.mutate(
          { action: windowAction, body: { ...body, ...(override ?? {}) } },
          { onSuccess: closeWindow },
        )
      }
    />
  ) : null;

  const runningId = press.isPending ? (press.variables?.action.id ?? null) : null;
  return {
    actions: actions ?? [],
    run,
    dialog,
    isPending: press.isPending,
    runningId,
  };
}
