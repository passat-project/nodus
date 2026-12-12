import {
  ui,
  type CustomFieldDefinition,
  type ExecuteActionBody,
  type ExecuteTransitionBody,
  type TaskDetail,
  type TaskListItem,
  type TaskStageWithCount,
  type WorkflowAction,
  type WorkflowTransition,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@nodus/ui/components/dialog';

import { useTaskConversation } from '../../../shared/chat/chat-queries.js';
import {
  TransitionWindow,
  type TransitionWindowError,
  type WindowSource,
} from '../../../shared/workflow/transition-window/transition-window.js';
import { TransitionDialog, windowContextOf } from './task-transition-dialog.js';

/** Коллбэки отката/завершения оптимистичного перетаскивания карточки на канбане. */
export interface MoveCallbacks {
  onError: () => void;
  onSettled: () => void;
}

/** Состояние открытого окна перехода или действия на канбане. */
export type PendingWindowState =
  | {
      kind: 'transition';
      task: TaskDetail;
      transition: WorkflowTransition;
      dnd?: MoveCallbacks;
    }
  | {
      kind: 'action';
      task: TaskDetail;
      action: WorkflowAction;
    };

/** Состояние диалога блокировки перехода без формы (показывает причины и обход с причиной). */
export interface BlockedDialogState {
  task: TaskDetail;
  transition: WorkflowTransition;
  dnd?: MoveCallbacks;
}

/** Состояние диалога выбора целевой стадии при перетаскивании в объединённую колонку. */
export interface TargetPickerState {
  task: TaskListItem;
  stages: TaskStageWithCount[];
  index: number;
  fromStageId?: string;
  dnd: MoveCallbacks;
}

/** Приводит действие без смены статуса к контракту `WindowSource` для `TransitionWindow`. */
function actionWindowSource(action: WorkflowAction): WindowSource {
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

/** Пропсы компонента оверлеев быстрых действий канбана. */
interface KanbanActionOverlaysProps {
  windowState: PendingWindowState | null;
  windowSubmitting: boolean;
  windowError: TransitionWindowError | null;
  blockedDialog: BlockedDialogState | null;
  blockedSubmitting: boolean;
  targetPicker: TargetPickerState | null;
  definitions: readonly CustomFieldDefinition[];
  onCloseWindow: () => void;
  onSubmitWindow: (body: ExecuteTransitionBody | ExecuteActionBody) => void;
  onCloseBlockedDialog: () => void;
  onOverrideBlocked: (vars: { override?: boolean; reason?: string }) => void;
  onCancelTargetPicker: () => void;
  onPickTargetStage: (picked: TargetPickerState, stageId: string) => void;
  /** Открыть карточку задачи/подзадачи при клике на блокер в окне или диалоге (#1441). */
  onOpenTask?: (taskId: string) => void;
}

/** Внутренняя обёртка окна перехода канбана: подгружает реальный `conversationId` задачи
 *  для разделов «Файлы итога» и «Сообщения из чата» (#1441). */
function KanbanTransitionWindowOverlay({
  windowState,
  windowSubmitting,
  windowError,
  definitions,
  onCloseWindow,
  onSubmitWindow,
  onOpenTask,
}: {
  windowState: PendingWindowState;
  windowSubmitting: boolean;
  windowError: TransitionWindowError | null;
  definitions: readonly CustomFieldDefinition[];
  onCloseWindow: () => void;
  onSubmitWindow: (body: ExecuteTransitionBody | ExecuteActionBody) => void;
  onOpenTask?: (taskId: string) => void;
}) {
  const { data: conversation } = useTaskConversation(windowState.task.id);
  const openCurrentTask = onOpenTask
    ? () => {
        onCloseWindow();
        onOpenTask(windowState.task.id);
      }
    : undefined;

  return (
    <TransitionWindow
      open
      mode="live"
      transition={
        windowState.kind === 'transition'
          ? windowState.transition
          : actionWindowSource(windowState.action)
      }
      context={windowContextOf(
        windowState.task,
        conversation?.id ?? null,
        definitions,
        windowState.kind === 'transition' ? windowState.transition.toStageId : undefined,
      )}
      submitting={windowSubmitting}
      error={windowError}
      onCancel={onCloseWindow}
      onSubmit={(body, override) => onSubmitWindow({ ...body, ...(override ?? {}) })}
      onOpenChecklist={openCurrentTask}
      onOpenSubtasks={openCurrentTask}
      gate={{
        task: windowState.task,
        definitions,
        ...(onOpenTask
          ? {
              onOpenSubtask: (id: string) => {
                onCloseWindow();
                onOpenTask(id);
              },
            }
          : {}),
      }}
    />
  );
}

/**
 * Диалоги быстрых действий на канбане (#438):
 * окно перехода/действия (`TransitionWindow`), диалог блокировки и обхода
 * (`TransitionDialog` — тот же, что внутри карточки) и выбор целевой стадии
 * при DnD в объединённую колонку.
 */
export function KanbanActionOverlays({
  windowState,
  windowSubmitting,
  windowError,
  blockedDialog,
  blockedSubmitting,
  targetPicker,
  definitions,
  onCloseWindow,
  onSubmitWindow,
  onCloseBlockedDialog,
  onOverrideBlocked,
  onCancelTargetPicker,
  onPickTargetStage,
  onOpenTask,
}: KanbanActionOverlaysProps) {
  return (
    <>
      {windowState ? (
        <KanbanTransitionWindowOverlay
          windowState={windowState}
          windowSubmitting={windowSubmitting}
          windowError={windowError}
          definitions={definitions}
          onCloseWindow={onCloseWindow}
          onSubmitWindow={onSubmitWindow}
          onOpenTask={onOpenTask}
        />
      ) : null}

      {blockedDialog ? (
        <TransitionDialog
          transition={blockedDialog.transition}
          onClose={onCloseBlockedDialog}
          onExecute={(vars) => onOverrideBlocked(vars)}
          executing={blockedSubmitting}
          gate={{
            task: blockedDialog.task,
            definitions,
            ...(onOpenTask
              ? {
                  onOpenSubtask: (id: string) => {
                    onCloseBlockedDialog();
                    onOpenTask(id);
                  },
                }
              : {}),
          }}
        />
      ) : null}

      <Dialog
        open={targetPicker !== null}
        onOpenChange={(open) => {
          if (!open && targetPicker) onCancelTargetPicker();
        }}
      >
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>{ui.tasks.dropPickTargetTitle}</DialogTitle>
          </DialogHeader>
          <div className="flex flex-col gap-1.5">
            {targetPicker?.stages.map((stage) => (
              <Button
                key={stage.id}
                variant="outline"
                className="justify-start"
                onClick={() => {
                  if (targetPicker) onPickTargetStage(targetPicker, stage.id);
                }}
              >
                {stage.name}
              </Button>
            ))}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
