import { useEffect, useRef, useState } from 'react';
import { ErrorCode, ui, type Resource, type ResourceType } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@nodus/ui/components/dialog';
import { toast } from 'sonner';

import { ApiError } from '../../../../shared/api-client.js';
import { useActiveUsersList } from '../../../../shared/api/users-list.js';
import {
  useArchiveResource,
  useCreateResource,
  useUpdateResource,
} from '../../../../shared/calendar/calendar-api.js';
import { minskPickerDate, minskPickerIso } from '../../lib/booking-timeline.js';
import { ResourcePassportFields, type ResourcePassportValues } from './resource-passport-fields.js';

/** Экран 3 (§4c): диалог «Паспорт ресурса» (`max-w-lg`, #470). */
export function ResourcePassportDialog({
  open,
  resource,
  types,
  defaultTypeId,
  onClose,
}: {
  open: boolean;
  resource: Resource | null;
  types: readonly ResourceType[];
  defaultTypeId?: string | null;
  onClose: () => void;
}) {
  const t = ui.calendar.resourceDialog;
  const { data: usersPage } = useActiveUsersList({ enabled: open });
  const users = usersPage?.items ?? [];
  const createResource = useCreateResource();
  const updateResource = useUpdateResource();
  const archiveResource = useArchiveResource();

  const manageableTypes = types.filter(
    (item) => item.archivedAt === null && item.viewer.canManageResources,
  );
  const firstManageableId = manageableTypes[0]?.id ?? '';
  const resolvedDefaultTypeId =
    defaultTypeId && manageableTypes.some((item) => item.id === defaultTypeId)
      ? defaultTypeId
      : firstManageableId;

  const resourceRef = useRef(resource);
  resourceRef.current = resource;
  const resolvedDefaultTypeIdRef = useRef(resolvedDefaultTypeId);
  resolvedDefaultTypeIdRef.current = resolvedDefaultTypeId;

  const [values, setValues] = useState<ResourcePassportValues>(() => ({
    typeId: resource?.typeId ?? resolvedDefaultTypeId,
    name: resource?.name ?? '',
    subtitle: resource?.subtitle ?? '',
    description: resource?.description ?? '',
    quantity: resource?.quantity ?? 1,
    ownerUserId: resource?.ownerUserId ?? null,
    status: resource?.status === 'maintenance' ? 'maintenance' : 'available',
    statusReason: resource?.statusReason ?? '',
    unavailableUntil: resource?.unavailableUntil
      ? minskPickerDate(resource.unavailableUntil)
      : null,
  }));
  const [archiveConflictCount, setArchiveConflictCount] = useState<number | null>(null);
  const submittingRef = useRef(false);
  const isMutating =
    createResource.isPending || updateResource.isPending || archiveResource.isPending;

  // Сбрасываем форму только при открытии диалога или смене ресурса, чтобы WS/refetch не стирал черновик.
  const prevOpenRef = useRef(false);
  const prevResourceIdRef = useRef<string | null>(null);
  const resourceId = resource?.id ?? null;
  useEffect(() => {
    if (!open) {
      prevOpenRef.current = false;
      return;
    }
    const justOpened = !prevOpenRef.current;
    const resourceChanged = prevResourceIdRef.current !== resourceId;
    if (justOpened || resourceChanged) {
      prevOpenRef.current = true;
      prevResourceIdRef.current = resourceId;
      const current = resourceRef.current;
      setValues({
        typeId: current?.typeId ?? resolvedDefaultTypeIdRef.current,
        name: current?.name ?? '',
        subtitle: current?.subtitle ?? '',
        description: current?.description ?? '',
        quantity: current?.quantity ?? 1,
        ownerUserId: current?.ownerUserId ?? null,
        status: current?.status === 'maintenance' ? 'maintenance' : 'available',
        statusReason: current?.statusReason ?? '',
        unavailableUntil: current?.unavailableUntil
          ? minskPickerDate(current.unavailableUntil)
          : null,
      });
      setArchiveConflictCount(null);
    }
  }, [open, resourceId]);

  const selectedType = types.find((item) => item.id === values.typeId) ?? null;
  const owner = users.find((u) => u.id === values.ownerUserId) ?? resource?.owner ?? null;

  /** Сохраняет новый ресурс или обновляет существующий с синхронным замком отправки. */
  const handleSave = async () => {
    if (submittingRef.current || isMutating) return;
    const trimmed = values.name.trim();
    if (!trimmed || !values.typeId) return;
    submittingRef.current = true;
    const common = {
      name: trimmed,
      subtitle: values.subtitle.trim() || null,
      description: values.description.trim() || null,
      color: null,
      ownerUserId: values.ownerUserId,
      status: values.status,
      statusReason: values.status === 'maintenance' ? values.statusReason.trim() || null : null,
      unavailableUntil:
        values.status === 'maintenance' && values.unavailableUntil
          ? minskPickerIso(values.unavailableUntil)
          : null,
    };
    try {
      if (resource) {
        await updateResource.mutateAsync({
          id: resource.id,
          patch: {
            ...common,
            ...(selectedType?.allowQuantityPool ? { quantity: values.quantity } : {}),
          },
        });
        toast.success(t.updatedSuccess);
      } else {
        await createResource.mutateAsync({
          typeId: values.typeId,
          ...common,
          quantity: selectedType?.allowQuantityPool ? values.quantity : 1,
        });
        toast.success(t.createdSuccess);
      }
      onClose();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : ui.common.saveError);
    } finally {
      submittingRef.current = false;
    }
  };

  /** Архивация ресурса с подтверждением при активных/будущих бронях и общим замком мутации. */
  const handleArchive = async (cancelFutureBookings: boolean) => {
    if (!resource || submittingRef.current || isMutating) return;
    submittingRef.current = true;
    try {
      await archiveResource.mutateAsync({ id: resource.id, body: { cancelFutureBookings } });
      toast.success(t.archivedSuccess);
      onClose();
    } catch (err) {
      if (err instanceof ApiError && err.code === ErrorCode.RESOURCE_HAS_ACTIVE_BOOKINGS) {
        const count =
          typeof (err.details as { activeCount?: unknown } | undefined)?.activeCount === 'number'
            ? (err.details as { activeCount: number }).activeCount
            : 1;
        setArchiveConflictCount(count);
        return;
      }
      toast.error(err instanceof ApiError ? err.message : ui.common.saveError);
    } finally {
      submittingRef.current = false;
    }
  };

  return (
    <Dialog open={open} onOpenChange={(v) => (!v ? onClose() : undefined)}>
      <DialogContent
        className="flex max-w-lg flex-col md:max-h-[86vh]"
        showCloseButton={false}
        onInteractOutside={(e) => e.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle>{resource ? t.editTitle : t.createTitle}</DialogTitle>
        </DialogHeader>

        <div className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto pr-1">
          <ResourcePassportFields
            values={values}
            isEdit={Boolean(resource)}
            selectableTypes={resource ? types : manageableTypes}
            allowQuantityPool={Boolean(selectedType?.allowQuantityPool)}
            ownerName={owner?.displayName ?? null}
            onChange={(patch) => setValues((prev) => ({ ...prev, ...patch }))}
          />
          {archiveConflictCount !== null ? (
            <div className="flex flex-col gap-2 rounded-lg border border-danger/40 bg-danger/10 p-3">
              <p className="text-xs font-medium text-danger">
                {t.archiveConfirmBody(archiveConflictCount)}
              </p>
              <Button
                type="button"
                variant="destructive"
                size="default"
                disabled={isMutating}
                onClick={() => void handleArchive(true)}
              >
                {t.archiveConfirmCancelBookings}
              </Button>
            </div>
          ) : null}
        </div>

        <DialogFooter className="justify-between">
          <div>
            {resource && archiveConflictCount === null ? (
              <Button
                type="button"
                variant="ghost"
                size="default"
                disabled={isMutating}
                onClick={() => void handleArchive(false)}
              >
                {ui.calendar.resources.archiveResource}
              </Button>
            ) : null}
          </div>
          <div className="flex items-center gap-2">
            <Button type="button" variant="ghost" size="default" onClick={onClose}>
              {ui.common.cancel}
            </Button>
            <Button
              type="button"
              size="default"
              disabled={!values.name.trim() || !values.typeId || isMutating}
              onClick={() => void handleSave()}
            >
              {ui.common.save}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
