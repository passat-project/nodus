import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ui, type TaskBranchNode, type TaskDetail, type TaskListItem } from '@nodus/contracts';

import { TaskPickerDialog } from './task-picker-dialog.js';
import {
  resolveReparentConfirmation,
  TaskReparentConfirmDialog,
  type PendingReparentMove,
} from './task-reparent-confirm-dialog.js';

/** Состояние активного окна выбора задачи из ПКМ-меню левой панели (#1965). */
export type ActiveBranchPicker =
  | { kind: 'attach'; targetNode: TaskBranchNode }
  | { kind: 'reparent'; targetNode: TaskBranchNode; previousParentId: string | null };

type PendingBranchConfirm =
  | { kind: 'reparent'; move: PendingReparentMove }
  | { kind: 'attach'; taskIds: string[]; move: PendingReparentMove };

/**
 * Диалоги выбора задач (`TaskPickerDialog`) и подтверждения переноса ветки
 * (`TaskReparentConfirmDialog`) для левой панели «Ветка задачи» (#1965).
 */
export function TaskBranchOverlays({
  picker,
  currentTask,
  excludeIds,
  reparentPending,
  attachPending,
  onClosePicker,
  onReparent,
  onAttach,
}: {
  picker: ActiveBranchPicker | null;
  currentTask?: TaskDetail;
  excludeIds: ReadonlySet<string>;
  reparentPending: boolean;
  attachPending: boolean;
  onClosePicker: () => void;
  onReparent: (
    vars: { taskId: string; parentId: string; previousParentId: string | null },
    onDone?: () => void,
  ) => void;
  onAttach: (taskIds: string[], onDone: () => void) => void;
}) {
  const queryClient = useQueryClient();
  const [confirming, setConfirming] = useState<PendingBranchConfirm | null>(null);
  const [resolvingMove, setResolvingMove] = useState(false);

  async function handlePickSingle(picked: TaskListItem) {
    if (!picker || picker.kind !== 'reparent' || reparentPending || resolvingMove) return;
    const { targetNode, previousParentId } = picker;
    const currentProjectId = currentTask?.project?.id ?? null;
    const pickedProjectId = picked.project?.id ?? null;
    if (currentTask && currentProjectId !== pickedProjectId) {
      setResolvingMove(true);
      try {
        const move = await resolveReparentConfirmation({
          queryClient,
          task:
            targetNode.id === currentTask.id
              ? currentTask
              : {
                  ...currentTask,
                  id: targetNode.id,
                  parentId: previousParentId,
                  subtasks: targetNode.children as unknown as TaskDetail['subtasks'],
                },
          targetParent: picked,
        });
        if (move) {
          onClosePicker();
          setConfirming({ kind: 'reparent', move });
          return;
        }
      } finally {
        setResolvingMove(false);
      }
    }
    onReparent({ taskId: targetNode.id, parentId: picked.id, previousParentId });
  }

  function handlePickMultiple(picked: TaskListItem[]) {
    if (!picker || picker.kind !== 'attach') return;
    const targetProject = currentTask?.project ?? null;
    const targetProjectId = targetProject?.id ?? null;
    const crossProject = picked.some((t) => (t.project?.id ?? null) !== targetProjectId);
    if (currentTask && crossProject) {
      onClosePicker();
      setConfirming({
        kind: 'attach',
        taskIds: picked.map((t) => t.id),
        move: {
          taskId: picker.targetNode.id,
          previousParentId: null,
          targetParent: { id: picker.targetNode.id, project: targetProject },
          hasSubtasks: true,
          externalNames: [],
        },
      });
      return;
    }
    onAttach(
      picked.map((t) => t.id),
      onClosePicker,
    );
  }

  const h = ui.tasks.hierarchy;

  return (
    <>
      {picker ? (
        <TaskPickerDialog
          open
          onOpenChange={(open) => {
            if (!open) onClosePicker();
          }}
          title={picker.kind === 'attach' ? h.subtaskAttachExistingTitle : h.parentChange}
          mode={picker.kind === 'attach' ? 'multiple' : 'single'}
          projectId={currentTask?.project?.id ?? null}
          excludeIds={excludeIds}
          excludeClosed
          confirmLabel={h.pickerConfirmAttach}
          pending={picker.kind === 'attach' ? attachPending : reparentPending || resolvingMove}
          onPickSingle={(picked) => void handlePickSingle(picked)}
          onPickMultiple={handlePickMultiple}
        />
      ) : null}

      <TaskReparentConfirmDialog
        pending={confirming?.move ?? null}
        submitting={reparentPending || attachPending}
        onCancel={() => setConfirming(null)}
        onConfirm={() => {
          if (!confirming) return;
          if (confirming.kind === 'reparent') {
            onReparent(
              {
                taskId: confirming.move.taskId,
                parentId: confirming.move.targetParent.id,
                previousParentId: confirming.move.previousParentId,
              },
              () => setConfirming(null),
            );
          } else {
            onAttach(confirming.taskIds, () => setConfirming(null));
          }
        }}
      />
    </>
  );
}
