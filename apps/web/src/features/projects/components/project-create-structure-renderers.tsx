import { useMemo } from 'react';
import type {
  CustomFieldValues,
  FolderTreeNode,
  ProjectFolderNodeElement,
  ProjectFolderTree,
  ProjectType,
  ProjectTypeForm,
} from '@nodus/contracts';
import {
  isProjectFolderNodeElement,
  isProjectFolderTreePreviewElement,
  isProjectStarterWorksElement,
  ui,
} from '@nodus/contracts';

import {
  initCompositionSelection,
  type CompositionSelection,
} from './composition/composition-model.js';
import { FolderNodeField } from './composition/composition-node-control.js';
import { CompositionPreviewStep } from './composition/composition-preview-step.js';
import { CompositionWorksStep } from './composition/composition-works-step.js';
import { useProjectCompositionState } from './composition/use-project-composition-state.js';

const c = ui.projectScheme.forms.composition;

/**
 * Инициализирует выбор структуры для «Нового проекта» (#468):
 * без блока `folder_tree_preview` подставляет `defaultOptionIds` только для узлов, вынесенных в `folder_node`.
 */
export function initialProjectCreateSelection(
  folderTree: ProjectFolderTree | null | undefined,
  form: ProjectTypeForm,
): CompositionSelection {
  const base = initCompositionSelection(folderTree);
  if (form.fields.some(isProjectFolderTreePreviewElement)) return base;
  const exposed = new Set(
    form.fields.filter(isProjectFolderNodeElement).map((el) => el.treeNodeId),
  );
  const listValues: Record<string, string[]> = {};
  for (const [nodeId, optIds] of Object.entries(base.listValues)) {
    if (exposed.has(nodeId)) listValues[nodeId] = optIds;
  }
  return { ...base, listValues };
}

/**
 * Хук состояния структуры проекта в окне «Новый проект» (#468, вынесено по I5):
 * готовит выбор, предпросмотр, стартовые работы, флаг скрытия пустой страницы
 * `starter_works` и рендереры всех трёх модульных элементов структуры.
 */
export function useProjectCreateComposition({
  selectedType,
  form,
  values,
  compositionSelection,
  onSelectionChange,
  disabled,
}: {
  selectedType: ProjectType | null;
  form: ProjectTypeForm;
  values: CustomFieldValues;
  compositionSelection: CompositionSelection | null;
  onSelectionChange: (next: CompositionSelection) => void;
  disabled: boolean;
}) {
  const folderTree = selectedType?.folderTree ?? null;
  const hasStarterWorksBlock = form.fields.some(isProjectStarterWorksElement);
  const effectiveSelection = useMemo(
    () => compositionSelection ?? initialProjectCreateSelection(folderTree, form),
    [compositionSelection, folderTree, form],
  );
  const worksContext = useMemo(
    () =>
      hasStarterWorksBlock && selectedType
        ? { typeId: selectedType.id, customFields: values }
        : undefined,
    [hasStarterWorksBlock, selectedType, values],
  );
  const compState = useProjectCompositionState({
    folderTree,
    selection: effectiveSelection,
    onSelectionChange,
    worksContext,
  });
  const hideEmptyStarterWorksPage =
    hasStarterWorksBlock &&
    !compState.worksPreview.loading &&
    !compState.worksPreview.error &&
    compState.worksPreview.items.length === 0;
  const treeById = useMemo(
    () => new Map((folderTree ?? []).map((node) => [node.id, node])),
    [folderTree],
  );
  const structureRenderers = buildProjectStructureRenderers({
    folderTree,
    treeById,
    compState,
    disabled,
  });
  return { hasStarterWorksBlock, compState, hideEmptyStarterWorksPage, structureRenderers };
}

/**
 * Рендереры модульных элементов структуры (`folder_node`, `folder_tree_preview`, `starter_works`)
 * для сетки окна «Новый проект» (#468, вынесено по I5).
 */
export function buildProjectStructureRenderers({
  folderTree,
  treeById,
  compState,
  disabled,
}: {
  folderTree: ProjectFolderTree | null;
  treeById: ReadonlyMap<string, FolderTreeNode>;
  compState: ReturnType<typeof useProjectCompositionState>;
  disabled: boolean;
}) {
  return {
    renderFolderNode: (element: ProjectFolderNodeElement) => {
      const node = treeById.get(element.treeNodeId);
      if (!node || !folderTree) return null;
      return (
        <FolderNodeField
          node={node}
          folderTree={folderTree}
          kind={compState.kindsById.get(node.kindId) ?? null}
          nodeFieldDefs={compState.nodeFieldDefs}
          selection={compState.selection}
          label={element.label}
          hint={element.hint}
          display={element.display}
          disabled={disabled}
          onChange={compState.updateSelection}
        />
      );
    },
    renderTreePreview: () =>
      folderTree && folderTree.length > 0 ? (
        <CompositionPreviewStep
          folderTree={folderTree}
          kindsById={compState.kindsById}
          nodeFieldDefs={compState.nodeFieldDefs}
          preview={compState.preview}
          disabled={disabled}
          hasOverrides={compState.hasOverrides}
          onRemove={compState.removePreviewFolder}
          onAddExtra={compState.addExtraFolder}
          onResetOverrides={compState.resetOverrides}
        />
      ) : (
        <div className="rounded-lg border border-dashed border-border/80 px-3 py-2.5 text-xs text-muted-foreground">
          {c.noTreeHint}
        </div>
      ),
    renderStarterWorks: () => (
      <div className="flex flex-col gap-2">
        {compState.worksPreview.hasMissingAssignees ? (
          <span className="text-xs text-danger">{c.missingWorkAssigneesHint}</span>
        ) : null}
        <CompositionWorksStep
          items={compState.worksPreview.items}
          loading={compState.worksPreview.loading}
          error={compState.worksPreview.error}
          disabled={disabled}
          overrides={compState.worksPreview.validOverrides}
          onOverridesChange={compState.setWorkOverrides}
        />
      </div>
    ),
  };
}
