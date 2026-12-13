import { useMemo } from 'react';
import {
  isFieldFormSlot,
  ui,
  type Resource,
  type ResourceBooking,
  type ResourceType,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@nodus/ui/components/dialog';

import { useActiveUsersList } from '../../../../shared/api/users-list.js';
import { useCustomFieldDefinitions } from '../../../../shared/custom-fields/queries.js';
import { CustomFieldEditor } from '../../../../shared/custom-fields/value-editor.js';
import type { FormGridItem } from '../../../../shared/forms/form-grid.js';
import { BookingFormFields } from './booking-form-fields.js';
import { useBookingForm, type BookingDialogPrefill } from './use-booking-form.js';

export type { BookingDialogPrefill } from './use-booking-form.js';

/** Экран 4 (§4c): диалог «Забронировать / Взять ресурс» (`max-w-xl`, #470). */
export function BookingFormDialog({
  open,
  booking,
  prefill,
  types,
  resources,
  onClose,
}: {
  open: boolean;
  booking: ResourceBooking | null;
  prefill?: BookingDialogPrefill | null;
  types: readonly ResourceType[];
  resources: readonly Resource[];
  onClose: () => void;
}) {
  const t = ui.calendar.bookingDialog;
  const { data: usersPage } = useActiveUsersList({ enabled: open });
  const users = usersPage?.items ?? [];
  const { data: definitions = [] } = useCustomFieldDefinitions('resource', open);

  const form = useBookingForm({ open, booking, prefill, types, resources, onClose });
  const { selectedType, draft, patch } = form;

  const formItems: FormGridItem[] = useMemo(() => {
    if (!selectedType) return [];
    const defById = new Map(definitions.map((d) => [d.id, d]));
    const items: FormGridItem[] = [];
    for (const slot of selectedType.form.fields) {
      if (!isFieldFormSlot(slot) || slot.state === 'hidden') continue;
      const def = defById.get(slot.fieldId);
      if (!def) continue;
      items.push({
        id: slot.fieldId,
        width: slot.width ?? 'full',
        node: (
          <div className="flex flex-col gap-1">
            <label className="text-xs font-medium text-foreground">
              {slot.label || def.name}
              {slot.state === 'required' ? <span className="ml-0.5 text-danger">*</span> : null}
            </label>
            <CustomFieldEditor
              definition={def}
              value={draft.customFields[def.id]}
              refs={draft.customFieldRefs}
              variant="form"
              autoFocus={false}
              commitOnChange
              onCommit={(val, refs) => {
                const next = { ...draft.customFields };
                if (val === null) delete next[def.id];
                else next[def.id] = val;
                patch({
                  customFields: next,
                  ...(refs && refs.length > 0
                    ? { customFieldRefs: [...draft.customFieldRefs, ...refs] }
                    : {}),
                });
              }}
            />
          </div>
        ),
      });
    }
    return items;
  }, [selectedType, definitions, draft.customFields, draft.customFieldRefs, patch]);

  const holder = users.find((u) => u.id === form.draft.holderUserId);

  return (
    <Dialog open={open} onOpenChange={(v) => (!v ? onClose() : undefined)}>
      <DialogContent
        className="flex max-w-xl flex-col md:h-[min(42rem,88vh)]"
        showCloseButton={false}
        onOpenAutoFocus={(e) => e.preventDefault()}
        onInteractOutside={(e) => e.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle>{booking ? t.editTitle : t.createTitle}</DialogTitle>
        </DialogHeader>

        <BookingFormFields
          form={form}
          holderLabel={holder?.displayName ?? form.me?.displayName ?? ''}
          formItems={formItems}
        />

        <DialogFooter>
          <Button type="button" variant="ghost" size="default" onClick={onClose}>
            {ui.common.cancel}
          </Button>
          <Button
            type="button"
            size="default"
            disabled={!form.canSubmit}
            onClick={() => void form.submit('fail')}
          >
            {booking ? t.submitSave : t.submitCreate}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
