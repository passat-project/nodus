import { FolderTree, Link2, SquarePlus } from 'lucide-react';
import {
  ui,
  type FolderTreeNode,
  type NodeKind,
  type ProcessType,
  type ProjectSchemeDocument,
  type ProjectTypeRole,
  type WorkflowDocument,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';

import { canToggleMilestoneAutoForTransition } from './scheme-connect-helpers.js';
import { SchemeContextMenuHost, type SchemeContextMenuState } from './scheme-context-menu.js';
import { SchemeInspectorHost, type SchemeSelection } from './scheme-inspector-area.js';
import { toggleSchemeMilestoneAuto } from './scheme-layer-helpers.js';
import { SchemeMilestoneSection } from './scheme-milestone-section.js';

/** Кнопки слоя схемы схлопываются в иконки до 1520px, чтобы 6 главных вкладок рамы не обрезались. */
const TOOL_CLASS = 'gap-1 px-2 @min-[1520px]:pr-2.5';
const FULL_LABEL = 'hidden @min-[1520px]:inline';
const TOOL_ICON = 'size-3.5 shrink-0';

/** Инструменты схемы проекта (`+ Карточка`, `+ Связь`, `Области`) в едином баре рамы (ADR-0065 п. 4). */
export function SchemeLayerBarTools({
  canAddCard,
  canAddEdge,
  canSyncAreas,
  hasExternalConflict = false,
  onAddCard,
  onAddEdge,
  onSyncAreas,
  onReloadServer,
  onDismissConflict,
}: {
  canAddCard: boolean;
  canAddEdge: boolean;
  canSyncAreas: boolean;
  hasExternalConflict?: boolean;
  onAddCard: () => void;
  onAddEdge: () => void;
  onSyncAreas: () => void;
  onReloadServer?: () => void;
  onDismissConflict?: () => void;
}) {
  const s = ui.projectScheme.scheme;
  return (
    <>
      {hasExternalConflict && onReloadServer ? (
        <span className="inline-flex items-center gap-1 rounded-md border border-warning/40 bg-warning/10 px-2 py-0.5 text-xs text-foreground">
          <span>{s.instanceEditor.conflictBanner}</span>
          <Button type="button" variant="ghost" onClick={onReloadServer}>
            {s.instanceEditor.conflictReload}
          </Button>
          {onDismissConflict ? (
            <Button type="button" variant="ghost" onClick={onDismissConflict}>
              {s.instanceEditor.conflictOverwrite}
            </Button>
          ) : null}
        </span>
      ) : null}
      <Button
        type="button"
        variant="ghost"
        aria-label={s.addCard}
        title={s.addCard}
        disabled={!canAddCard}
        className={TOOL_CLASS}
        onClick={onAddCard}
      >
        <SquarePlus className={TOOL_ICON} />
        <span className={FULL_LABEL}>{s.addCard}</span>
      </Button>
      <Button
        type="button"
        variant="ghost"
        aria-label={s.addEdge}
        title={s.addEdge}
        disabled={!canAddEdge}
        className={TOOL_CLASS}
        onClick={onAddEdge}
      >
        <Link2 className={TOOL_ICON} />
        <span className={FULL_LABEL}>{s.addEdge}</span>
      </Button>
      <Button
        type="button"
        variant="ghost"
        aria-label={s.syncAreas}
        title={s.syncAreas}
        disabled={!canSyncAreas}
        className={TOOL_CLASS}
        onClick={onSyncAreas}
      >
        <FolderTree className={TOOL_ICON} />
        <span className={FULL_LABEL}>{s.syncAreas}</span>
      </Button>
    </>
  );
}

/** Секция «Веха» для `TransitionPanel` выбранного перехода в едином редакторе схемы. */
export function renderSchemeTransitionMilestone(params: {
  transitionId: string;
  draft: ProjectSchemeDocument;
  workflow: WorkflowDocument | null;
  readOnly: boolean;
  canManageWorkflow: boolean;
  setDraft: (updater: (prev: ProjectSchemeDocument) => ProjectSchemeDocument) => void;
  clearRouteSelection: () => void;
  setSelected: (next: SchemeSelection) => void;
}) {
  const { transitionId, draft, workflow, readOnly, canManageWorkflow } = params;
  const canToggleAuto =
    !readOnly &&
    canToggleMilestoneAutoForTransition({
      transitionId,
      workflow,
      scheme: draft,
      canManageWorkflow,
    });
  return (
    <SchemeMilestoneSection
      transitionId={transitionId}
      scheme={draft}
      workflow={workflow}
      readOnly={readOnly}
      canToggleAuto={canToggleAuto}
      onToggleAuto={(autoApply) => {
        if (!readOnly && canToggleAuto) {
          params.setDraft((prev) => toggleSchemeMilestoneAuto(prev, transitionId, autoApply));
        }
      }}
      onSelectEdge={(edgeId) => {
        params.clearRouteSelection();
        params.setSelected({ kind: 'edge', id: edgeId });
      }}
    />
  );
}

/** Правый инспектор и контекстное меню ПКМ для слоя схемы проекта. */
export function SchemeLayerInspector({
  selected,
  contextMenu,
  editingAreaId,
  scheme,
  workflow,
  folderTree,
  nodeKinds,
  processTypes,
  roles,
  readOnly,
  canManageWorkflow,
  completedCardIds = [],
  firedCardIds = [],
  firedEdgeIds = [],
  protectedAreaIds,
  onChange,
  onToggleCollapseArea,
  onToggleEditArea,
  onOpenTaskType,
  onClose,
  onCloseMenu,
}: {
  selected: SchemeSelection;
  contextMenu?: SchemeContextMenuState | null;
  editingAreaId?: string | null;
  scheme: ProjectSchemeDocument;
  workflow: WorkflowDocument | null;
  folderTree?: readonly FolderTreeNode[] | null;
  nodeKinds: readonly NodeKind[];
  processTypes: readonly ProcessType[];
  roles: readonly ProjectTypeRole[];
  readOnly: boolean;
  canManageWorkflow: boolean;
  completedCardIds?: readonly string[];
  firedCardIds?: readonly string[];
  firedEdgeIds?: readonly string[];
  protectedAreaIds?: ReadonlySet<string>;
  onChange: (next: ProjectSchemeDocument) => void;
  onToggleCollapseArea: (areaId: string) => void;
  onToggleEditArea?: (areaId: string) => void;
  onOpenTaskType: (typeId: string) => void;
  onClose: () => void;
  onCloseMenu?: () => void;
}) {
  if (!selected && !contextMenu) return null;
  return (
    <>
      <SchemeInspectorHost
        selected={selected}
        scheme={scheme}
        workflow={workflow}
        folderTree={folderTree}
        nodeKinds={nodeKinds}
        processTypes={processTypes}
        roles={roles}
        readOnly={readOnly}
        canManageWorkflow={canManageWorkflow}
        completedCardIds={completedCardIds}
        firedCardIds={firedCardIds}
        firedEdgeIds={firedEdgeIds}
        onChange={onChange}
        onToggleCollapseArea={onToggleCollapseArea}
        onOpenTaskType={onOpenTaskType}
        onClose={onClose}
      />
      {contextMenu && onToggleEditArea && onCloseMenu ? (
        <SchemeContextMenuHost
          menu={contextMenu}
          scheme={scheme}
          folderTree={folderTree}
          editingAreaId={editingAreaId ?? null}
          protectedAreaIds={protectedAreaIds}
          firedCardIds={firedCardIds}
          firedEdgeIds={firedEdgeIds}
          readOnly={readOnly}
          canManageWorkflow={canManageWorkflow}
          onChange={onChange}
          onToggleCollapseArea={onToggleCollapseArea}
          onToggleEditArea={onToggleEditArea}
          onOpenTaskType={onOpenTaskType}
          onCloseSelection={onClose}
          onClose={onCloseMenu}
        />
      ) : null}
    </>
  );
}
