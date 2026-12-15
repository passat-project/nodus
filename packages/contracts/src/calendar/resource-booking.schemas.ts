import { z } from 'zod';

import { filterTreeQueryParam } from '../lists/filter-query.schemas.js';

import { customFieldRefSchema } from '../custom-fields/custom-field-refs.js';
import {
  customFieldValueSchema,
  customFieldValuesInputSchema,
  customFieldValuesPatchSchema,
} from '../custom-fields/custom-field-values.js';
import { userRefSchema } from '../directory/user-ref.schema.js';
import { recurrenceRuleSchema } from './recurrence.js';

/** Лимиты бронирований ресурсов (#470, Р2–Р4). */
export const RESOURCE_BOOKING_LIMITS = {
  titleMax: 200,
  commentMax: 2000,
  decisionReasonMax: 500,
  maxWindowDays: 400,
} as const;

/** Жизненный цикл бронирования ресурса. */
export const resourceBookingStatusSchema = z.enum([
  'pending',
  'confirmed',
  'returned',
  'rejected',
  'cancelled',
]);
export type ResourceBookingStatus = z.infer<typeof resourceBookingStatusSchema>;

/** Область применения правки или отмены для повторяющейся брони. */
export const resourceBookingScopeSchema = z.enum(['this', 'following', 'all']);
export type ResourceBookingScope = z.infer<typeof resourceBookingScopeSchema>;

/** Способ выбора ресурса: конкретный ресурс или «Любой свободный» в типе. */
export const resourceBookingSelectionSchema = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('resource'), resourceId: z.uuid() }).strict(),
  z.object({ mode: z.literal('any_in_type'), typeId: z.uuid() }).strict(),
]);
export type ResourceBookingSelection = z.infer<typeof resourceBookingSelectionSchema>;

/** Запись о конфликте бронирования (с маскировкой `hideDetails` для посторонних). */
export const resourceBookingConflictSchema = z
  .object({
    bookingId: z.uuid(),
    resourceId: z.uuid(),
    resourceName: z.string(),
    startsAt: z.iso.datetime(),
    endsAt: z.iso.datetime().nullable(),
    status: resourceBookingStatusSchema,
    holderName: z.string().nullable(),
    title: z.string().nullable(),
    detailsHidden: z.boolean(),
  })
  .strict();
export type ResourceBookingConflict = z.infer<typeof resourceBookingConflictSchema>;

/** Предложенное свободное окно при конфликте бронирования. */
export const resourceBookingSuggestedSlotSchema = z
  .object({
    startsAt: z.iso.datetime(),
    endsAt: z.iso.datetime(),
    resourceId: z.uuid(),
    resourceName: z.string(),
  })
  .strict();
export type ResourceBookingSuggestedSlot = z.infer<typeof resourceBookingSuggestedSlotSchema>;

/** Короткая ссылка на связанную дочернюю бронь (например, бронь водителя). */
export const linkedChildBookingSummarySchema = z
  .object({
    id: z.uuid(),
    resourceId: z.uuid(),
    resourceName: z.string(),
    ownerUserId: z.uuid().nullable(),
    status: resourceBookingStatusSchema,
  })
  .strict();

/** Короткая ссылка на родительскую бронь (видна из карточки дочерней брони водителя). */
export const linkedParentBookingSummarySchema = z
  .object({
    id: z.uuid(),
    resourceId: z.uuid(),
    resourceName: z.string(),
    title: z.string().nullable(),
    detailsHidden: z.boolean(),
  })
  .strict();

/** Разрешённые для текущего пользователя действия над бронью. */
export const resourceBookingPermissionsSchema = z
  .object({
    canEdit: z.boolean(),
    canCancel: z.boolean(),
    canDecide: z.boolean(),
    canReturn: z.boolean(),
  })
  .strict();
export type ResourceBookingPermissions = z.infer<typeof resourceBookingPermissionsSchema>;

/** Полный DTO бронирования ресурса (лента Ганта и слайдер `CardKind = 'booking'`). */
export const resourceBookingSchema = z
  .object({
    id: z.uuid(),
    resourceId: z.uuid(),
    resourceName: z.string(),
    resourceTypeId: z.uuid(),
    resourceColor: z.string().nullable(),
    seriesId: z.uuid().nullable(),
    eventId: z.uuid().nullable(),
    linkedParentBookingId: z.uuid().nullable(),
    linkedChildBooking: linkedChildBookingSummarySchema.nullable(),
    linkedParentBooking: linkedParentBookingSummarySchema.nullable(),
    holderUserId: z.uuid(),
    holder: userRefSchema,
    createdById: z.uuid(),
    /** `null`, если `detailsHidden === true` (маскировка приватной брони). */
    title: z.string().nullable(),
    comment: z.string().nullable(),
    startsAt: z.iso.datetime(),
    endsAt: z.iso.datetime().nullable(),
    slotIndex: z.number().int().min(0),
    status: resourceBookingStatusSchema,
    hideDetails: z.boolean(),
    detailsHidden: z.boolean(),
    customFields: z.record(z.uuid(), customFieldValueSchema),
    customFieldRefs: z.array(customFieldRefSchema),
    decidedById: z.uuid().nullable(),
    decidedAt: z.iso.datetime().nullable(),
    decisionReason: z.string().nullable(),
    returnedAt: z.iso.datetime().nullable(),
    returnedById: z.uuid().nullable(),
    recurrence: recurrenceRuleSchema.nullable().optional(),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
    permissions: resourceBookingPermissionsSchema,
  })
  .strict();
export type ResourceBooking = z.infer<typeof resourceBookingSchema>;

/** Параметры запроса `GET /resources/bookings`. */
export const listResourceBookingsQuerySchema = z.object({
  from: z.iso.datetime(),
  to: z.iso.datetime(),
  typeId: z.uuid().optional(),
  resourceId: z.uuid().optional(),
  holderUserId: z.uuid().optional(),
  ownerUserId: z.uuid().optional(),
  includeCancelled: z
    .union([z.boolean(), z.enum(['true', 'false'])])
    .transform((v) => v === true || v === 'true')
    .optional(),
  /** Универсальное дерево условий фильтрации и/или сохранённый фильтр (#1319). */
  filterTree: filterTreeQueryParam.optional(),
  viewId: z.uuid().optional(),
});
export type ListResourceBookingsQuery = z.infer<typeof listResourceBookingsQuerySchema>;

/** Ответ списка бронирований (`GET /resources/bookings`). */
export const listResourceBookingsResponseSchema = z
  .object({
    items: z.array(resourceBookingSchema),
  })
  .strict();
export type ListResourceBookingsResponse = z.infer<typeof listResourceBookingsResponseSchema>;

/** Тело создания бронирования (`POST /resources/bookings`, §6). */
export const createResourceBookingBodySchema = z
  .object({
    selection: resourceBookingSelectionSchema,
    startsAt: z.iso.datetime(),
    endsAt: z.iso.datetime().nullable(),
    withLinked: z.boolean().optional(),
    linkedResourceId: z.uuid().nullable().optional(),
    holderUserId: z.uuid().optional(),
    title: z.string().trim().min(1).max(RESOURCE_BOOKING_LIMITS.titleMax),
    comment: z.string().trim().max(RESOURCE_BOOKING_LIMITS.commentMax).nullable().optional(),
    hideDetails: z.boolean().optional(),
    customFields: customFieldValuesInputSchema.optional(),
    recurrence: recurrenceRuleSchema.nullable().optional(),
    conflictPolicy: z.enum(['fail', 'skip']).optional(),
  })
  .strict()
  .superRefine((body, ctx) => {
    if (body.endsAt !== null && Date.parse(body.endsAt) <= Date.parse(body.startsAt)) {
      ctx.addIssue({
        code: 'custom',
        path: ['endsAt'],
        message: 'Дата окончания должна быть позже даты начала',
      });
    }
    if (body.endsAt === null && body.recurrence) {
      ctx.addIssue({
        code: 'custom',
        path: ['recurrence'],
        message: 'Бессрочную выдачу нельзя сделать повторяющейся',
      });
    }
    if (body.recurrence?.until && Date.parse(body.recurrence.until) < Date.parse(body.startsAt)) {
      ctx.addIssue({
        code: 'custom',
        path: ['recurrence', 'until'],
        message: 'Дата окончания повторения не может быть раньше начала бронирования',
      });
    }
  });
export type CreateResourceBookingBody = z.infer<typeof createResourceBookingBodySchema>;

/** Ответ создания бронирования или серии (`POST /resources/bookings`). */
export const createResourceBookingResponseSchema = z
  .object({
    booking: resourceBookingSchema,
    createdCount: z.number().int().min(1),
    skippedDates: z.array(z.iso.datetime()),
  })
  .strict();
export type CreateResourceBookingResponse = z.infer<typeof createResourceBookingResponseSchema>;

/** Тело редактирования бронирования (`PATCH /resources/bookings/:id`, §6). */
export const updateResourceBookingBodySchema = z
  .object({
    scope: resourceBookingScopeSchema.optional(),
    resourceId: z.uuid().optional(),
    startsAt: z.iso.datetime().optional(),
    endsAt: z.iso.datetime().nullable().optional(),
    withLinked: z.boolean().optional(),
    linkedResourceId: z.uuid().nullable().optional(),
    title: z.string().trim().min(1).max(RESOURCE_BOOKING_LIMITS.titleMax).optional(),
    comment: z.string().trim().max(RESOURCE_BOOKING_LIMITS.commentMax).nullable().optional(),
    hideDetails: z.boolean().optional(),
    customFields: customFieldValuesPatchSchema.optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: 'empty update' });
export type UpdateResourceBookingBody = z.infer<typeof updateResourceBookingBodySchema>;

/** Тело согласования или отклонения заявки (`POST /resources/bookings/:id/decide`). */
export const decideResourceBookingBodySchema = z
  .object({
    decision: z.enum(['approve', 'reject']),
    reason: z.string().trim().max(RESOURCE_BOOKING_LIMITS.decisionReasonMax).nullable().optional(),
  })
  .strict();
export type DecideResourceBookingBody = z.infer<typeof decideResourceBookingBodySchema>;

/** Тело отмены бронирования (`POST /resources/bookings/:id/cancel`). */
export const cancelResourceBookingBodySchema = z
  .object({
    scope: resourceBookingScopeSchema.optional(),
    reason: z.string().trim().max(RESOURCE_BOOKING_LIMITS.decisionReasonMax).nullable().optional(),
  })
  .strict();
export type CancelResourceBookingBody = z.infer<typeof cancelResourceBookingBodySchema>;

/** Тело проверки доступности ресурса (`POST /resources/availability`, §6). */
export const resourceAvailabilityBodySchema = z
  .object({
    selection: resourceBookingSelectionSchema,
    startsAt: z.iso.datetime(),
    endsAt: z.iso.datetime().nullable(),
    withLinked: z.boolean().optional(),
    linkedResourceId: z.uuid().nullable().optional(),
    excludeBookingId: z.uuid().optional(),
  })
  .strict();
export type ResourceAvailabilityBody = z.infer<typeof resourceAvailabilityBodySchema>;

/** Ответ проверки доступности (`POST /resources/availability`). */
export const resourceAvailabilityResponseSchema = z
  .object({
    available: z.boolean(),
    selectedResourceId: z.uuid().nullable(),
    selectedLinkedResourceId: z.uuid().nullable(),
    conflicts: z.array(resourceBookingConflictSchema),
    suggestedSlots: z.array(resourceBookingSuggestedSlotSchema),
  })
  .strict();
export type ResourceAvailabilityResponse = z.infer<typeof resourceAvailabilityResponseSchema>;
