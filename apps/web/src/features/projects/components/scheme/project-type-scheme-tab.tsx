import { useMemo, useState, type ReactNode } from 'react';
import {
  projectSchemeOf,
  type NodeKind,
  type ProjectSchemeDocument,
  type ProjectType,
} from '@nodus/contracts';

import { useAliveProcessTypes } from '../../../../shared/api/process-types-api.js';
import { useWorkflowDetail } from '../../../../shared/workflow/workflow-api.js';
import { useUpdateProjectType } from '../../api/project-catalog-mutations.js';
import { useProjectTypeRoles } from '../../api/project-type-roles.js';
import { ProjectSchemeEditor } from './project-scheme-editor.js';

/**
 * Холст схемы работ типа проекта (вкладка «Схема» в `ProjectTypeWorkspace`, #38 п.1).
 * Загружает маршрут статусов типа, доступные типы задач и роли типа, хранит локальный
 * черновик схемы и сохраняет его через `PATCH /projects/types/:id`.
 */
export function ProjectTypeSchemeTab({
  type,
  kinds,
  canSetup,
  leading,
}: {
  type: ProjectType;
  kinds: readonly NodeKind[];
  canSetup: boolean;
  /** Переключатель режимов схемы («Статусы и кнопки» | «Схема работ») слева в тулбаре. */
  leading?: ReactNode;
}) {
  const workflowQuery = useWorkflowDetail(type.workflowId);
  const processTypesQuery = useAliveProcessTypes();
  const rolesQuery = useProjectTypeRoles(type.id);
  const updateType = useUpdateProjectType();

  const serverScheme = useMemo(() => projectSchemeOf(type.scheme), [type.scheme]);
  const serverKey = useMemo(() => JSON.stringify(serverScheme), [serverScheme]);
  const [draft, setDraft] = useState<ProjectSchemeDocument>(serverScheme);
  const [syncedTypeId, setSyncedTypeId] = useState(type.id);

  // Сбрасываем черновик только при переключении типа проекта; при ошибке сохранения правка остаётся.
  if (type.id !== syncedTypeId) {
    setSyncedTypeId(type.id);
    setDraft(serverScheme);
  }

  const dirty = useMemo(() => JSON.stringify(draft) !== serverKey, [draft, serverKey]);

  return (
    <ProjectSchemeEditor
      fitKey={`type-scheme:${type.id}`}
      projectTypeId={type.id}
      workflow={workflowQuery.data?.document ?? null}
      folderTree={type.folderTree}
      scheme={draft}
      nodeKinds={kinds}
      processTypes={processTypesQuery.data ?? []}
      roles={rolesQuery.data ?? type.roles ?? []}
      readOnly={!canSetup}
      dirty={dirty}
      saving={updateType.isPending}
      leading={leading}
      onChange={setDraft}
      onSave={() =>
        updateType.mutate(
          { id: type.id, scheme: draft },
          { onSuccess: (updated) => setDraft(projectSchemeOf(updated.scheme)) },
        )
      }
    />
  );
}
