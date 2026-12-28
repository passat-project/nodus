import { memo, useCallback, useEffect, useMemo, useState } from 'react';
import { DndContext, DragOverlay } from '@dnd-kit/core';
import type { TaskBranchNode, TaskDetail } from '@nodus/contracts';
import { ErrorCode, errorMessages, ui } from '@nodus/contracts';
import { Skeleton } from '@nodus/ui/components/skeleton';
import { cn } from '@nodus/ui/lib/utils';

import { ApiError } from '../../../shared/api-client.js';
import { useQuickCreate } from '../../../shared/tasks/quick-create.js';
import {
  collectTaskTreeIds,
  useAttachSubtasks,
  useReparentTask,
} from '../api/task-hierarchy-api.js';
import { useTaskBranch } from '../api/tasks-api.js';
import { useBranchDnd } from '../lib/use-branch-dnd.js';
import type { TaskBranchTab } from '../lib/use-task-branch-nav.js';
import { isTempId } from '../lib/temp-records.js';
import {
  BranchStandaloneDropZone,
  TaskBranchNodeRow,
  type BranchNodeActions,
} from './task-branch-node.js';
import {
  TaskBranchHeader,
  TaskBranchInlineAdd,
  TaskBranchRelationsTab,
} from './task-branch-parts.js';
import { TaskPickerDialog } from './task-picker-dialog.js';

type ActivePickerState =
  | { kind: 'attach'; targetNode: TaskBranchNode }
  | { kind: 'reparent'; targetNode: TaskBranchNode; previousParentId: string | null };

/** Панель-навигатор — левый «центр навигации» карточки задачи (#365, #1879, #1965):
 *  вкладка «Подзадачи» (дерево с ПКМ-меню, кнопкой «⋯», быстрым «+» и drag-and-drop)
 *  и вкладка «Связи» (просмотр, добавление через `TaskPickerDialog`, удаление). */
export const TaskBranchDrawer = memo(function TaskBranchDrawer({
  rootId,
  currentId,
  currentTask,
  canBack,
  onBack,
  onNavigate,
  onResetRoot,
  onClose,
  fixedTab,
  activeTab,
  onTabChange,
}: {
  rootId: string;
  currentId: string;
  currentTask?: TaskDetail;
  canBack: boolean;
  onBack: () => void;
  onNavigate: (id: string) => void;
  onResetRoot?: (nextRootId: string) => void;
  onClose: () => void;
  fixedTab?: TaskBranchTab;
  activeTab?: TaskBranchTab;
  onTabChange?: (tab: TaskBranchTab) => void;
}) {
  const { data: branch, error: branchError } = useTaskBranch(rootId);
  const isBranchRevoked =
    branchError instanceof ApiError && (branchError.status === 404 || branchError.status === 403);
  // Если открытая задача оказалась за пределами загруженной ветки (например, после перехода
  // по связанной задаче или «← Назад» после открепления) — автоматически перестраиваем корень (#1965).
  useEffect(() => {
    if (!branch?.root || !onResetRoot || rootId === currentId) return;
    const containsCurrent = (node: TaskBranchNode): boolean =>
      node.id === currentId || node.children.some(containsCurrent);
    if (!containsCurrent(branch.root)) {
      onResetRoot(currentId);
    }
  }, [branch?.root, currentId, onResetRoot, rootId]);
  const quick = useQuickCreate();
  const [ownTab, setOwnTab] = useState<TaskBranchTab>('subtasks');
  const tab = fixedTab ?? activeTab ?? ownTab;
  const setTab = onTabChange ?? setOwnTab;

  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const [addingTo, setAddingTo] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [picker, setPicker] = useState<ActivePickerState | null>(null);

  const reparent = useReparentTask({
    onSuccess: ({ taskId }) => {
      setPicker(null);
      if (taskId === currentId) onResetRoot?.(currentId);
    },
  });
  const attachTargetId = picker?.kind === 'attach' ? picker.targetNode.id : currentId;
  const attachSubtasks = useAttachSubtasks(attachTargetId);

  const expandNode = useCallback((id: string) => {
    setCollapsed((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
  }, []);

  const dndEnabled = !fixedTab;
  const dnd = useBranchDnd({
    root: branch?.root,
    enabled: dndEnabled,
    collapsed,
    onExpand: expandNode,
    onReparent: (taskId, nextParentId, previousParentId) =>
      reparent.mutate({ taskId, parentId: nextParentId, previousParentId }),
  });

  function openTask(id: string) {
    if (id === currentId) {
      if (fixedTab) onClose();
      return;
    }
    onNavigate(id);
  }

  function toggle(id: string) {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function submitSubtask(parentId: string) {
    const title = draft.trim();
    if (!title) return;
    setDraft('');
    setAddingTo(null);
    // Разворачиваем свёрнутого родителя, чтобы новая подзадача сразу была видна (#1892).
    expandNode(parentId);
    // #432 (Р10): строка подзадачи — быстрый вход единого окна создания.
    void quick.run({ title, parentId });
  }

  const nodeActions = useMemo<BranchNodeActions>(
    () => ({
      onAddSubtask: (node) => {
        setAddingTo(node.id);
        setDraft('');
      },
      onAttachSubtask: (node) => setPicker({ kind: 'attach', targetNode: node }),
      onChangeParent: (node, parentId) =>
        setPicker({ kind: 'reparent', targetNode: node, previousParentId: parentId }),
      onMakeStandalone: (node, parentId) => {
        reparent.mutate({ taskId: node.id, parentId: null, previousParentId: parentId });
      },
    }),
    [reparent],
  );

  const pickerExcludeIds = useMemo(() => {
    const set = new Set<string>();
    if (!picker) return set;
    set.add(picker.targetNode.id);
    if (picker.kind === 'reparent') {
      if (picker.previousParentId) set.add(picker.previousParentId);
      const { descendants } = collectTaskTreeIds(branch?.root, picker.targetNode.id);
      for (const id of descendants) set.add(id);
    } else {
      for (const child of picker.targetNode.children) set.add(child.id);
      const { ancestors } = collectTaskTreeIds(branch?.root, picker.targetNode.id);
      for (const id of ancestors) set.add(id);
    }
    return set;
  }, [branch?.root, picker]);

  function renderNode(
    node: TaskBranchNode,
    depth: number,
    parentId: string | null,
    parentClosed: boolean,
  ): React.ReactNode {
    const hasChildren = node.children.length > 0;
    const isCollapsed = collapsed.has(node.id);
    return (
      <div key={node.id}>
        <TaskBranchNodeRow
          node={node}
          parentId={parentId}
          parentClosed={parentClosed}
          depth={depth}
          isCurrent={node.id === currentId}
          pending={isTempId(node.id)}
          mobileRow={Boolean(fixedTab)}
          hasChildren={hasChildren}
          isCollapsed={isCollapsed}
          dndEnabled={dndEnabled}
          isDragOver={dnd.overId === node.id}
          isDropInvalid={dnd.overId === node.id && dnd.isInvalidDropTarget(node.id)}
          onToggle={() => toggle(node.id)}
          onOpen={() => openTask(node.id)}
          actions={nodeActions}
        />
        {addingTo === node.id ? (
          <TaskBranchInlineAdd
            depth={depth + 1}
            draft={draft}
            onDraft={setDraft}
            onSubmit={() => submitSubtask(node.id)}
            onCancel={() => setAddingTo(null)}
          />
        ) : null}
        {hasChildren && !isCollapsed
          ? node.children.map((child) =>
              renderNode(child, depth + 1, node.id, node.systemState === 'closed'),
            )
          : null}
      </div>
    );
  }

  const h = ui.tasks.hierarchy;

  return (
    <div
      className={cn(
        'flex h-full w-full flex-col bg-card',
        !fixedTab && 'min-w-[18.75rem] border-r border-border',
      )}
    >
      <TaskBranchHeader
        fixedTab={fixedTab}
        tab={tab}
        canBack={canBack}
        onBack={onBack}
        onTabChange={setTab}
        onClose={onClose}
      />

      {tab === 'subtasks' ? (
        <div className="relative flex min-h-0 flex-1 flex-col">
          {isBranchRevoked ? (
            <div className="flex h-full items-center justify-center p-4 text-center text-xs text-muted-foreground">
              {errorMessages[ErrorCode.NOT_FOUND]}
            </div>
          ) : branch ? (
            <DndContext
              sensors={dnd.sensors}
              onDragStart={dnd.onDragStart}
              onDragOver={dnd.onDragOver}
              onDragEnd={dnd.onDragEnd}
              onDragCancel={dnd.onDragCancel}
            >
              <div className="min-h-0 flex-1 overflow-y-auto p-2">
                {renderNode(branch.root, 0, null, false)}
              </div>
              <BranchStandaloneDropZone
                active={Boolean(dnd.dragging && dnd.dragging.parentId !== null)}
              />
              <DragOverlay dropAnimation={null}>
                {dnd.dragging ? (
                  <div className="flex max-w-60 items-center gap-2 rounded-md border border-border bg-card px-2.5 py-1.5 text-sm shadow-sm">
                    <span className="truncate font-medium text-foreground">
                      {dnd.dragging.node.title}
                    </span>
                    <span className="shrink-0 font-mono text-label-sm text-muted-foreground tabular-nums">
                      {dnd.dragging.node.number}
                    </span>
                  </div>
                ) : null}
              </DragOverlay>
            </DndContext>
          ) : (
            <div className="flex flex-col gap-2 p-3">
              <Skeleton className="h-6 w-full" />
              <Skeleton className="h-6 w-4/5" />
              <Skeleton className="h-6 w-3/5" />
            </div>
          )}
        </div>
      ) : (
        <TaskBranchRelationsTab
          currentId={currentId}
          currentTask={currentTask}
          onNavigate={onNavigate}
        />
      )}

      {picker ? (
        <TaskPickerDialog
          open
          onOpenChange={(open) => {
            if (!open) setPicker(null);
          }}
          title={picker.kind === 'attach' ? h.subtaskAttachExistingTitle : h.parentChange}
          mode={picker.kind === 'attach' ? 'multiple' : 'single'}
          projectId={currentTask?.project?.id ?? null}
          excludeIds={pickerExcludeIds}
          excludeClosed
          confirmLabel={h.pickerConfirmAttach}
          pending={picker.kind === 'attach' ? attachSubtasks.isPending : reparent.isPending}
          onPickSingle={(picked) => {
            if (picker.kind !== 'reparent') return;
            reparent.mutate({
              taskId: picker.targetNode.id,
              parentId: picked.id,
              previousParentId: picker.previousParentId,
            });
          }}
          onPickMultiple={(picked) => {
            if (picker.kind !== 'attach') return;
            attachSubtasks.mutate(
              picked.map((t) => t.id),
              { onSuccess: () => setPicker(null) },
            );
          }}
        />
      ) : null}
    </div>
  );
});
