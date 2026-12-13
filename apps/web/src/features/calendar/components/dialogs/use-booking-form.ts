import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ErrorCode,
  Permission,
  ui,
  type Resource,
  type ResourceBooking,
  type ResourceBookingConflict,
  type ResourceBookingSuggestedSlot,
  type ResourceType,
} from '@nodus/contracts';
import { toast } from 'sonner';

import { ApiError } from '../../../../shared/api-client.js';
import { useAuthStore } from '../../../../shared/auth-store.js';
import {
  useCheckResourceAvailability,
  useCreateResourceBooking,
  useUpdateResourceBooking,
} from '../../../../shared/calendar/calendar-api.js';
import {
  ANY_IN_TYPE_PREFIX,
  LINKED_ANY,
  RECURRENCE_NONE,
  buildInitialDraft,
  type BookingDialogPrefill,
  type BookingFormDraft,
} from './booking-form-draft.js';

export {
  ANY_IN_TYPE_PREFIX,
  LINKED_ANY,
  RECURRENCE_NONE,
  type BookingDialogPrefill,
  type BookingFormDraft,
} from './booking-form-draft.js';

/** Состояние и логика формы бронирования ресурса (проверка доступности, отправка, конфликты). */
export function useBookingForm({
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
  const me = useAuthStore((s) => s.user);
  const meId = me?.id ?? '';
  const canManageAll =
    me?.permissions.includes(Permission.CALENDAR_MANAGE_ALL) ||
    me?.permissions.includes(Permission.CORE_ADMIN) ||
    false;
  const createBooking = useCreateResourceBooking();
  const updateBooking = useUpdateResourceBooking();
  const { mutate: runCheckAvail } = useCheckResourceAvailability();

  const bookableTypes = useMemo(
    () => types.filter((item) => item.archivedAt === null && item.viewer.canBook),
    [types],
  );
  const availableResources = useMemo(
    () =>
      resources.filter(
        (r) => r.status === 'available' && bookableTypes.some((type) => type.id === r.typeId),
      ),
    [resources, bookableTypes],
  );
  const availableRef = useRef(availableResources);
  availableRef.current = availableResources;

  const [draft, setDraft] = useState<BookingFormDraft>(() =>
    buildInitialDraft(booking, prefill, availableResources, meId),
  );
  const [conflicts, setConflicts] = useState<ResourceBookingConflict[]>([]);
  const [suggestedSlots, setSuggestedSlots] = useState<ResourceBookingSuggestedSlot[]>([]);

  /** Частичное обновление черновика формы. */
  const patch = useCallback(
    (next: Partial<BookingFormDraft>) => setDraft((prev) => ({ ...prev, ...next })),
    [],
  );

  useEffect(() => {
    if (!open) return;
    setConflicts([]);
    setSuggestedSlots([]);
    setDraft(buildInitialDraft(booking, prefill, availableRef.current, meId));
  }, [open, booking, prefill, meId]);

  const selectedType = useMemo(() => {
    if (draft.selectionKey.startsWith(ANY_IN_TYPE_PREFIX)) {
      return (
        types.find((item) => item.id === draft.selectionKey.slice(ANY_IN_TYPE_PREFIX.length)) ??
        null
      );
    }
    const res = resources.find((r) => r.id === draft.selectionKey);
    return types.find((item) => item.id === res?.typeId) ?? null;
  }, [draft.selectionKey, resources, types]);

  const linkedType = useMemo(
    () =>
      selectedType?.linkedResourceTypeId
        ? (types.find((item) => item.id === selectedType.linkedResourceTypeId) ?? null)
        : null,
    [selectedType, types],
  );
  const linkedResources = useMemo(
    () =>
      linkedType
        ? resources.filter((r) => r.typeId === linkedType.id && r.status === 'available')
        : [],
    [linkedType, resources],
  );

  const canPickHolder = canManageAll || Boolean(selectedType?.viewer.canManageResources);
  const effectiveOpenEnded = Boolean(selectedType?.allowOpenEnded) && draft.openEnded;
  const effectiveWithLinked =
    Boolean(linkedType) && (!selectedType?.linkedResourceOptional || draft.withLinked);
  const selectionObj = useMemo(
    () =>
      draft.selectionKey.startsWith(ANY_IN_TYPE_PREFIX)
        ? {
            mode: 'any_in_type' as const,
            typeId: draft.selectionKey.slice(ANY_IN_TYPE_PREFIX.length),
          }
        : { mode: 'resource' as const, resourceId: draft.selectionKey },
    [draft.selectionKey],
  );

  const excludeBookingId = booking?.id;
  useEffect(() => {
    if (!open || !draft.selectionKey || !draft.startsAt) return;
    if (!effectiveOpenEnded && (!draft.endsAt || draft.endsAt <= draft.startsAt)) return;
    const timer = window.setTimeout(() => {
      runCheckAvail(
        {
          selection: selectionObj,
          startsAt: draft.startsAt!.toISOString(),
          endsAt: effectiveOpenEnded ? null : draft.endsAt!.toISOString(),
          withLinked: effectiveWithLinked,
          linkedResourceId:
            effectiveWithLinked && draft.linkedResourceId !== LINKED_ANY
              ? draft.linkedResourceId
              : null,
          ...(excludeBookingId ? { excludeBookingId } : {}),
        },
        {
          onSuccess: (res) => {
            setConflicts(res.available ? [] : res.conflicts);
            setSuggestedSlots(res.available ? [] : res.suggestedSlots);
          },
        },
      );
    }, 250);
    return () => window.clearTimeout(timer);
  }, [
    open,
    draft.selectionKey,
    draft.startsAt,
    draft.endsAt,
    effectiveOpenEnded,
    effectiveWithLinked,
    draft.linkedResourceId,
    selectionObj,
    excludeBookingId,
    runCheckAvail,
  ]);

  /** Отправка формы создания или редактирования бронирования. */
  const submit = async (conflictPolicy: 'fail' | 'skip' = 'fail') => {
    if (!draft.startsAt || !draft.selectionKey || !draft.title.trim()) return;
    if (!effectiveOpenEnded && (!draft.endsAt || draft.endsAt <= draft.startsAt)) return;
    const linkedId =
      effectiveWithLinked && draft.linkedResourceId !== LINKED_ANY ? draft.linkedResourceId : null;
    try {
      if (booking) {
        await updateBooking.mutateAsync({
          id: booking.id,
          patch: {
            resourceId: selectionObj.mode === 'resource' ? selectionObj.resourceId : undefined,
            startsAt: draft.startsAt.toISOString(),
            endsAt: effectiveOpenEnded ? null : draft.endsAt!.toISOString(),
            withLinked: effectiveWithLinked,
            linkedResourceId: linkedId,
            title: draft.title.trim(),
            comment: draft.comment.trim() || null,
            hideDetails: draft.hideDetails,
            customFields: draft.customFields,
          },
        });
        toast.success(t.updatedSuccess);
      } else {
        const res = await createBooking.mutateAsync({
          selection: selectionObj,
          startsAt: draft.startsAt.toISOString(),
          endsAt: effectiveOpenEnded ? null : draft.endsAt!.toISOString(),
          withLinked: effectiveWithLinked,
          linkedResourceId: linkedId,
          ...(canPickHolder && draft.holderUserId && draft.holderUserId !== meId
            ? { holderUserId: draft.holderUserId }
            : {}),
          title: draft.title.trim(),
          comment: draft.comment.trim() || null,
          hideDetails: draft.hideDetails,
          customFields: draft.customFields,
          recurrence:
            !effectiveOpenEnded && draft.recurrenceFreq !== RECURRENCE_NONE
              ? {
                  frequency: draft.recurrenceFreq,
                  interval: 1,
                  until: draft.recurrenceUntil ? draft.recurrenceUntil.toISOString() : null,
                }
              : null,
          conflictPolicy,
        });
        toast.success(
          res.createdCount > 1 || res.skippedDates.length > 0
            ? t.createdSeriesSuccess(res.createdCount, res.skippedDates.length)
            : t.createdSuccess,
        );
      }
      onClose();
    } catch (err) {
      if (err instanceof ApiError && err.code === ErrorCode.RESOURCE_BOOKING_CONFLICT) {
        const d = err.details as
          | {
              conflicts?: ResourceBookingConflict[];
              suggestedSlots?: ResourceBookingSuggestedSlot[];
            }
          | undefined;
        setConflicts(d?.conflicts ?? []);
        setSuggestedSlots(d?.suggestedSlots ?? []);
        return;
      }
      toast.error(err instanceof ApiError ? err.message : ui.common.saveError);
    }
  };

  /** Подстановка предложенного свободного слота из баннера конфликта. */
  const pickSlot = (slot: ResourceBookingSuggestedSlot) => {
    patch({
      selectionKey: slot.resourceId,
      startsAt: new Date(slot.startsAt),
      endsAt: new Date(slot.endsAt),
    });
    setConflicts([]);
  };

  const canSubmit =
    Boolean(draft.selectionKey && draft.startsAt && draft.title.trim()) &&
    (effectiveOpenEnded ||
      Boolean(draft.endsAt && draft.startsAt && draft.endsAt > draft.startsAt)) &&
    !createBooking.isPending &&
    !updateBooking.isPending;

  return {
    me,
    isEdit: Boolean(booking),
    bookableTypes,
    availableResources,
    selectedType,
    linkedType,
    linkedResources,
    draft,
    patch,
    canPickHolder,
    effectiveOpenEnded,
    effectiveWithLinked,
    conflicts,
    suggestedSlots,
    canSubmit,
    pickSlot,
    submit,
  };
}

/** Тип возвращаемого объекта хука `useBookingForm`. */
export type BookingFormController = ReturnType<typeof useBookingForm>;
