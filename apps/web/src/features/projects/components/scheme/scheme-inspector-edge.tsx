import { Trash2, X } from 'lucide-react';
import type {
  FolderTreeNode,
  NodeKind,
  ProcessType,
  ProjectSchemeArea,
  ProjectSchemeCard,
  ProjectSchemeEdge,
  WorkflowDocument,
} from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Switch } from '@nodus/ui/components/switch';

import { PanelDanger, PanelField, PanelNote } from '../../../../shared/ui/panel/panel-kit.js';
import {
  normalizeEdgeModeChange,
  SchemeEdgeCardSourceFields,
  SchemeEdgeTargetFields,
} from './scheme-inspector-edge-source.js';
import { SchemeSelectField, type SchemeSelectOption } from './scheme-select-field.js';

/** Правая инспектор-панель настроек связи схемы проекта (#38 п.7–8, п.15). */
export function SchemeEdgeInspector({
  edge,
  cards,
  areas,
  folderTree,
  nodeKinds,
  workflow,
  taskTypes,
  readOnly,
  fired,
  onChange,
  onDelete,
  onClose,
}: {
  edge: ProjectSchemeEdge;
  cards: readonly ProjectSchemeCard[];
  areas: readonly ProjectSchemeArea[];
  folderTree: readonly FolderTreeNode[] | null | undefined;
  nodeKinds: readonly NodeKind[];
  workflow: WorkflowDocument | null;
  taskTypes: readonly ProcessType[];
  readOnly: boolean;
  fired: boolean;
  onChange: (next: ProjectSchemeEdge) => void;
  onDelete: () => void;
  onClose: () => void;
}) {
  const s = ui.projectScheme.scheme;
  const lockedCore = readOnly || fired;
  const src = edge.source;

  const cardOptions: SchemeSelectOption[] = cards.map((c) => ({ value: c.id, label: c.name }));
  const projectStageOptions: SchemeSelectOption[] = (workflow?.stages ?? []).map((st) => ({
    value: st.id,
    label: st.name,
  }));
  const projectTrOptions: SchemeSelectOption[] = (workflow?.transitions ?? []).map((tr) => ({
    value: tr.id,
    label: tr.name,
  }));
  const projectActOptions: SchemeSelectOption[] = (workflow?.actions ?? []).map((a) => ({
    value: a.id,
    label: a.name,
  }));

  const treeById = new Map((folderTree ?? []).map((n) => [n.id, n] as const));
  const kindById = new Map(nodeKinds.map((k) => [k.id, k] as const));
  const folderActionAreas = areas
    .map((area) => {
      const node = treeById.get(area.treeNodeId);
      const kind = node ? kindById.get(node.kindId) : undefined;
      return { area, label: node?.name ?? area.treeNodeId, actions: kind?.actions ?? [] };
    })
    .filter((entry) => entry.actions.length > 0);
  const selectedFolderEntry =
    src.kind === 'folder_action'
      ? folderActionAreas.find((e) => e.area.id === src.areaId)
      : undefined;

  return (
    <aside className="flex h-full w-[340px] shrink-0 flex-col overflow-x-hidden border-l border-border bg-muted/20">
      <div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-border px-4">
        <span className="text-sm font-semibold text-foreground">{s.edgeLabel}</span>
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
        <PanelField label={s.edgeModeLabel}>
          <SchemeSelectField
            value={edge.mode}
            options={[
              { value: 'auto', label: s.modeAuto },
              { value: 'by_button', label: s.modeByButton },
            ]}
            placeholder={s.modeAuto}
            ariaLabel={s.edgeModeLabel}
            disabled={lockedCore}
            onChange={(mode) =>
              onChange(
                normalizeEdgeModeChange({
                  edge,
                  nextMode: mode as 'auto' | 'by_button',
                  cards,
                  projectStageOptions,
                  projectTrOptions,
                }),
              )
            }
          />
        </PanelField>

        <PanelField label={s.edgeSourceKindLabel}>
          <div className="flex flex-col gap-2">
            <SchemeSelectField
              value={src.kind}
              options={[
                ...(cards.length > 0 ? [{ value: 'card', label: s.edgeSourceCard }] : []),
                ...(edge.mode === 'auto' && projectStageOptions.length > 0
                  ? [{ value: 'project_stage', label: s.edgeSourceProjectStage }]
                  : []),
                ...(edge.mode === 'by_button' && projectTrOptions.length > 0
                  ? [{ value: 'project_transition', label: s.edgeSourceProjectTransition }]
                  : []),
                ...(edge.mode === 'by_button' && projectActOptions.length > 0
                  ? [{ value: 'project_action', label: s.edgeSourceProjectAction }]
                  : []),
                ...(edge.mode === 'by_button' && folderActionAreas.length > 0
                  ? [{ value: 'folder_action', label: s.edgeSourceFolderAction }]
                  : []),
              ]}
              placeholder={s.edgeSourceKindLabel}
              ariaLabel={s.edgeSourceKindLabel}
              disabled={lockedCore}
              onChange={(kind) => {
                if (kind === 'card' && cards[0]) {
                  onChange({
                    ...edge,
                    source: {
                      kind: 'card',
                      cardId: cards[0].id,
                      trigger: edge.mode === 'auto' ? 'completed' : 'button',
                    },
                  });
                } else if (kind === 'project_stage' && projectStageOptions[0]) {
                  onChange({
                    ...edge,
                    mode: 'auto',
                    source: { kind: 'project_stage', stageId: projectStageOptions[0].value },
                  });
                } else if (kind === 'project_transition' && projectTrOptions[0]) {
                  onChange({
                    ...edge,
                    mode: 'by_button',
                    source: { kind: 'project_transition', transitionId: projectTrOptions[0].value },
                  });
                } else if (kind === 'project_action' && projectActOptions[0]) {
                  onChange({
                    ...edge,
                    mode: 'by_button',
                    source: { kind: 'project_action', actionId: projectActOptions[0].value },
                  });
                } else if (kind === 'folder_action' && folderActionAreas[0]) {
                  const first = folderActionAreas[0];
                  onChange({
                    ...edge,
                    mode: 'by_button',
                    source: {
                      kind: 'folder_action',
                      areaId: first.area.id,
                      actionId: first.actions[0]!.id,
                    },
                  });
                }
              }}
            />

            {src.kind === 'card' ? (
              <SchemeEdgeCardSourceFields
                mode={edge.mode}
                source={src}
                cards={cards}
                taskTypes={taskTypes}
                disabled={lockedCore}
                onChange={(nextSrc) => onChange({ ...edge, source: nextSrc })}
              />
            ) : src.kind === 'project_stage' ? (
              <SchemeSelectField
                value={src.stageId}
                options={projectStageOptions}
                placeholder={s.edgeSourceProjectStage}
                ariaLabel={s.edgeSourceProjectStage}
                disabled={lockedCore}
                onChange={(stageId) =>
                  onChange({ ...edge, source: { kind: 'project_stage', stageId } })
                }
              />
            ) : src.kind === 'project_transition' ? (
              <SchemeSelectField
                value={src.transitionId}
                options={projectTrOptions}
                placeholder={s.edgeSourceProjectTransition}
                ariaLabel={s.edgeSourceProjectTransition}
                disabled={lockedCore}
                onChange={(transitionId) =>
                  onChange({ ...edge, source: { kind: 'project_transition', transitionId } })
                }
              />
            ) : src.kind === 'project_action' ? (
              <SchemeSelectField
                value={src.actionId}
                options={projectActOptions}
                placeholder={s.edgeSourceProjectAction}
                ariaLabel={s.edgeSourceProjectAction}
                disabled={lockedCore}
                onChange={(actionId) =>
                  onChange({ ...edge, source: { kind: 'project_action', actionId } })
                }
              />
            ) : src.kind === 'folder_action' ? (
              <>
                <SchemeSelectField
                  value={src.areaId}
                  options={folderActionAreas.map((e) => ({ value: e.area.id, label: e.label }))}
                  placeholder={s.areaLabel}
                  ariaLabel={s.areaLabel}
                  disabled={lockedCore}
                  onChange={(areaId) => {
                    const entry = folderActionAreas.find((e) => e.area.id === areaId);
                    onChange({
                      ...edge,
                      source: {
                        kind: 'folder_action',
                        areaId,
                        actionId: entry?.actions[0]?.id ?? src.actionId,
                      },
                    });
                  }}
                />
                <SchemeSelectField
                  value={src.actionId}
                  options={(selectedFolderEntry?.actions ?? []).map((a) => ({
                    value: a.id,
                    label: a.name,
                  }))}
                  placeholder={s.edgeSourceActionLabel}
                  ariaLabel={s.edgeSourceActionLabel}
                  disabled={lockedCore}
                  onChange={(actionId) =>
                    onChange({
                      ...edge,
                      source: { kind: 'folder_action', areaId: src.areaId, actionId },
                    })
                  }
                />
              </>
            ) : null}
          </div>
        </PanelField>

        <PanelField label={s.edgeTargetKindLabel}>
          <SchemeEdgeTargetFields
            edge={edge}
            cards={cards}
            cardOptions={cardOptions}
            projectTrOptions={projectTrOptions}
            disabled={lockedCore}
            onChange={onChange}
          />
        </PanelField>

        <label className="flex cursor-pointer items-center justify-between gap-2 rounded-lg border border-border bg-card px-3 py-2">
          <span className="text-sm text-foreground">{s.edgeEnabledLabel}</span>
          <Switch
            checked={edge.enabled !== false}
            disabled={readOnly}
            aria-label={s.edgeEnabledLabel}
            onCheckedChange={(enabled) => onChange({ ...edge, enabled })}
          />
        </label>

        {!readOnly ? (
          fired ? (
            <PanelNote>{s.disableInsteadOfDelete}</PanelNote>
          ) : (
            <PanelDanger icon={Trash2} onClick={onDelete}>
              {s.deleteEdge}
            </PanelDanger>
          )
        ) : null}
      </div>
    </aside>
  );
}
