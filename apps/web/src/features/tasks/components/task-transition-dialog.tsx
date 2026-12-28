import { useEffect, useState } from 'react';
import type { TaskDetail, WorkflowTransition } from '@nodus/contracts';
import { effectiveWindowSections, isReviewState, ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@nodus/ui/components/dialog';

import { useTaskConversation } from '../../../shared/chat/chat-queries.js';
import { useCustomFieldDefinitions } from '../../../shared/custom-fields/queries.js';
import {
  TransitionGateDetails,
  type GateDetailsHost,
} from '../../../shared/workflow/transition-window/gate-details.js';
import {
  OverrideConfirmDialog,
  unmetReasonLabels,
} from '../../../shared/workflow/transition-window/override-confirm-dialog.js';
import { TransitionWindow } from '../../../shared/workflow/transition-window/transition-window.js';
import { routeTransition } from '../../../shared/workflow/transition-window/window-can-unblock.js';
import type { TransitionWindowContext } from '../../../shared/workflow/transition-window/window-context.js';
import {
  transitionWindowError,
  useExecuteTransition,
  useSubmitTransitionWindow,
} from '../api/transitions-api.js';

/** Контекст окна из карточки (#380): поля, итог, права, сдача утверждающему;
 *  определения полей области — из реестра (#431), ссылки — из детали. */
export function windowContextOf(
  task: TaskDetail,
  conversationId: string | null,
  customFieldDefinitions: TransitionWindowContext['customFieldDefinitions'],
  targetStageId?: string,
): TransitionWindowContext {
  return {
    entityId: task.id,
    conversationId,
    currentStageName: task.stage.name,
    fields: {
      description: task.description,
      deadline: task.deadline,
      assigneeId: task.assignee?.id ?? null,
      plannedMinutes: task.plannedMinutes,
      customFields: task.customFields ?? {},
    },
    spentMinutes: task.spentMinutes,
    lastResult: task.result
      ? {
          text: task.result.text,
          messageIds: task.result.messageIds,
          attachmentIds: task.result.attachmentIds,
          fileIds: task.result.fileIds,
          files: task.result.files,
        }
      : null,
    access: {
      canEdit: task.access.canEdit,
      canEditCustomFields: task.access.canEditCustomFields,
      canDelegate: task.access.canDelegate,
      canLogTime: task.access.canLogTime,
      canCheck: task.access.canCheck,
    },
    submission:
      isReviewState(task.stage.systemState) && task.result
        ? {
            author: task.result.author,
            result: {
              text: task.result.text,
              messageIds: task.result.messageIds,
              attachmentIds: task.result.attachmentIds,
              files: task.result.files,
            },
            createdAt: task.result.createdAt,
          }
        : null,
    scope: 'entity',
    customFieldDefinitions,
    customFieldRefs: task.customFieldRefs ?? [],
    ...(task.press?.completed &&
    task.press.entries.length > 0 &&
    targetStageId === task.press.stageId
      ? {
          pressReturn: {
            candidates: task.press.entries
              .filter((entry) => entry.state !== 'excluded')
              .map((entry) => ({
                userId: entry.userId,
                displayName: entry.displayName,
                state: entry.state,
              })),
            defaultUserIds: task.press.entries
              .filter((entry) => entry.state === 'pressed')
              .map((entry) => entry.userId),
          },
        }
      : {}),
  };
}

/** Запуск перехода маршрута (ADR-0020, #311, окно — #380):
 *  - кнопка с окном → окно перехода;
 *  - заблокированная кнопка, которую окно может разблокировать → окно;
 *  - иначе заблокированная → диалог причин с деталями (что именно мешает);
 *  - свободная → сразу, оптимистично. */
export function useTransitionRunner(task: TaskDetail, onOpenSubtask?: (id: string) => void) {
  const execute = useExecuteTransition(task.id);
  const submit = useSubmitTransitionWindow(task.id);
  const { data: conversation } = useTaskConversation(task.id);
  const { data: definitions } = useCustomFieldDefinitions('task');
  const taskDefinitions = definitions ?? [];
  const [pending, setPending] = useState<WorkflowTransition | null>(null);
  const [windowTransition, setWindowTransition] = useState<WorkflowTransition | null>(null);

  function run(t: WorkflowTransition) {
    if (execute.isPending || submit.isPending) return;
    const route = routeTransition(t, task.access);
    // Возврат в статус с коллективной кнопкой (#434, В2): даже кнопка без
    // окна спрашивает «кому вернуть» — выбор участников прошлого цикла.
    const pressReturn = Boolean(
      task.press?.completed && task.press.entries.length > 0 && t.toStageId === task.press.stageId,
    );
    if (route === 'window' || pressReturn) {
      submit.reset();
      setWindowTransition(t);
      return;
    }
    if (route === 'execute') execute.mutate({ transition: t });
    else setPending(t);
  }

  const closeWindow = () => {
    setWindowTransition(null);
    submit.reset();
  };

  const dialog = (
    <>
      <TransitionDialog
        transition={pending}
        onClose={() => setPending(null)}
        onExecute={(vars) => execute.mutate(vars, { onSuccess: () => setPending(null) })}
        executing={execute.isPending}
        gate={{
          task,
          definitions: taskDefinitions,
          onOpenSubtask: (id) => {
            setPending(null);
            onOpenSubtask?.(id);
          },
        }}
      />
      {windowTransition ? (
        <TransitionWindow
          open
          mode="live"
          transition={windowTransition}
          context={windowContextOf(
            task,
            conversation?.id ?? null,
            taskDefinitions,
            windowTransition.toStageId,
          )}
          submitting={submit.isPending}
          error={submit.error ? transitionWindowError(submit.error) : null}
          onCancel={closeWindow}
          onSubmit={(body, override) =>
            submit.mutate(
              {
                transition: windowTransition,
                body: { ...body, ...(override ?? {}) },
              },
              { onSuccess: closeWindow },
            )
          }
          onOpenChecklist={closeWindow}
          onOpenSubtasks={closeWindow}
          gate={{
            task,
            definitions: taskDefinitions,
            onOpenSubtask: (id) => {
              closeWindow();
              onOpenSubtask?.(id);
            },
          }}
        />
      ) : null}
    </>
  );
  /** Кнопка в ходе (спиннер на ней; панель не гаснет — чип уже сменился). */
  const running = windowTransition ?? execute.variables?.transition ?? null;
  return {
    run,
    dialog,
    isPending: execute.isPending || submit.isPending,
    runningId: execute.isPending || submit.isPending ? (running?.id ?? null) : null,
  };
}

/** Диалог отказа: что именно мешает и как обойти (право `override`).
 *  Автозакрытия подзадач нет — решение владельца 20.10.2026 (#391):
 *  подзадачи закрываются людьми своими маршрутами, окно объясняет. */
export function TransitionDialog({
  transition,
  onClose,
  onExecute,
  executing,
  gate,
}: {
  transition: WorkflowTransition | null;
  onClose: () => void;
  onExecute: (vars: {
    transition: WorkflowTransition;
    override?: boolean;
    reason?: string;
  }) => void;
  executing: boolean;
  gate: GateDetailsHost;
}) {
  const [overrideOpen, setOverrideOpen] = useState(false);
  const transitionId = transition?.id ?? null;
  // Сбрасываем вложенную модалку обхода при закрытии или смене перехода (#1449).
  useEffect(() => {
    setOverrideOpen(false);
  }, [transitionId]);
  const reasons = transition?.blockedBy ?? [];
  const unmetItems = unmetReasonLabels(reasons, gate.definitions);
  const allowReview =
    transition?.validators.find((validator) => validator.kind === 'no_open_subtasks')
      ?.allowReview ?? false;
  // Окно доступно, но не разблокирует (подзадачи/чек-лист) — показываем
  // подсказку: остальные условия можно дозаполнить в окне.
  const windowHelpful =
    transition !== null &&
    effectiveWindowSections(transition.form, { validators: transition.validators }).length > 0;

  return (
    <>
      <Dialog
        open={transition !== null}
        onOpenChange={(open) => {
          if (!open) {
            setOverrideOpen(false);
            onClose();
          }
        }}
      >
        {/* Окно блокировки не закрывается кликом мимо (канон 30.09.2026, #511):
            отмена — кнопка или Esc, углового крестика нет. */}
        <DialogContent
          className="sm:max-w-lg"
          showCloseButton={false}
          onInteractOutside={(event) => event.preventDefault()}
        >
          <DialogHeader>
            <DialogTitle>
              {transition?.name} — {ui.tasks.transitionBlocked.toLowerCase()}
            </DialogTitle>
            <DialogDescription>
              {windowHelpful
                ? ui.tasks.window.blockedWithWindowHint
                : ui.tasks.transitionBlockedHint}
            </DialogDescription>
          </DialogHeader>
          <TransitionGateDetails reasons={reasons} gate={gate} allowReview={allowReview} />
          <DialogFooter>
            <Button variant="ghost" onClick={onClose} disabled={executing}>
              {ui.common.close}
            </Button>
            {transition?.canOverride ? (
              <Button disabled={executing} onClick={() => setOverrideOpen(true)}>
                {transition.name}
              </Button>
            ) : null}
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <OverrideConfirmDialog
        open={overrideOpen && transition !== null}
        unmetItems={unmetItems}
        submitting={executing}
        backLabel={ui.tasks.overrideDialog.backToDetails}
        onBack={() => setOverrideOpen(false)}
        onConfirm={(reason) => {
          setOverrideOpen(false);
          if (transition) onExecute({ transition, override: true, reason });
        }}
      />
    </>
  );
}
