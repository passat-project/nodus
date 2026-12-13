import {
  isFieldFormSlot,
  type CreateResourceBookingBody,
  type CustomFieldRef,
  type CustomFieldValue,
  type RecurrenceFrequency,
  type Resource,
  type ResourceBooking,
  type ResourceType,
  type UpdateResourceBookingBody,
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

/** Возвращает ID типа ресурса для заданного `selectionKey`. */
export function resolveTypeIdForSelection(
  selectionKey: string,
  resources: readonly Resource[],
): string | null {
  if (selectionKey.startsWith(ANY_IN_TYPE_PREFIX)) {
    return selectionKey.slice(ANY_IN_TYPE_PREFIX.length);
  }
  return resources.find((r) => r.id === selectionKey)?.typeId ?? null;
}

/** Преобразует строковый `selectionKey` в контрактный объект `selection`. */
export function selectionFromKey(selectionKey: string) {
  return selectionKey.startsWith(ANY_IN_TYPE_PREFIX)
    ? { mode: 'any_in_type' as const, typeId: selectionKey.slice(ANY_IN_TYPE_PREFIX.length) }
    : { mode: 'resource' as const, resourceId: selectionKey };
}

/** Сортирует доступные для бронирования типы: системная группа «Переговорные» всегда первая. */
export function sortBookableTypes(types: readonly ResourceType[]): ResourceType[] {
  return types
    .filter((item) => item.archivedAt === null && item.viewer.canBook)
    .sort((a, b) => {
      if (a.code === 'meeting_rooms' && b.code !== 'meeting_rooms') return -1;
      if (b.code === 'meeting_rooms' && a.code !== 'meeting_rooms') return 1;
      return a.sortOrder - b.sortOrder || a.name.localeCompare(b.name, 'ru');
    });
}

/** Сортирует доступные ресурсы строго по порядку типов (`meeting_rooms` первым), затем по `sortOrder` и имени. */
export function sortAvailableResources(
  resources: readonly Resource[],
  bookableTypes: readonly ResourceType[],
): Resource[] {
  const typeOrder = new Map(bookableTypes.map((type, idx) => [type.id, idx]));
  return resources
    .filter((r) => r.status === 'available' && typeOrder.has(r.typeId))
    .sort((a, b) => {
      const orderDiff = (typeOrder.get(a.typeId) ?? 999) - (typeOrder.get(b.typeId) ?? 999);
      return orderDiff !== 0
        ? orderDiff
        : a.sortOrder - b.sortOrder || a.name.localeCompare(b.name, 'ru');
    });
}

/** Запасная опция ресурса для `Select` при редактировании брони (если ресурс на ТО или без `canBook`). */
export function resolveBookingFallbackOption(
  booking: ResourceBooking | null,
  availableResources: readonly Resource[],
) {
  if (!booking || availableResources.some((r) => r.id === booking.resourceId)) return null;
  return { id: booking.resourceId, typeId: booking.resourceTypeId, name: booking.resourceName };
}

/** Оставляет в кастомных атрибутах только слоты текущего типа ресурса (защита от 422 при смене типа). */
export function filterCustomFieldsForType(
  values: Readonly<Record<string, CustomFieldValue>>,
  selectedType: ResourceType | null,
): Record<string, CustomFieldValue> {
  const allowed = new Set(
    (selectedType?.form.fields ?? []).filter(isFieldFormSlot).map((s) => s.fieldId),
  );
  const out: Record<string, CustomFieldValue> = {};
  for (const [fid, val] of Object.entries(values)) {
    if (allowed.has(fid)) out[fid] = val;
  }
  return out;
}

/** Собирает патч кастомных атрибутов для `PATCH`: очищенные ключи передаются явно как `null`. */
export function buildCustomFieldsPatch(
  booking: ResourceBooking,
  draftValues: Readonly<Record<string, CustomFieldValue>>,
  selectedType: ResourceType | null,
): Record<string, CustomFieldValue | null> {
  const filtered = filterCustomFieldsForType(draftValues, selectedType);
  const allowed = new Set(
    (selectedType?.form.fields ?? []).filter(isFieldFormSlot).map((s) => s.fieldId),
  );
  const patch: Record<string, CustomFieldValue | null> = { ...filtered };
  for (const oldKey of Object.keys(booking.customFields)) {
    if (allowed.has(oldKey) && !(oldKey in filtered)) patch[oldKey] = null;
  }
  return patch;
}

/** Собирает тело `POST /resources/bookings` из черновика формы. */
export function buildCreateBookingPayload(input: {
  draft: BookingFormDraft;
  selection: CreateResourceBookingBody['selection'];
  selectedType: ResourceType | null;
  effectiveOpenEnded: boolean;
  effectiveWithLinked: boolean;
  canPickHolder: boolean;
  meId: string;
  conflictPolicy: 'fail' | 'skip';
}): CreateResourceBookingBody {
  const { draft, selection, selectedType, effectiveOpenEnded, effectiveWithLinked } = input;
  const linkedId =
    effectiveWithLinked && draft.linkedResourceId !== LINKED_ANY ? draft.linkedResourceId : null;
  return {
    selection,
    startsAt: draft.startsAt!.toISOString(),
    endsAt: effectiveOpenEnded ? null : draft.endsAt!.toISOString(),
    withLinked: effectiveWithLinked,
    linkedResourceId: linkedId,
    ...(input.canPickHolder && draft.holderUserId && draft.holderUserId !== input.meId
      ? { holderUserId: draft.holderUserId }
      : {}),
    title: draft.title.trim(),
    comment: draft.comment.trim() || null,
    hideDetails: draft.hideDetails,
    customFields: filterCustomFieldsForType(draft.customFields, selectedType),
    recurrence:
      !effectiveOpenEnded && draft.recurrenceFreq !== RECURRENCE_NONE
        ? {
            frequency: draft.recurrenceFreq,
            interval: 1,
            until: draft.recurrenceUntil ? draft.recurrenceUntil.toISOString() : null,
          }
        : null,
    conflictPolicy: input.conflictPolicy,
  };
}

/** Собирает тело `PATCH /resources/bookings/:id` из черновика формы. */
export function buildUpdateBookingPayload(input: {
  booking: ResourceBooking;
  draft: BookingFormDraft;
  selection: CreateResourceBookingBody['selection'];
  selectedType: ResourceType | null;
  hasLinkedType: boolean;
  effectiveOpenEnded: boolean;
  effectiveWithLinked: boolean;
}): UpdateResourceBookingBody {
  const {
    booking,
    draft,
    selection,
    selectedType,
    hasLinkedType,
    effectiveOpenEnded,
    effectiveWithLinked,
  } = input;
  const linkedId =
    effectiveWithLinked && draft.linkedResourceId !== LINKED_ANY ? draft.linkedResourceId : null;
  return {
    resourceId: selection.mode === 'resource' ? selection.resourceId : undefined,
    startsAt: draft.startsAt!.toISOString(),
    endsAt: effectiveOpenEnded ? null : draft.endsAt!.toISOString(),
    ...(hasLinkedType ? { withLinked: effectiveWithLinked, linkedResourceId: linkedId } : {}),
    title: draft.title.trim(),
    comment: draft.comment.trim() || null,
    hideDetails: draft.hideDetails,
    customFields: buildCustomFieldsPatch(booking, draft.customFields, selectedType),
  };
}
