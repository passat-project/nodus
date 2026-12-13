import type {
  CustomFieldRef,
  CustomFieldValue,
  RecurrenceFrequency,
  Resource,
  ResourceBooking,
} from '@nodus/contracts';

/** Префикс выбора «Любой свободный» в типе ресурса. */
export const ANY_IN_TYPE_PREFIX = 'any:';
/** Значение Select для отсутствия повтора. */
export const RECURRENCE_NONE = 'none';
/** Значение Select для выбора любого свободного связанного ресурса. */
export const LINKED_ANY = '__any__';

/** Предзаполнение формы создания бронирования (например, из протяжки на Ганте). */
export interface BookingDialogPrefill {
  resourceId?: string;
  typeId?: string;
  startsAt?: string;
  endsAt?: string | null;
}

/** Черновик полей формы бронирования. */
export interface BookingFormDraft {
  selectionKey: string;
  startsAt: Date | null;
  endsAt: Date | null;
  openEnded: boolean;
  recurrenceFreq: RecurrenceFrequency | 'none';
  recurrenceUntil: Date | null;
  withLinked: boolean;
  linkedResourceId: string;
  holderUserId: string;
  title: string;
  comment: string;
  hideDetails: boolean;
  customFields: Record<string, CustomFieldValue>;
  customFieldRefs: CustomFieldRef[];
}

/** Округляет текущее время вверх до ближайших 30 минут. */
export function defaultStartDate(): Date {
  const d = new Date();
  d.setSeconds(0, 0);
  d.setMinutes(d.getMinutes() < 30 ? 30 : 60);
  return d;
}

/** Формирует начальный черновик формы из существующей брони или prefill. */
export function buildInitialDraft(
  booking: ResourceBooking | null,
  prefill: BookingDialogPrefill | null | undefined,
  availableResources: readonly Resource[],
  meId: string,
): BookingFormDraft {
  if (booking) {
    return {
      selectionKey: booking.resourceId,
      startsAt: new Date(booking.startsAt),
      endsAt: booking.endsAt ? new Date(booking.endsAt) : null,
      openEnded: booking.endsAt === null,
      recurrenceFreq: RECURRENCE_NONE,
      recurrenceUntil: null,
      withLinked: Boolean(booking.linkedChildBooking),
      linkedResourceId: booking.linkedChildBooking?.resourceId ?? LINKED_ANY,
      holderUserId: booking.holderUserId,
      title: booking.title ?? '',
      comment: booking.comment ?? '',
      hideDetails: booking.hideDetails,
      customFields: { ...booking.customFields },
      customFieldRefs: [...booking.customFieldRefs],
    };
  }
  const start = prefill?.startsAt ? new Date(prefill.startsAt) : defaultStartDate();
  const end =
    prefill?.endsAt === null
      ? null
      : prefill?.endsAt
        ? new Date(prefill.endsAt)
        : new Date(start.getTime() + 3_600_000);
  const defaultResId =
    prefill?.resourceId ??
    (prefill?.typeId
      ? availableResources.find((r) => r.typeId === prefill.typeId)?.id
      : availableResources[0]?.id) ??
    '';
  return {
    selectionKey: defaultResId,
    startsAt: start,
    endsAt: end ?? new Date(start.getTime() + 3_600_000),
    openEnded: prefill?.endsAt === null,
    recurrenceFreq: RECURRENCE_NONE,
    recurrenceUntil: null,
    withLinked: true,
    linkedResourceId: LINKED_ANY,
    holderUserId: meId,
    title: '',
    comment: '',
    hideDetails: false,
    customFields: {},
    customFieldRefs: [],
  };
}
