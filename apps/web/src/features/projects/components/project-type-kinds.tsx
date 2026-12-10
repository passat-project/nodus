import { Check } from 'lucide-react';
import type { NodeKind, ProjectType } from '@nodus/contracts';
import {
  allowedNodeKinds,
  typeAllowedInProjectType,
  typeConfigOf,
  ui,
  withProjectTypeAllowed,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';

import {
  useLiveProcessTypes,
  useUpdateTypeCreation,
} from '../../../shared/api/process-types-api.js';
import { useCanManageWorkflows } from '../../../shared/api/use-can-manage-workflows.js';
import { PanelNote } from '../../../shared/ui/panel/panel-kit.js';
import { visibleTypeKinds } from '../lib/project-type-summary.js';
import { FolderTreeBuilder } from './folder-tree/folder-tree-builder.js';

/**
 * Вкладка «Типы папок» типа проекта (#468, #556, #857):
 * единый конструктор дерева папок на всю ширину с библиотекой всех типов папок
 * портала слева — добавление папки в дерево автоматически подключает её к типу проекта.
 */
export function ProjectTypeKindsTab({
  type,
  kinds,
  canSetup,
}: {
  type: ProjectType;
  kinds: NodeKind[];
  canSetup: boolean;
}) {
  const tasks = useLiveProcessTypes('task');
  const letters = useLiveProcessTypes('letter');
  const updateTypeScope = useUpdateTypeCreation();
  const canManageWorkflows = useCanManageWorkflows();

  const visible = visibleTypeKinds(type, kinds);
  const treeKindIds = (type.folderTree ?? []).map((n) => n.kindId);
  const allowedIds =
    treeKindIds.length > 0
      ? [...new Set(treeKindIds)]
      : allowedNodeKinds(type.kindIds, visible).map((kind) => kind.id);

  const boundWorks = [...(tasks.data ?? []), ...(letters.data ?? [])].filter((item) => {
    const scope = typeConfigOf(item).creation;
    return (
      scope.folderKindId !== null &&
      allowedIds.includes(scope.folderKindId) &&
      !typeAllowedInProjectType(scope, type.id)
    );
  });

  function allowBoundWorks(): void {
    for (const item of boundWorks) {
      updateTypeScope.mutate({
        typeId: item.id,
        creation: withProjectTypeAllowed(typeConfigOf(item).creation, type.id, true),
      });
    }
  }

  return (
    <div className="@container relative flex h-full min-h-0 flex-col">
      <FolderTreeBuilder type={type} kinds={visible} canSetup={canSetup} />

      {canSetup && canManageWorkflows && boundWorks.length > 0 ? (
        <div className="shrink-0 border-t border-border bg-card px-6 py-2.5">
          <PanelNote>
            <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
              {ui.projects.schemasSuggestWorksNote}
              <Button variant="ghost" size="sm" className="h-6 px-1.5" onClick={allowBoundWorks}>
                <Check className="size-3.5" strokeWidth={1.75} />
                {ui.projects.schemasSuggestWorks}
              </Button>
            </span>
          </PanelNote>
        </div>
      ) : null}
    </div>
  );
}
