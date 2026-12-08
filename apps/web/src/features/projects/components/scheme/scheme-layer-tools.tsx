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
import { SchemeInspectorHost, type SchemeSelection } from './scheme-inspector-area.js';
import { toggleSchemeMilestoneAuto } from './scheme-layer-helpers.js';
import { SchemeMilestoneSection } from './scheme-milestone-section.js';

const TOOL_CLASS = 'gap-1 pr-1.5 @min-[1040px]:pr-2 @max-[1040px]:px-2';
const FULL_LABEL = 'hidden @min-[1040px]:inline';
const TOOL_ICON = 'size-3.5 shrink-0';

/** Инструменты схемы проекта (`+ Карточка`, `+ Связь`, `Области`) в едином баре рамы (ADR-0065 п. 4). */
export function SchemeLayerBarTools({
  canAddCard,
  canAddEdge,
  canSyncAreas,
  onAddCard,
  onAddEdge,
  onSyncAreas,
}: {
  canAddCard: boolean;
  canAddEdge: boolean;
  canSyncAreas: boolean;
  onAddCard: () => void;
  onAddEdge: () => void;
  onSyncAreas: () => void;
}) {
  const s = ui.projectScheme.scheme;
  return (
    <>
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

/** Правый инспектор выбранного элемента слоя схемы проекта (область/карточка/связь). */
export function SchemeLayerInspector({
  selected,
  scheme,
  workflow,
  folderTree,
  nodeKinds,
  processTypes,
  roles,
  readOnly,
  canManageWorkflow,
  onChange,
  onToggleCollapseArea,
  onOpenTaskType,
  onClose,
}: {
  selected: SchemeSelection;
  scheme: ProjectSchemeDocument;
  workflow: WorkflowDocument | null;
  folderTree?: readonly FolderTreeNode[] | null;
  nodeKinds: readonly NodeKind[];
  processTypes: readonly ProcessType[];
  roles: readonly ProjectTypeRole[];
  readOnly: boolean;
  canManageWorkflow: boolean;
  onChange: (next: ProjectSchemeDocument) => void;
  onToggleCollapseArea: (areaId: string) => void;
  onOpenTaskType: (typeId: string) => void;
  onClose: () => void;
}) {
  if (!selected) return null;
  return (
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
      completedCardIds={[]}
      firedCardIds={[]}
      firedEdgeIds={[]}
      onChange={onChange}
      onToggleCollapseArea={onToggleCollapseArea}
      onOpenTaskType={onOpenTaskType}
      onClose={onClose}
    />
  );
}
