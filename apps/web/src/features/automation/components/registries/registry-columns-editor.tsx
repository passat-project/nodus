import { Plus, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { errorMessages, ui, type CustomFieldDefinition } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';

import { api } from '../../../../shared/api-client.js';
import {
  customFieldsKeys,
  useCustomFieldDefinitions,
} from '../../../../shared/custom-fields/queries.js';
import { useCanManageFields } from '../../../../shared/custom-fields/use-can-manage-fields.js';
import { registryKeys } from '../../../../shared/registries/api/registries-api.js';

interface RegistryColumnsEditorProps {
  registryId: string;
  boundDefinitions: readonly CustomFieldDefinition[];
  /** Обратный вызов после успешной отвязки атрибута — синхронизирует локальный черновик формы. */
  onUnbound?: (fieldId: string) => void;
}

/**
 * Раздел «Колонки» настройки реестра (#636): подключение и отключение
 * портальных атрибутов (`PUT/DELETE /custom-fields/definitions/:id/bindings/registry-kind/:registryId`).
 */
export function RegistryColumnsEditor({
  registryId,
  boundDefinitions,
  onUnbound,
}: RegistryColumnsEditorProps) {
  const queryClient = useQueryClient();
  const canManageFields = useCanManageFields();
  const [pickFieldId, setPickFieldId] = useState('');
  const [error, setError] = useState<string | null>(null);
  const { data: allDefinitions = [] } = useCustomFieldDefinitions();

  const bindField = useMutation({
    mutationFn: (fieldId: string) =>
      api(`/custom-fields/definitions/${fieldId}/bindings/registry-kind/${registryId}`, {
        method: 'PUT',
      }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: customFieldsKeys.all }),
  });

  const unbindField = useMutation({
    mutationFn: (fieldId: string) =>
      api(`/custom-fields/definitions/${fieldId}/bindings/registry-kind/${registryId}`, {
        method: 'DELETE',
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: customFieldsKeys.all });
      void queryClient.invalidateQueries({ queryKey: registryKeys.all });
    },
  });

  const boundIds = useMemo(() => new Set(boundDefinitions.map((d) => d.id)), [boundDefinitions]);
  const availableToBind = useMemo(
    () => allDefinitions.filter((d) => !d.isCompany && !boundIds.has(d.id)),
    [allDefinitions, boundIds],
  );

  const handleBind = async () => {
    if (!pickFieldId || !canManageFields) return;
    setError(null);
    try {
      await bindField.mutateAsync(pickFieldId);
      setPickFieldId('');
    } catch (err) {
      setError(err instanceof Error ? err.message : errorMessages.INTERNAL_ERROR);
    }
  };

  const handleUnbind = async (fieldId: string) => {
    if (!canManageFields) return;
    setError(null);
    try {
      await unbindField.mutateAsync(fieldId);
      onUnbound?.(fieldId);
    } catch (err) {
      setError(err instanceof Error ? err.message : errorMessages.INTERNAL_ERROR);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <p className="text-xs text-muted-foreground">{ui.registries.columns.hint}</p>
      {canManageFields ? (
        <div className="flex items-center gap-2">
          <Select value={pickFieldId} onValueChange={setPickFieldId}>
            <SelectTrigger className="h-8 flex-1 text-xs">
              <SelectValue placeholder={ui.registries.columns.add} />
            </SelectTrigger>
            <SelectContent position="popper">
              {availableToBind.map((d) => (
                <SelectItem key={d.id} value={d.id}>
                  {d.name} ({ui.customFields.types[d.type]})
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button
            type="button"
            size="sm"
            className="h-8 gap-1"
            disabled={!pickFieldId || bindField.isPending}
            onClick={() => void handleBind()}
          >
            <Plus className="size-3.5" strokeWidth={2} />
            <span className="leading-none pt-px">{ui.common.add}</span>
          </Button>
        </div>
      ) : null}
      {error ? <p className="text-xs text-danger">{error}</p> : null}
      <div className="flex flex-col divide-y divide-border/50 rounded-lg border border-border/70">
        {boundDefinitions.length === 0 ? (
          <p className="px-3 py-4 text-center text-xs text-muted-foreground">
            {ui.registries.columns.empty}
          </p>
        ) : (
          boundDefinitions.map((def) => (
            <div key={def.id} className="flex items-center justify-between gap-2 px-3 py-2">
              <div className="flex min-w-0 items-center gap-2">
                <span className="truncate text-xs font-medium text-foreground">{def.name}</span>
                <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                  {ui.customFields.types[def.type]}
                </span>
              </div>
              {canManageFields ? (
                <button
                  type="button"
                  disabled={unbindField.isPending}
                  onClick={() => void handleUnbind(def.id)}
                  title={ui.registries.columns.disconnect}
                  className="rounded p-1 text-muted-foreground hover:bg-danger/10 hover:text-danger disabled:opacity-40"
                >
                  <Trash2 className="size-3.5" strokeWidth={1.75} />
                </button>
              ) : null}
            </div>
          ))
        )}
      </div>
    </div>
  );
}
