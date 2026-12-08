import { X } from 'lucide-react';
import type {
  FolderTreeNode,
  NodeKind,
  ProcessType,
  ProjectSchemeArea,
  ProjectSchemeDocument,
  ProjectSchemeMilestone,
  ProjectTypeRole,
  StepCondition,
  WorkflowDocument,
} from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Switch } from '@nodus/ui/components/switch';

import { PanelField } from '../../../../shared/ui/panel/panel-kit.js';
import { SchemeSimpleConditionField } from './scheme-condition-field.js';
import { SchemeCardInspector } from './scheme-inspector-card.js';
import { SchemeEdgeInspector } from './scheme-inspector-edge.js';

type WorkflowDocTransition = WorkflowDocument['transitions'][number];

/** Правая панель настройки области папок или вехи перехода проекта (#38 п.1, п.11, п.12). */
export function SchemeAreaOrMilestoneInspector({
  area,
  folderTree,
  transition,
  milestone,
  readOnly,
  canToggleMilestoneAuto = false,
  onToggleAreaCollapse,
  onChangeAreaCondition,
  onToggleMilestoneAuto,
  onClose,
}: {
  area?: ProjectSchemeArea | null;
  folderTree?: readonly FolderTreeNode[] | null;
  transition?: WorkflowDocTransition | null;
  milestone?: ProjectSchemeMilestone | null;
  readOnly: boolean;
  /** Разрешено ли редактировать `autoApply` вехи на этом переходе. */
  canToggleMilestoneAuto?: boolean;
  onToggleAreaCollapse?: () => void;
  onChangeAreaCondition?: (condition: StepCondition | null) => void;
  onToggleMilestoneAuto?: (autoApply: boolean) => void;
  onClose: () => void;
}) {
  const s = ui.projectScheme.scheme;
  const treeName = area
    ? (folderTree?.find((n) => n.id === area.treeNodeId)?.name ?? area.treeNodeId)
    : '';

  return (
    <aside className="flex h-full w-[340px] shrink-0 flex-col overflow-x-hidden border-l border-border bg-muted/20">
      <div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-border px-4">
        <span className="text-sm font-semibold text-foreground">
          {area ? s.areaLabel : s.milestoneLabel}
        </span>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={ui.common.close}
          onClick={onClose}
        >
          <X className="size-4" strokeWidth={1.75} />
        </Button>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
        {area ? (
          <>
            <PanelField label={s.areaLabel}>
              <p className="text-sm font-medium text-foreground">{treeName}</p>
            </PanelField>
            <SchemeSimpleConditionField
              condition={area.condition}
              disabled={readOnly}
              onChange={(cond) => onChangeAreaCondition?.(cond)}
            />
            <label className="flex cursor-pointer items-center justify-between gap-2 rounded-lg border border-border bg-card px-3 py-2">
              <span className="text-sm text-foreground">{s.collapseArea}</span>
              <Switch
                checked={area.collapsed}
                disabled={readOnly}
                aria-label={s.collapseArea}
                onCheckedChange={() => onToggleAreaCollapse?.()}
              />
            </label>
          </>
        ) : transition ? (
          <>
            <PanelField label={s.milestoneLabel}>
              <p className="text-sm font-medium text-foreground">{transition.name}</p>
            </PanelField>
            <label className="flex cursor-pointer items-center justify-between gap-2 rounded-lg border border-border bg-card px-3 py-2">
              <span className="text-sm text-foreground">{s.milestoneAutoApply}</span>
              <Switch
                checked={Boolean(milestone?.autoApply)}
                disabled={readOnly || !canToggleMilestoneAuto}
                aria-label={s.milestoneAutoApply}
                onCheckedChange={(next) => onToggleMilestoneAuto?.(next)}
              />
            </label>
          </>
        ) : null}
      </div>
    </aside>
  );
}

/** Выбранный элемент холста схемы проекта. */
export type SchemeSelection = {
  kind: 'area' | 'card' | 'edge' | 'transition';
  id: string;
} | null;

/** Диспетчер правой панели-инспектора для выбранного элемента схемы проекта (#38). */
export function SchemeInspectorHost({
  selected,
  scheme,
  workflow,
  folderTree,
  nodeKinds,
  processTypes,
  roles,
  readOnly,
  canManageWorkflow = false,
  completedCardIds,
  firedCardIds,
  firedEdgeIds,
  onChange,
  onToggleCollapseArea,
  onOpenTaskType,
  onClose,
}: {
  selected: SchemeSelection;
  scheme: ProjectSchemeDocument;
  workflow: WorkflowDocument | null;
  folderTree: readonly FolderTreeNode[] | null | undefined;
  nodeKinds: readonly NodeKind[];
  processTypes: readonly ProcessType[];
  roles: readonly ProjectTypeRole[];
  readOnly: boolean;
  /** Есть ли у пользователя право `WORKFLOW_MANAGE` (для автовех на защищённых переходах). */
  canManageWorkflow?: boolean;
  completedCardIds: readonly string[];
  firedCardIds: readonly string[];
  firedEdgeIds: readonly string[];
  onChange: (next: ProjectSchemeDocument) => void;
  onToggleCollapseArea: (areaId: string) => void;
  onOpenTaskType: (typeId: string) => void;
  onClose: () => void;
}) {
  if (!selected) return null;
  if (selected.kind === 'card') {
    const card = scheme.cards.find((c) => c.id === selected.id);
    if (!card) return null;
    const hasFiredEdges = scheme.edges.some(
      (e) =>
        firedEdgeIds.includes(e.id) &&
        ((e.source.kind === 'card' && e.source.cardId === card.id) ||
          (e.target.kind === 'card' && e.target.cardId === card.id)),
    );
    return (
      <SchemeCardInspector
        card={card}
        areas={scheme.areas}
        folderTree={folderTree}
        taskTypes={processTypes}
        roles={roles}
        readOnly={readOnly}
        canManageWorkflow={canManageWorkflow}
        locked={completedCardIds.includes(card.id)}
        fired={firedCardIds.includes(card.id)}
        hasFiredEdges={hasFiredEdges}
        onChange={(nextCard) =>
          onChange({
            ...scheme,
            cards: scheme.cards.map((c) => (c.id === nextCard.id ? nextCard : c)),
          })
        }
        onDelete={() => {
          if (hasFiredEdges) return;
          onChange({
            ...scheme,
            cards: scheme.cards.filter((c) => c.id !== card.id),
            edges: scheme.edges.filter(
              (e) =>
                !(e.source.kind === 'card' && e.source.cardId === card.id) &&
                !(e.target.kind === 'card' && e.target.cardId === card.id),
            ),
          });
          onClose();
        }}
        onOpenTaskType={onOpenTaskType}
        onClose={onClose}
      />
    );
  }
  if (selected.kind === 'edge') {
    const edge = scheme.edges.find((e) => e.id === selected.id);
    if (!edge) return null;
    return (
      <SchemeEdgeInspector
        edge={edge}
        cards={scheme.cards}
        areas={scheme.areas}
        folderTree={folderTree}
        nodeKinds={nodeKinds}
        workflow={workflow}
        taskTypes={processTypes}
        readOnly={readOnly}
        fired={firedEdgeIds.includes(edge.id)}
        onChange={(nextEdge) =>
          onChange({
            ...scheme,
            edges: scheme.edges.map((e) => (e.id === nextEdge.id ? nextEdge : e)),
          })
        }
        onDelete={() => {
          onChange({ ...scheme, edges: scheme.edges.filter((e) => e.id !== edge.id) });
          onClose();
        }}
        onClose={onClose}
      />
    );
  }
  const area =
    selected.kind === 'area' ? (scheme.areas.find((a) => a.id === selected.id) ?? null) : null;
  const transition =
    selected.kind === 'transition'
      ? (workflow?.transitions.find((t) => t.id === selected.id) ?? null)
      : null;
  if (!area && !transition) return null;
  // Без `WORKFLOW_MANAGE` автовеху нельзя включать на защищённых переходах (зеркало `assertNoRestrictedAutoMilestonesAdded`).
  const toStage = transition ? workflow?.stages.find((st) => st.id === transition.toStageId) : null;
  const canToggleMilestoneAuto =
    canManageWorkflow ||
    !transition ||
    Boolean(scheme.milestones.find((m) => m.transitionId === transition.id)?.autoApply) ||
    (!transition.form?.enabled &&
      !transition.press &&
      transition.rules.steps.length === 0 &&
      transition.rules.validators.length === 0 &&
      transition.rules.conditions.length === 0 &&
      Boolean(toStage) &&
      toStage?.systemState !== 'closed' &&
      !toStage?.resultIssued);

  return (
    <SchemeAreaOrMilestoneInspector
      area={area}
      folderTree={folderTree}
      transition={transition}
      milestone={
        transition
          ? (scheme.milestones.find((m) => m.transitionId === transition.id) ?? null)
          : null
      }
      readOnly={readOnly}
      canToggleMilestoneAuto={canToggleMilestoneAuto}
      onToggleAreaCollapse={area ? () => onToggleCollapseArea(area.id) : undefined}
      onChangeAreaCondition={
        area
          ? (condition) =>
              onChange({
                ...scheme,
                areas: scheme.areas.map((a) => (a.id === area.id ? { ...a, condition } : a)),
              })
          : undefined
      }
      onToggleMilestoneAuto={
        transition
          ? (autoApply) => {
              const rest = scheme.milestones.filter((m) => m.transitionId !== transition.id);
              onChange({
                ...scheme,
                milestones: autoApply
                  ? [...rest, { transitionId: transition.id, autoApply: true }]
                  : rest,
              });
            }
          : undefined
      }
      onClose={onClose}
    />
  );
}
