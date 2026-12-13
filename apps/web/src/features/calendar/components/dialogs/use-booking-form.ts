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
  LINKED_ANY,
  buildCreateBookingPayload,
  buildInitialDraft,
  buildUpdateBookingPayload,
  resolveBookingFallbackOption,
  resolveTypeIdForSelection,
  selectionFromKey,
  sortAvailableResources,
  sortBookableTypes,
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
  const canManageAll = me?.permissions.includes(Permission.CALENDAR_MANAGE_ALL) ?? false;
  const createBooking = useCreateResourceBooking();
  const updateBooking = useUpdateResourceBooking();
  const { mutate: runCheckAvail } = useCheckResourceAvailability();

  // Системная группа «Переговорные» всегда первая, поэтому по умолчанию выбирается первая переговорная.
  const bookableTypes = useMemo(() => sortBookableTypes(types), [types]);
  const availableResources = useMemo(
    () => sortAvailableResources(resources, bookableTypes),
    [resources, bookableTypes],
  );
  const availableRef = useRef(availableResources);
  availableRef.current = availableResources;
  const bookingRef = useRef(booking);
  bookingRef.current = booking;
  const prefillRef = useRef(prefill);
  prefillRef.current = prefill;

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

  // Сбрасываем черновик ТОЛЬКО при открытии диалога или смене `booking?.id` (защита от сброса при refetch/WS).
  const prevOpenRef = useRef(false);
  const prevBookingIdRef = useRef<string | null>(null);
  const bookingId = booking?.id ?? null;
  useEffect(() => {
    if (!open) {
      prevOpenRef.current = false;
      return;
    }
    const justOpened = !prevOpenRef.current;
    const bookingChanged = prevBookingIdRef.current !== bookingId;
    if (justOpened || bookingChanged) {
      prevOpenRef.current = true;
      prevBookingIdRef.current = bookingId;
      setConflicts([]);
      setSuggestedSlots([]);
      setDraft(
        buildInitialDraft(bookingRef.current, prefillRef.current, availableRef.current, meId),
      );
    }
  }, [open, bookingId, meId]);

  const selectedType = useMemo(() => {
    const typeId = resolveTypeIdForSelection(draft.selectionKey, resources);
    return typeId ? (types.find((item) => item.id === typeId) ?? null) : null;
  }, [draft.selectionKey, resources, types]);

  /** Смена ресурса/типа с очисткой несовместимых кастомных атрибутов и связанного ресурса. */
  const selectResource = useCallback(
    (nextKey: string) => {
      setDraft((prev) => {
        const prevTypeId = resolveTypeIdForSelection(prev.selectionKey, resources);
        const nextTypeId = resolveTypeIdForSelection(nextKey, resources);
        if (prevTypeId === nextTypeId) return { ...prev, selectionKey: nextKey };
        const prevType = types.find((item) => item.id === prevTypeId);
        const nextType = types.find((item) => item.id === nextTypeId);
        const linkedChanged = prevType?.linkedResourceTypeId !== nextType?.linkedResourceTypeId;
        return {
          ...prev,
          selectionKey: nextKey,
          customFields: {},
          customFieldRefs: [],
          ...(linkedChanged ? { linkedResourceId: LINKED_ANY } : {}),
        };
      });
    },
    [resources, types],
  );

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
  const selectionObj = useMemo(() => selectionFromKey(draft.selectionKey), [draft.selectionKey]);

  // Счётчик поколений защищает от гонки запоздавших ответов `POST /resources/availability`.
  const availSeqRef = useRef(0);
  const excludeBookingId = booking?.id;
  useEffect(() => {
    availSeqRef.current += 1;
    const seq = availSeqRef.current;
    if (!open || !draft.selectionKey || !draft.startsAt) {
      setConflicts([]);
      setSuggestedSlots([]);
      return;
    }
    if (!effectiveOpenEnded && (!draft.endsAt || draft.endsAt <= draft.startsAt)) {
      setConflicts([]);
      setSuggestedSlots([]);
      return;
    }
    let cancelled = false;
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
            if (cancelled || seq !== availSeqRef.current) return;
            setConflicts(res.available ? [] : res.conflicts);
            setSuggestedSlots(res.available ? [] : res.suggestedSlots);
          },
        },
      );
    }, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    open,
    draft.selectionKey,
    draft.startsAt,
    draft.endsAt,
    effectiveOpenEnded,
    effectiveWithLinked,
    draft.linkedResourceId,
    draft.recurrenceFreq,
    draft.recurrenceUntil,
    selectionObj,
    excludeBookingId,
    runCheckAvail,
  ]);

  const isSubmitting = createBooking.isPending || updateBooking.isPending;

  /** Отправка формы создания или редактирования бронирования. */
  const submit = async (conflictPolicy: 'fail' | 'skip' = 'fail') => {
    if (isSubmitting || !draft.startsAt || !draft.selectionKey || !draft.title.trim()) return;
    if (!effectiveOpenEnded && (!draft.endsAt || draft.endsAt <= draft.startsAt)) return;
    // Инвалидируем запоздавшие ответы живой проверки доступности, чтобы они не стёрли 409-баннер серии.
    availSeqRef.current += 1;
    try {
      if (booking) {
        const patch = buildUpdateBookingPayload({
          booking,
          draft,
          selection: selectionObj,
          selectedType,
          hasLinkedType: Boolean(linkedType),
          effectiveOpenEnded,
          effectiveWithLinked,
        });
        await updateBooking.mutateAsync({ id: booking.id, patch });
        toast.success(t.updatedSuccess);
      } else {
        const res = await createBooking.mutateAsync(
          buildCreateBookingPayload({
            draft,
            selection: selectionObj,
            selectedType,
            effectiveOpenEnded,
            effectiveWithLinked,
            canPickHolder,
            meId,
            conflictPolicy,
          }),
        );
        toast.success(
          res.createdCount > 1 || res.skippedDates.length > 0
            ? t.createdSeriesSuccess(res.createdCount, res.skippedDates.length)
            : t.createdSuccess,
        );
      }
      onClose();
    } catch (err) {
      if (err instanceof ApiError && err.code === ErrorCode.RESOURCE_BOOKING_CONFLICT) {
        availSeqRef.current += 1;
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
    selectResource(slot.resourceId);
    patch({ startsAt: new Date(slot.startsAt), endsAt: new Date(slot.endsAt) });
    setConflicts([]);
  };

  const canSubmit =
    Boolean(draft.selectionKey && draft.startsAt && draft.title.trim()) &&
    (effectiveOpenEnded ||
      Boolean(draft.endsAt && draft.startsAt && draft.endsAt > draft.startsAt)) &&
    !isSubmitting;

  const bookingResourceOption = useMemo(
    () => resolveBookingFallbackOption(booking, availableResources),
    [booking, availableResources],
  );

  return {
    me,
    isEdit: Boolean(booking),
    bookingTypeId: booking?.resourceTypeId ?? null,
    bookingResourceOption,
    isSubmitting,
    bookableTypes,
    availableResources,
    selectedType,
    linkedType,
    linkedResources,
    draft,
    patch,
    selectResource,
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
