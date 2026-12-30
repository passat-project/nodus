/* eslint-disable nodus-internal/max-lines-warn -- вкладка структуры: единый экран
   (дерево + диалоги + панель свойств), логика вынесена в lib/ (модель, DnD, панели) */
import { useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { DndContext, DragOverlay } from '@dnd-kit/core';
import type { ProjectNode } from '@nodus/contracts';
import { isCustomFieldValueFilled, Permission, ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Skeleton } from '@nodus/ui/components/skeleton';

import { useOpenCard } from '../../../../app/shell/use-card-stack.js';
import { allowedNodeKinds } from '@nodus/contracts';
import { useAuthStore } from '../../../../shared/auth-store.js';
import { useIsMobile } from '../../../../shared/lib/use-mobile.js';
import { projectsKeys, useProjectTypes } from '../../../../shared/api/projects-list.js';
import { useCustomFieldDefinitions } from '../../../../shared/custom-fields/queries.js';
import { invalidateAllTasksNow } from '../../../../shared/api/task-invalidate.js';
import { FormulaMovePreviewDialog } from '../../../../shared/custom-fields/formula/formula-move-preview-dialog.js';
import {
  previewTaskMoveBatch,
  useFormulaMoveGate,
  useNodeMovePreview,
  useTaskMovePreview,
} from '../../../../shared/custom-fields/formula/formula-move-preview.js';
import { openTaskCreate } from '../../../../shared/tasks/task-create-store.js';
import { MobileFab } from '../../../../shared/ui/mobile-fab.js';
import { EdgeHints } from '../../../../shared/ui/board/board-scroller.js';
import { uiPx } from '../../../../shared/ui/ui-scale.js';
import { DataTableHeader } from '../../../../shared/views/data-table-header.js';
import {
  isActiveFilter,
  isFilterConditionValue,
  type FilterFieldDef,
  type FilterValue,
} from '../../../../shared/views/list-filters.js';
import { LEADING_COL_W } from '../../../../shared/views/row-menu.js';
import { useTableScrollAndSticky } from '../../../../shared/views/table-sticky.js';
import { useTableColumnLayout } from '../../../../shared/views/use-table-column-layout.js';
import { structureKeys, useMoveNode } from '../api/structure-api.js';
import { useMoveTaskNode, useSetTasksNode } from '../api/structure-task-mutations.js';
import { useProjectDetail } from '../../api/projects-api.js';
import { isProjectParticipant } from '../../components/project-chat.js';
import { useStructureModel } from '../lib/use-structure-model.js';
import { useStructurePanels } from '../lib/use-structure-panels.js';
import { useStructureDnd } from '../lib/use-structure-dnd.js';
import {
  useStructureFolderChat,
  useStructureFolderReveal,
} from '../lib/use-structure-folder-extras.js';
import { filterVisibleRows } from '../lib/structure-tree.js';
import { StructureBulkIsland } from './structure-bulk-island.js';
import { StructureDragPlate } from './structure-drag-plate.js';
import { StructureDialogHost, type StructureDialog } from './structure-dialog-host.js';
import { NodePropertiesPanel } from './node-properties-panel.js';
import { MobileStructureList } from './mobile-structure-list.js';
import { useFolderActionRunner } from './folder-action-runner.js';
import { StructureRowList } from './structure-row-list.js';
import type { StructureMenuActions } from './structure-menus.js';
import { StructureEmpty, StructureSearchEmpty, StructureToolbar } from './structure-toolbar.js';

/** Вкладка «Структура» карточки проекта (#467, ADR-0030): дерево папок и задач с виртуализацией (#2053), DnD и панелью свойств. */
/** Проверяет соответствие папки клиентскому условию фильтра (поддерживает и плоские значения, и `FilterConditionValue` #1319). */
function matchNodeFilter(
  def: FilterFieldDef<ProjectNode>,
  node: ProjectNode,
  value: FilterValue,
): boolean {
  if (!isFilterConditionValue(value)) return def.match(node, value);
  if (value.op === 'empty' || value.op === 'not_empty') {
    const fieldId = def.id.startsWith('cf.') ? def.id.slice(3) : def.id;
    const filled = isCustomFieldValueFilled(node.customFields?.[fieldId]);
    return value.op === 'not_empty' ? filled : !filled;
  }
  const inner = value.value;
  if (inner === undefined) return true;
  if (Array.isArray(inner)) {
    const ids = inner.filter((item): item is string => typeof item === 'string');
    if (ids.length === 0) return true;
    const hit = ids.some((id) => def.match(node, id));
    return value.op === 'not_in' ? !hit : hit;
  }
  if (typeof inner === 'string') {
    const hit = def.match(node, inner);
    return value.op === 'ne' || value.op === 'not_contains' ? !hit : hit;
  }
  if (typeof inner === 'object' && ('from' in inner || 'to' in inner)) {
    return def.match(node, inner);
  }
  return true;
}

export function StructureTab({
  projectId,
  canManage,
  readOnly,
}: {
  projectId: string;
  canManage: boolean;
  readOnly: boolean;
}) {
  const isMobile = useIsMobile();
  const queryClient = useQueryClient();
  const openCard = useOpenCard();
  const permissions = useAuthStore((s) => s.user?.permissions);
  const canSetup = (permissions ?? []).includes(Permission.PROJECT_SETUP_MANAGE);
  const canEdit = canManage && !readOnly;
  const model = useStructureModel(projectId);
  const project = useProjectDetail(projectId);
  const projectTypes = useProjectTypes(true);
  const definitions = useCustomFieldDefinitions('node');
  // Виды папок, допустимые типу проекта (#556): окно создания и смена вида
  // предлагают только их; сервер проверяет то же (422 KIND_NOT_ALLOWED).
  const allowedKinds = allowedNodeKinds(
    projectTypes.data?.find((type) => type.id === project.data?.type?.id)?.kindIds ?? null,
    model.kinds,
  );
  const [dialog, setDialog] = useState<StructureDialog | null>(null);
  const { propertiesId, setPropertiesId, activeNodeId, setActiveNodeId } = useStructurePanels();
  const isParticipant = project.data?.myMembership ? isProjectParticipant(project.data) : false;
  const folderChat = useStructureFolderChat(projectId, isParticipant, openCard);
  const [hovered, setHovered] = useState(false);
  const moveNode = useMoveNode(projectId);
  const moveTask = useMoveTaskNode(projectId);
  const setTasksNode = useSetTasksNode(projectId);
  // Превью формульного диффа перед переносом (#632): непустой дифф — окно
  // подтверждения, пустой — перенос сразу.
  const gate = useFormulaMoveGate();
  const nodePreview = useNodeMovePreview(projectId);
  const taskPreview = useTaskMovePreview();
  const containerRef = useRef<HTMLDivElement>(null);

  const dnd = useStructureDnd({
    nodes: model.nodes,
    expanded: (id) => !model.collapsed.has(id),
    expand: (id) =>
      model.setCollapsed((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      }),
    onDropNode: (nodeId, parentId, beforeId, afterId) => {
      if (!canEdit) return;
      void gate.offer(nodePreview.mutateAsync({ nodeId, parentId }), () =>
        moveNode.mutate({
          nodeId,
          parentId,
          ...(beforeId ? { beforeId } : {}),
          ...(afterId ? { afterId } : {}),
        }),
      );
    },
    onDropTasks: (taskIds, nodeId) => {
      if (!canEdit) return;
      moveTasks(taskIds, nodeId);
    },
    disabled: isMobile,
  });
  const hasContent = model.nodes.length > 0 || model.tasks.length > 0;

  const propertiesNode = propertiesId
    ? (model.nodes.find((node) => node.id === propertiesId) ?? null)
    : null;

  // Фильтры по атрибутам папок (#631, #1319): группа «Атрибуты» панели фильтра —
  // атрибуты, привязанные к видам папок. Применяются как поиск: папки-
  // совпадения с путём до корня; задачи и «Без папки» фильтром скрываются
  // (фильтр описывает папки, не их содержимое).
  const filterDefs = model.filterDefs;
  const attributeView = useMemo(() => {
    const active = filterDefs.filter((def) => isActiveFilter(model.toolbar.filters[def.id]));
    if (active.length === 0) return null;
    const matches = (node: ProjectNode) =>
      active.every((def) => matchNodeFilter(def, node, model.toolbar.filters[def.id]));
    const keep = new Set<number>();
    model.filtered.forEach((row, index) => {
      if (row.kind !== 'node' || !matches(row.node)) return;
      keep.add(index);
      let depth = row.depth;
      for (let j = index - 1; j >= 0 && depth > 0; j -= 1) {
        const prev = model.filtered[j];
        if (prev && prev.kind !== 'noNode' && prev.depth < depth) {
          keep.add(j);
          depth = prev.depth;
        }
      }
    });
    return filterVisibleRows(
      model.filtered.filter((_, index) => keep.has(index)),
      new Set(),
    );
  }, [filterDefs, model.filtered, model.toolbar.filters]);
  const treeRows = attributeView ?? model.treeRows;
  const noNodeRow = attributeView ? null : model.noNodeRow;
  const noNodeTasks = attributeView ? [] : model.noNodeTasks;

  useStructureFolderReveal({
    projectId,
    nodes: model.nodes,
    treeRows,
    setCollapsed: model.setCollapsed,
    setPropertiesId,
    setActiveNodeId,
    containerRef,
  });

  // Единая раскладка, ручной ресайз (в т.ч. Shift+drag) и Excel-автоподбор (#937, #1490, #1836).
  const { layoutFields, onResizeStart, onResize, onResizeEnd, onAutoFit } = useTableColumnLayout({
    containerRef,
    fields: model.visibleFields,
    widthSet: model.widthSet,
    setWidth: model.setWidth,
    setWidths: model.setWidths,
    fixedTracksPx: LEADING_COL_W,
    fixedTracksCount: 1,
    hasRows: !model.isLoading && !isMobile && (attributeView ?? model.filtered).length > 0,
    viewKey: model.viewKey,
  });
  const { edge, stickyLayout } = useTableScrollAndSticky({
    containerRef,
    fields: layoutFields,
    mounted: !model.isLoading && hasContent && !isMobile,
  });
  const gridTemplateColumns = useMemo(
    () => `${LEADING_COL_W}px ${layoutFields.map((f) => `${f.width ?? uiPx(120)}px`).join(' ')}`,
    [layoutFields],
  );

  /** Перенос задач в папку (DnD, меню, «Без папки»): одиночный — с диффом
   *  формул (превью → окно или сразу перенос), пачка — со СВОДНЫМ диффом по
   *  первым `BULK_PREVIEW_LIMIT` записям. Bulk больше не уходит в мутацию
   *  молча (A9-1): «что изменится» спрашивается у любого переноса, а окно
   *  честно говорит, по скольким записям собрана сводка. */
  function moveTasks(taskIds: string[], nodeId: string | null) {
    const apply = () => setTasksNode.mutate({ taskIds, nodeId });
    const [taskId] = taskIds;
    if (taskIds.length === 1 && taskId) {
      const run = taskPreview.mutateAsync({ taskId, nodeId });
      void gate.offer(run, () => moveTask.mutate({ taskId, nodeId }));
      return;
    }
    void gate.offer(previewTaskMoveBatch(taskIds, nodeId), apply);
  }

  /** Сбрасывает все активные фильтры и строку поиска по структуре. */
  function resetStructureSearch() {
    model.toolbar.resetAll();
    model.toolbar.setQuery('');
  }

  function toggleBranch(id: string) {
    model.setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function addTaskToNode(node: ProjectNode) {
    openTaskCreate({
      projectId,
      nodeId: node.id,
      contextLabel: ui.structure.nodeContext.replace('{name}', node.name),
      onCreated: () => {
        void queryClient.invalidateQueries({ queryKey: structureKeys.of(projectId) });
        void queryClient.invalidateQueries({ queryKey: projectsKeys.detail(projectId) });
        invalidateAllTasksNow(queryClient);
      },
    });
  }

  const folderActionRunner = useFolderActionRunner({
    projectId,
    definitions: definitions.data ?? [],
    refs: model.customFieldRefs,
    canEdit,
  });

  const actions: StructureMenuActions = {
    createInside: (node) => setDialog({ kind: 'create', parent: node }),
    addTask: addTaskToNode,
    properties: (node) => setPropertiesId(node.id),
    ...(folderChat.canOpenChat ? { openChat: folderChat.openFolderChat } : {}),
    moveNode: (node) => setDialog({ kind: 'moveNode', node }),
    deleteNode: (node) => setDialog({ kind: 'delete', node }),
  };

  if (model.isLoading) {
    return (
      <div className="flex flex-col gap-2 p-4">
        {[0, 1, 2, 3, 4].map((i) => (
          <Skeleton key={i} className="h-12 w-full" />
        ))}
      </div>
    );
  }
  if (model.isError && model.nodes.length === 0) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center text-sm text-muted-foreground">
        <span>{ui.projects.structureLoadError}</span>
        <Button type="button" variant="ghost" onClick={() => void model.refetchStructure()}>
          {ui.common.retry}
        </Button>
      </div>
    );
  }

  const target = dnd.dropTarget;

  return (
    <div className="relative flex h-full">
      <div className="flex min-w-0 flex-1 flex-col">
        {!isMobile || hasContent ? (
          <StructureToolbar
            projectId={projectId}
            toolbar={model.toolbar}
            defs={filterDefs}
            fields={model.fields}
            visibleFields={model.visibleFields}
            canEdit={canEdit}
            onCreateNode={() => setDialog({ kind: 'create', parent: null })}
            onExpandAll={() => model.setCollapsed(new Set())}
            onCollapseAll={() => model.setCollapsed(new Set(model.branchIds))}
          />
        ) : null}
        {isMobile ? (
          <div className="relative min-h-0 flex-1">
            {!hasContent ? (
              <StructureEmpty
                canEdit={canEdit}
                onCreateNode={() => setDialog({ kind: 'create', parent: null })}
              />
            ) : (attributeView ?? model.filtered).length === 0 ? (
              <StructureSearchEmpty onReset={resetStructureSearch} />
            ) : (
              <MobileStructureList
                projectId={projectId}
                treeRows={treeRows}
                noNodeRow={noNodeRow}
                noNodeTasks={noNodeTasks}
                kindById={model.kindById}
                collapsed={model.collapsed}
                noNodeCollapsed={model.noNodeCollapsed}
                canEdit={canEdit}
                actions={actions}
                loadingMoreTasks={model.isLoadingMoreTasks}
                onToggleBranch={toggleBranch}
                onToggleNoNode={() => model.setNoNodeCollapsed((prev) => !prev)}
                onSelectNode={(id) => {
                  setActiveNodeId(id);
                  setPropertiesId(id);
                }}
                onOpenTask={(id) => openCard({ kind: 'task', id })}
                onMoveTasks={(ids) => setDialog({ kind: 'moveTasks', taskIds: ids })}
                onRemoveFromStructure={(id) => moveTasks([id], null)}
                onRunFolderAction={folderActionRunner.run}
              />
            )}
          </div>
        ) : (
          <DndContext {...dnd.context}>
            <div
              className="relative min-h-0 flex-1"
              onPointerEnter={() => setHovered(true)}
              onPointerLeave={() => setHovered(false)}
            >
              <div
                ref={containerRef}
                role="table"
                aria-label={ui.projects.tabStructure}
                className="h-full overflow-auto"
                {...edge.handlers}
              >
                {!hasContent ? (
                  <StructureEmpty
                    canEdit={canEdit}
                    onCreateNode={() => setDialog({ kind: 'create', parent: null })}
                  />
                ) : (attributeView ?? model.filtered).length === 0 ? (
                  <StructureSearchEmpty onReset={resetStructureSearch} />
                ) : (
                  <div data-table-sheet="" role="presentation" className="w-max min-w-full">
                    <DataTableHeader
                      inSheet
                      fields={layoutFields}
                      sort={model.sort}
                      headerChecked={model.selection.headerChecked}
                      hasActions={false}
                      showSelection={canEdit}
                      stickyLayout={stickyLayout}
                      hasManualWidths={model.hasManualWidths}
                      onTogglePin={model.togglePin}
                      onResetWidths={model.resetWidths}
                      onHideColumn={(fieldId) => model.toggleField(fieldId, false)}
                      style={{ gridTemplateColumns }}
                      headerPaddingLeft={{ name: uiPx(28) }}
                      onToggleAll={model.selection.toggleAll}
                      onResizeStart={onResizeStart}
                      onResize={onResize}
                      onResizeEnd={onResizeEnd}
                      onAutoFit={onAutoFit}
                      onCycleSort={model.cycleSort}
                      onReorder={model.commitOrder}
                    />
                    <StructureRowList
                      treeRows={treeRows}
                      noNodeRow={noNodeRow}
                      noNodeTasks={noNodeTasks}
                      kindById={model.kindById}
                      collapsed={model.collapsed}
                      noNodeCollapsed={model.noNodeCollapsed}
                      fields={layoutFields}
                      attributes={model.attributeDefinitions}
                      refs={model.nodeRefs}
                      grid={{ templateColumns: gridTemplateColumns }}
                      selection={model.selection}
                      dnd={dnd}
                      target={target}
                      actions={actions}
                      canEdit={canEdit}
                      onToggleBranch={toggleBranch}
                      onSelectNode={(id) => setActiveNodeId(id)}
                      activeNodeId={activeNodeId}
                      onToggleNoNode={() => model.setNoNodeCollapsed((prev) => !prev)}
                      onOpenTask={(id, anchor) =>
                        openCard({ kind: 'task', id }, anchor?.getBoundingClientRect())
                      }
                      onMoveTasks={(ids) => setDialog({ kind: 'moveTasks', taskIds: ids })}
                      onRemoveFromStructure={(id) => moveTasks([id], null)}
                      wrapText={model.tablePrefs.wrapText}
                      stickyLayout={stickyLayout}
                      projectId={projectId}
                      scrollRef={containerRef}
                      loadingMoreTasks={model.isLoadingMoreTasks}
                      onRunFolderAction={folderActionRunner.run}
                      nodeChatSummaryById={folderChat.summaryByNodeId}
                      canOpenChat={folderChat.canOpenChat}
                      onOpenNodeChat={folderChat.openFolderChat}
                    />
                  </div>
                )}
              </div>
              <EdgeHints
                {...edge.hintProps}
                show={hovered}
                insetLeft={stickyLayout.pinnedWidthPx}
              />
              <StructureBulkIsland
                selectedNodeIds={model.selectedNodeIds}
                selectedTaskIds={model.selectedTaskIds}
                pending={moveNode.isPending || moveTask.isPending || setTasksNode.isPending}
                onClear={model.selection.clear}
                onMoveTasks={(ids) => setDialog({ kind: 'moveTasks', taskIds: ids })}
                onMoveNodes={(ids) => setDialog({ kind: 'moveNodes', nodeIds: ids })}
              />
            </div>
            <DragOverlay>
              {dnd.active ? (
                <StructureDragPlate
                  active={dnd.active}
                  nodes={model.nodes}
                  kinds={model.kinds}
                  tasks={model.tasks}
                />
              ) : null}
            </DragOverlay>
          </DndContext>
        )}
        {dialog ? (
          <StructureDialogHost
            projectId={projectId}
            dialog={dialog}
            kinds={allowedKinds}
            nodes={model.nodes}
            folderTree={model.folderTree}
            canSetup={canSetup}
            onClose={() => setDialog(null)}
            onMoveTasks={moveTasks}
          />
        ) : null}
        {/* Подтверждение переноса DnD: дифф формул — до мутации. */}
        <FormulaMovePreviewDialog {...gate.dialogProps} />
        {folderActionRunner.dialog}
      </div>
      {isMobile && canEdit && !propertiesNode ? (
        <MobileFab
          label={ui.structure.createNode}
          onClick={() => setDialog({ kind: 'create', parent: null })}
        />
      ) : null}
      <NodePropertiesPanel
        projectId={projectId}
        node={propertiesNode}
        kinds={model.kinds}
        allowedKinds={allowedKinds}
        definitions={definitions.data ?? []}
        refs={model.customFieldRefs}
        canEdit={canEdit}
        chatSummary={propertiesNode ? folderChat.summaryByNodeId.get(propertiesNode.id) : undefined}
        canOpenChat={folderChat.canOpenChat}
        onOpenChat={folderChat.openFolderChat}
        onClose={() => setPropertiesId(null)}
        onOpenTask={(id) => openCard({ kind: 'task', id })}
      />
    </div>
  );
}
