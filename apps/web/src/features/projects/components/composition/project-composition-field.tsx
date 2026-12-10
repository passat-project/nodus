import { useEffect, useRef, type ReactNode } from 'react';
import type {
  CustomFieldValues,
  ProjectCompositionInput,
  ProjectFolderTree,
  ProjectNode,
} from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import type { CompositionSelection, PreviewFolderItem } from './composition-model.js';
import { CompositionPreviewStep } from './composition-preview-step.js';
import { CompositionSelectStep } from './composition-select-step.js';
import { CompositionWorksStep } from './composition-works-step.js';
import {
  useProjectCompositionState,
  type CompositionFieldMeta,
} from './use-project-composition-state.js';

export type { CompositionFieldMeta } from './use-project-composition-state.js';

const c = ui.projectScheme.forms.composition;

/** Стабильная пустая ссылка для `existingNodes`. */
const EMPTY_NODES: readonly ProjectNode[] = [];

/**
 * Модульный рендер секции структуры проекта для окон кнопок маршрута (#468, #38 п.16):
 * - `section = 'select'` — плоские поля выбора узлов дерева (`project_composition`);
 * - `section = 'preview'` — полноразмерное дерево с точечной правкой (`folder_tree_preview`);
 * - `section = 'works'` — исполнители и сроки стартовых работ (`starter_works`).
 * Больше никакого внутреннего мини-переключателя — каждая секция живёт на своём шаге окна.
 */
export function ProjectCompositionField({
  section = 'select',
  folderTree,
  existingNodes = EMPTY_NODES,
  disabled = false,
  selection: controlledSelection,
  onSelectionChange,
  onChange,
  worksContext,
  renderWorksStep,
}: {
  section?: 'select' | 'preview' | 'works';
  folderTree: ProjectFolderTree | null | undefined;
  existingNodes?: readonly ProjectNode[];
  disabled?: boolean;
  selection?: CompositionSelection | null;
  onSelectionChange?: (next: CompositionSelection) => void;
  onChange: (
    input: ProjectCompositionInput,
    preview: readonly PreviewFolderItem[],
    meta: CompositionFieldMeta,
  ) => void;
  worksContext?: {
    typeId: string;
    projectId?: string;
    customFields?: CustomFieldValues;
  };
  renderWorksStep?: (preview: readonly PreviewFolderItem[]) => ReactNode;
}) {
  const state = useProjectCompositionState({
    folderTree,
    existingNodes,
    selection: controlledSelection,
    onSelectionChange,
    worksContext,
  });

  const lastEmittedRef = useRef<string | null>(null);
  useEffect(() => {
    const serialized = JSON.stringify({ input: state.input, meta: state.meta });
    if (lastEmittedRef.current === serialized) return;
    lastEmittedRef.current = serialized;
    onChange(state.input, state.preview, state.meta);
  }, [state.input, state.preview, state.meta, onChange]);

  if (section === 'works') {
    if (renderWorksStep) return <>{renderWorksStep(state.preview)}</>;
    return (
      <div className="flex flex-col gap-3">
        {state.worksPreview.hasMissingAssignees ? (
          <span className="text-xs text-danger">{c.missingWorkAssigneesHint}</span>
        ) : null}
        <CompositionWorksStep
          items={state.worksPreview.items}
          loading={state.worksPreview.loading}
          error={state.worksPreview.error}
          disabled={disabled}
          overrides={state.worksPreview.validOverrides}
          onOverridesChange={state.setWorkOverrides}
        />
      </div>
    );
  }

  if (!folderTree || folderTree.length === 0) {
    return (
      <div className="rounded-lg border border-dashed border-border/80 px-3 py-2.5 text-xs text-muted-foreground">
        {c.noTreeHint}
      </div>
    );
  }

  if (section === 'preview') {
    return (
      <CompositionPreviewStep
        folderTree={folderTree}
        kindsById={state.kindsById}
        nodeFieldDefs={state.nodeFieldDefs}
        preview={state.preview}
        disabled={disabled}
        hasOverrides={state.hasOverrides}
        onRemove={state.removePreviewFolder}
        onAddExtra={state.addExtraFolder}
        onResetOverrides={state.resetOverrides}
      />
    );
  }

  return (
    <div className="flex flex-col gap-3">
      {state.hasMissingOwnRowFields ? (
        <span className="text-xs text-danger">{c.missingRowFieldsHint}</span>
      ) : null}
      <CompositionSelectStep
        folderTree={folderTree}
        kindsById={state.kindsById}
        nodeFieldDefs={state.nodeFieldDefs}
        selection={state.selection}
        disabled={disabled}
        onChange={state.updateSelection}
      />
      <p className="text-xs text-muted-foreground">
        {state.newCount > 0
          ? c.previewCount.replace('{count}', String(state.newCount))
          : c.selectEmpty}
      </p>
    </div>
  );
}
