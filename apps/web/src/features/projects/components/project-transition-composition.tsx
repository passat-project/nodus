import { useCallback, useMemo } from 'react';
import type { ProjectCompositionInput, ProjectDetail, ProjectNode } from '@nodus/contracts';

import { useProjectTypes } from '../../../shared/api/projects-list.js';
import type { WindowProjectCompositionMeta } from '../../../shared/workflow/transition-window/use-window-draft.js';
import type { RenderWindowSection } from '../../../shared/workflow/transition-window/window-sections.js';
import { useProjectStructure } from '../structure/api/structure-api.js';
import {
  initCompositionSelection,
  type CompositionSelection,
} from './composition/composition-model.js';
import {
  ProjectCompositionField,
  type CompositionFieldMeta,
} from './composition/project-composition-field.js';

/** Стабильная пустая ссылка для существующих папок проекта во время загрузки `useProjectStructure`. */
const EMPTY_EXISTING_NODES: readonly ProjectNode[] = [];

/** Хост разделов структуры проекта (`project_composition`, `folder_tree_preview`, `starter_works`)
 *  внутри окна кнопки проекта (#468): лениво загружает структуру проекта и существующие папки. */
function ProjectCompositionSectionHost({
  section,
  projectId,
  typeId,
  disabled,
  selection,
  onSelectionChange,
  onChange,
  onMetaChange,
}: {
  section: 'select' | 'preview' | 'works';
  projectId: string;
  typeId: string | undefined;
  disabled: boolean;
  selection: CompositionSelection | null;
  onSelectionChange: (next: CompositionSelection) => void;
  onChange: (value: ProjectCompositionInput | null) => void;
  onMetaChange: (meta: WindowProjectCompositionMeta | null) => void;
}) {
  const structure = useProjectStructure(projectId);
  const projectTypes = useProjectTypes(true);
  const folderTree =
    structure.data?.folderTree ??
    projectTypes.data?.find((type) => type.id === typeId)?.folderTree ??
    null;
  const effectiveSelection = useMemo(
    () => selection ?? initCompositionSelection(folderTree),
    [selection, folderTree],
  );
  const handleChange = useCallback(
    (input: ProjectCompositionInput, _preview: unknown, meta: CompositionFieldMeta) => {
      const hasPayload = input.folders.length > 0 || (input.workOverrides?.length ?? 0) > 0;
      onChange(hasPayload ? input : null);
      // Каждая секция патчит только свою зону ответственности в `projectCompositionMeta`:
      // `select`/`preview` никогда не затирают `hasIncompleteStarterWorks`, а `works` — fail-closed при `!typeId`.
      if (section === 'works') {
        onMetaChange({
          hasIncompleteStarterWorks: !typeId || meta.hasIncompleteStarterWorks,
        });
        return;
      }
      onMetaChange({
        newCount: meta.newCount,
        hasMissingRowFields: meta.hasMissingRowFields,
      });
    },
    [onChange, onMetaChange, section, typeId],
  );
  return (
    <ProjectCompositionField
      section={section}
      folderTree={folderTree}
      existingNodes={structure.data?.nodes ?? EMPTY_EXISTING_NODES}
      disabled={disabled}
      selection={effectiveSelection}
      onSelectionChange={onSelectionChange}
      onChange={handleChange}
      worksContext={section === 'works' && typeId ? { typeId, projectId } : undefined}
    />
  );
}

/** Создаёт обработчик `renderSection` для окон переходов/действий проекта (#468, вынесено по I5). */
export function projectSectionRenderer(project: ProjectDetail): RenderWindowSection {
  return (section, ctl) => {
    const mapped =
      section.kind === 'project_composition'
        ? 'select'
        : section.kind === 'folder_tree_preview'
          ? 'preview'
          : section.kind === 'starter_works'
            ? 'works'
            : null;
    if (!mapped) return undefined;
    return (
      <ProjectCompositionSectionHost
        section={mapped}
        projectId={project.id}
        typeId={project.type?.id}
        disabled={ctl.disabled}
        selection={(ctl.projectCompositionSelection as CompositionSelection | null) ?? null}
        onSelectionChange={ctl.setProjectCompositionSelection}
        onChange={ctl.setProjectComposition}
        onMetaChange={ctl.setProjectCompositionMeta}
      />
    );
  };
}
