import type { CustomFieldDefinition, Registry, RegistryRow } from '@nodus/contracts';

import { RegistryDeleteDialog } from './registry-delete-dialog.js';
import { RegistryRowDialog } from './registry-row-dialog.js';

/** Модальные окна таблицы реестра: добавление/правка и удаление (#636). */
export function RegistryTableDialogs({
  registry,
  definitions,
  defaultContext,
  rowDialogOpen,
  editingRow,
  deleteTarget,
  onCloseRow,
  onCloseDelete,
}: {
  registry: Registry;
  definitions: readonly CustomFieldDefinition[];
  defaultContext?: {
    projectId?: string | null;
    nodeId?: string | null;
    taskId?: string | null;
    letterId?: string | null;
  };
  rowDialogOpen: boolean;
  editingRow: RegistryRow | null;
  deleteTarget: RegistryRow | null;
  onCloseRow: () => void;
  onCloseDelete: () => void;
}) {
  return (
    <>
      <RegistryRowDialog
        open={rowDialogOpen}
        registry={registry}
        definitions={definitions}
        row={editingRow}
        defaultContext={defaultContext}
        onClose={onCloseRow}
      />
      <RegistryDeleteDialog
        open={deleteTarget !== null}
        registryId={registry.id}
        rowId={deleteTarget?.id ?? null}
        rowTitle={deleteTarget?.displayTitle ?? ''}
        onClose={onCloseDelete}
      />
    </>
  );
}
