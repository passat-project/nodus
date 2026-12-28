import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  taskHierarchyStrings,
  type TaskBranchNode,
  type TaskDetail,
  type TaskListItem,
} from '@nodus/contracts';

import { tasksKeys } from '../../../shared/api/tasks-keys.js';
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
  | { kind: 'attach'; targetParentId: string; taskIds: string[]; move: PendingReparentMove };

/**
 * Диалоги выбора задач (`TaskPickerDialog`) и подтверждения переноса ветки
 * (`TaskReparentConfirmDialog`) для левой панели «Ветка задачи» (#1965):
 * отменяет летящий `resolveReparentConfirmation` при закрытии окна, смене задачи
 * или размонтировании и передаёт явный `targetParentId` при кросс-проектной привязке.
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
  onAttach: (targetParentId: string, taskIds: string[], onDone: () => void) => void;
}) {
  const queryClient = useQueryClient();
  const [confirming, setConfirming] = useState<PendingBranchConfirm | null>(null);
  const [resolvingMove, setResolvingMove] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const seqRef = useRef(0);

  const cancelResolve = () => {
    seqRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    setResolvingMove(false);
  };

  // Отменяем летящий запрос участников проекта при смене задачи, закрытии пикера или размонтировании.
  useEffect(() => {
    if (!picker) cancelResolve();
  }, [picker]);

  useEffect(() => {
    cancelResolve();
    setConfirming(null);
    return cancelResolve;
  }, [currentTask?.id]);

  async function handlePickSingle(picked: TaskListItem) {
    if (!picker || picker.kind !== 'reparent' || reparentPending || resolvingMove) return;
    const { targetNode, previousParentId } = picker;
    const cachedTarget =
      targetNode.id === currentTask?.id
        ? currentTask
        : queryClient.getQueryData<TaskDetail>(tasksKeys.detail(targetNode.id));
    const currentProjectId = cachedTarget?.project?.id ?? currentTask?.project?.id ?? null;
    const pickedProjectId = picked.project?.id ?? null;

    if (currentProjectId !== pickedProjectId) {
      // Если детали переносимого узла есть в кэше — проверяем его реальных участников в закрытом проекте;
      // для неизвестного узла ветки не подмешиваем чужой состав `currentTask` (показываем чистое подтверждение).
      if (cachedTarget) {
        const seq = ++seqRef.current;
        abortRef.current?.abort();
        const controller = new AbortController();
        abortRef.current = controller;
        setResolvingMove(true);
        try {
          const move = await resolveReparentConfirmation({
            queryClient,
            task: cachedTarget,
            targetParent: picked,
            signal: controller.signal,
          });
          if (controller.signal.aborted || seqRef.current !== seq) return;
          if (move) {
            onClosePicker();
            setConfirming({ kind: 'reparent', move });
            return;
          }
        } finally {
          if (seqRef.current === seq) setResolvingMove(false);
        }
      } else {
        onClosePicker();
        setConfirming({
          kind: 'reparent',
          move: {
            taskId: targetNode.id,
            previousParentId,
            targetParent: picked,
            hasSubtasks: targetNode.children.length > 0,
            externalNames: [],
          },
        });
        return;
      }
    }
    onReparent({ taskId: targetNode.id, parentId: picked.id, previousParentId });
  }

  function handlePickMultiple(picked: TaskListItem[]) {
    if (!picker || picker.kind !== 'attach') return;
    const targetParentId = picker.targetNode.id;
    const targetProject = currentTask?.project ?? null;
    const targetProjectId = targetProject?.id ?? null;
    const crossProject = picked.some((t) => (t.project?.id ?? null) !== targetProjectId);
    if (currentTask && crossProject) {
      onClosePicker();
      setConfirming({
        kind: 'attach',
        targetParentId,
        taskIds: picked.map((t) => t.id),
        move: {
          taskId: targetParentId,
          previousParentId: null,
          targetParent: { id: targetParentId, project: targetProject },
          hasSubtasks: true,
          externalNames: [],
        },
      });
      return;
    }
    onAttach(
      targetParentId,
      picked.map((t) => t.id),
      onClosePicker,
    );
  }

  const h = taskHierarchyStrings;

  return (
    <>
      {picker ? (
        <TaskPickerDialog
          open
          onOpenChange={(open) => {
            if (!open) {
              cancelResolve();
              onClosePicker();
            }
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
            onAttach(confirming.targetParentId, confirming.taskIds, () => setConfirming(null));
          }
        }}
      />
    </>
  );
}
