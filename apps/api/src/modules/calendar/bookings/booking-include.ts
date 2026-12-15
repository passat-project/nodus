import type { Prisma } from '../../../generated/prisma/client.js';

/** Стандартный `include` для загрузки брони с ресурсом, типом, серией и связанными бронями (#470). */
export const BOOKING_INCLUDE = {
  resource: {
    select: {
      id: true,
      name: true,
      typeId: true,
      color: true,
      ownerUserId: true,
      status: true,
      type: {
        select: {
          id: true,
          accessJson: true,
          color: true,
          formJson: true,
          requiresApproval: true,
          allowOpenEnded: true,
          linkedResourceTypeId: true,
          linkedResourceOptional: true,
          archivedAt: true,
        },
      },
    },
  },
  series: { select: { id: true, recurrenceJson: true } },
  linkedParentBooking: {
    select: {
      id: true,
      resourceId: true,
      title: true,
      hideDetails: true,
      holderUserId: true,
      createdById: true,
      resource: {
        select: {
          name: true,
          ownerUserId: true,
          type: { select: { accessJson: true } },
        },
      },
    },
  },
  linkedChildBookings: {
    orderBy: [{ createdAt: 'desc' as const }],
    take: 5,
    select: {
      id: true,
      resourceId: true,
      status: true,
      resource: {
        select: {
          name: true,
          ownerUserId: true,
          type: { select: { accessJson: true, requiresApproval: true } },
        },
      },
    },
  },
} satisfies Prisma.ResourceBookingInclude;

/** Полная запись бронирования с подключёнными связями Prisma. */
export type BookingWithRelations = Prisma.ResourceBookingGetPayload<{
  include: typeof BOOKING_INCLUDE;
}>;

/** Возвращает активную (`pending`/`confirmed`) дочернюю бронь связанного ресурса, если она есть. */
export function activeChildOf(row: BookingWithRelations) {
  return (
    row.linkedChildBookings.find((c) => c.status === 'pending' || c.status === 'confirmed') ?? null
  );
}
