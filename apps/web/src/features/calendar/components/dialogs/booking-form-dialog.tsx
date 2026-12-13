import { useMemo } from 'react';
import { ui, type Resource, type ResourceBooking, type ResourceType } from '@nodus/contracts';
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
import { BookingFormFields } from './booking-form-fields.js';
import { resourceFormItems } from './resource-form-items.js';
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

  const formItems = useMemo(
    () =>
      resourceFormItems(
        selectedType,
        definitions,
        draft.customFields,
        draft.customFieldRefs,
        (customFields, customFieldRefs) => patch({ customFields, customFieldRefs }),
      ),
    [selectedType, definitions, draft.customFields, draft.customFieldRefs, patch],
  );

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
