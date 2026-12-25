import { z } from 'zod';

import { resourceBookingStatusSchema } from '../calendar/resource-booking.schemas.js';

/**
 * Каталог доменных событий подсистемы ресурсов (#470, Р8, I9).
 * В outbox payload передаются поля для построения уведомлений внутри API,
 * а `apps/gateway/src/route-envelope.ts` перед отправкой в WS применяет
 * строгий whitelist (`{ typeId, change }` / `{ resourceId, typeId, change }` /
 * `{ bookingId, resourceId, typeId }`) — без утечки `hideDetails`.
 */
export const RESOURCE_EVENTS = {
  TYPE_CHANGED: 'resource.type_changed',
  CHANGED: 'resource.changed',
  BOOKING_CREATED: 'resource.booking_created',
  BOOKING_UPDATED: 'resource.booking_updated',
  BOOKING_STATUS_CHANGED: 'resource.booking_status_changed',
  BOOKING_CANCELLED: 'resource.booking_cancelled',
  BOOKING_RETURN_DUE: 'resource.booking_return_due',
} as const;

export type ResourceEventType = (typeof RESOURCE_EVENTS)[keyof typeof RESOURCE_EVENTS];

/** Список всех событий ресурсов, подписываемых WS-клиентом для live-инвалидации. */
export const RESOURCE_BROADCAST_EVENTS: readonly ResourceEventType[] = [
  RESOURCE_EVENTS.TYPE_CHANGED,
  RESOURCE_EVENTS.CHANGED,
  RESOURCE_EVENTS.BOOKING_CREATED,
  RESOURCE_EVENTS.BOOKING_UPDATED,
  RESOURCE_EVENTS.BOOKING_STATUS_CHANGED,
  RESOURCE_EVENTS.BOOKING_CANCELLED,
];

/** Payload каталожного изменения типа ресурса. */
export const resourceTypeChangedEventPayloadSchema = z
  .object({
    typeId: z.uuid(),
    change: z.enum(['created', 'updated', 'archived', 'restored']),
  })
  .strict();
export type ResourceTypeChangedEventPayload = z.infer<typeof resourceTypeChangedEventPayloadSchema>;

/** Payload каталожного изменения конкретного ресурса. */
export const resourceChangedEventPayloadSchema = z
  .object({
    resourceId: z.uuid(),
    typeId: z.uuid(),
    change: z.enum(['created', 'updated', 'archived']),
  })
  .strict();
export type ResourceChangedEventPayload = z.infer<typeof resourceChangedEventPayloadSchema>;

/** Outbox-payload событий бронирования ресурса (потребитель — `notifications`). */
export const resourceBookingEventPayloadSchema = z
  .object({
    bookingId: z.uuid(),
    seriesId: z.uuid().nullable().optional(),
    occurrencesCount: z.number().int().min(1).optional(),
    resourceId: z.uuid(),
    resourceName: z.string(),
    typeId: z.uuid(),
    holderUserId: z.uuid(),
    createdById: z.uuid(),
    resourceOwnerId: z.uuid().nullable().optional(),
    linkedResourceOwnerId: z.uuid().nullable().optional(),
    /** Владельцы связанных ресурсов, снятые или заменённые при редактировании брони. */
    removedLinkedResourceOwnerIds: z.array(z.uuid()).optional(),
    /** Получатели согласования, вычисленные модулем `calendar` по контурам с `requiresApproval`. */
    approvalManagerUserIds: z.array(z.uuid()).optional(),
    /** Признак повторного перевода в `pending` при `PATCH` (требует уведомления согласующим). */
    approvalRequested: z.boolean().optional(),
    title: z.string().nullable().optional(),
    startsAt: z.iso.datetime(),
    endsAt: z.iso.datetime().nullable(),
    status: resourceBookingStatusSchema,
    fromStatus: resourceBookingStatusSchema.optional(),
    toStatus: resourceBookingStatusSchema.optional(),
    decidedById: z.uuid().nullable().optional(),
    reason: z.string().nullable().optional(),
    cancelledById: z.uuid().nullable().optional(),
    hideDetails: z.boolean(),
  })
  .strict();
export type ResourceBookingEventPayload = z.infer<typeof resourceBookingEventPayloadSchema>;

/** Персональное напоминание держателю, не событие инвалидации Ганта. */
export const resourceReturnDuePayloadSchema = z
  .object({
    bookingId: z.uuid(),
    resourceId: z.uuid(),
    resourceName: z.string(),
    holderUserId: z.uuid(),
    endsAt: z.iso.datetime(),
  })
  .strict();
export type ResourceReturnDuePayload = z.infer<typeof resourceReturnDuePayloadSchema>;
