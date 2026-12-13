import { Injectable } from '@nestjs/common';

import { PrismaService } from '../../../core/database/prisma.service.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { Prisma } from '../../../generated/prisma/client.js';

type DbClient = PrismaService | TransactionClient;

/** Стандартный `include` для загрузки брони с ресурсом, типом, серией и связанными бронями. */
export const BOOKING_INCLUDE = {
  resource: {
    select: {
      id: true,
      name: true,
      typeId: true,
      color: true,
      ownerUserId: true,
      type: { select: { id: true, accessJson: true, color: true, formJson: true } },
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
    take: 1,
    select: {
      id: true,
      resourceId: true,
      status: true,
      resource: { select: { name: true, ownerUserId: true } },
    },
  },
} satisfies Prisma.ResourceBookingInclude;

/** Полная запись бронирования с подключёнными связями Prisma. */
export type BookingWithRelations = Prisma.ResourceBookingGetPayload<{
  include: typeof BOOKING_INCLUDE;
}>;

/**
 * Репозиторий бронирований и серий (`resource_bookings`, `resource_booking_series`, #470).
 * Выполняет выборки пересечений, окон Ганта, CRUD броней/серий и bulk-чистку удалённых атрибутов.
 */
@Injectable()
export class ResourceBookingsRepository {
  constructor(private readonly prisma: PrismaService) {}

  private db(tx?: TransactionClient): DbClient {
    return tx ?? this.prisma;
  }

  /** Бронирования, пересекающие окно `[from, to]` (для диаграммы Ганта и списка). */
  async findInWindow(
    filter: {
      from: Date;
      to: Date;
      typeId?: string;
      resourceId?: string;
      holderUserId?: string;
      ownerUserId?: string;
      includeCancelled?: boolean;
    },
    tx?: TransactionClient,
  ): Promise<BookingWithRelations[]> {
    const where: Prisma.ResourceBookingWhereInput = {
      startsAt: { lt: filter.to },
      OR: [{ endsAt: null }, { endsAt: { gt: filter.from } }],
      ...(filter.includeCancelled ? {} : { status: { notIn: ['cancelled', 'rejected'] } }),
      ...(filter.resourceId ? { resourceId: filter.resourceId } : {}),
      ...(filter.holderUserId ? { holderUserId: filter.holderUserId } : {}),
      ...(filter.typeId || filter.ownerUserId
        ? {
            resource: {
              ...(filter.typeId ? { typeId: filter.typeId } : {}),
              ...(filter.ownerUserId ? { ownerUserId: filter.ownerUserId } : {}),
            },
          }
        : {}),
    };
    return this.db(tx).resourceBooking.findMany({
      where,
      include: BOOKING_INCLUDE,
      orderBy: [{ startsAt: 'asc' }, { slotIndex: 'asc' }, { id: 'asc' }],
      take: 2000,
    });
  }

  /** Поиск одной брони по ID со всеми связями. */
  async findById(id: string, tx?: TransactionClient): Promise<BookingWithRelations | null> {
    return this.db(tx).resourceBooking.findUnique({ where: { id }, include: BOOKING_INCLUDE });
  }

  /**
   * Поиск активных (`pending`/`confirmed`) броней по набору ресурсов, пересекающих `[startsAt, endsAt)`.
   * Используется как внутри `FOR UPDATE`-транзакции для подбора `slot_index`, так и для расчёта `conflicts`.
   */
  async findOverlappingActive(
    input: {
      resourceIds: readonly string[];
      startsAt: Date;
      endsAt: Date | null;
      excludeBookingIds?: readonly string[];
    },
    tx?: TransactionClient,
  ) {
    if (input.resourceIds.length === 0) return [];
    const where: Prisma.ResourceBookingWhereInput = {
      resourceId: { in: [...input.resourceIds] },
      status: { in: ['pending', 'confirmed'] },
      ...(input.excludeBookingIds && input.excludeBookingIds.length > 0
        ? { id: { notIn: [...input.excludeBookingIds] } }
        : {}),
      ...(input.endsAt !== null ? { startsAt: { lt: input.endsAt } } : {}),
      OR: [{ endsAt: null }, { endsAt: { gt: input.startsAt } }],
    };
    return this.db(tx).resourceBooking.findMany({
      where,
      select: {
        id: true,
        resourceId: true,
        startsAt: true,
        endsAt: true,
        slotIndex: true,
        status: true,
        holderUserId: true,
        createdById: true,
        title: true,
        hideDetails: true,
        resource: {
          select: {
            name: true,
            ownerUserId: true,
            type: { select: { accessJson: true } },
          },
        },
      },
      orderBy: [{ startsAt: 'asc' }, { slotIndex: 'asc' }],
    });
  }

  /** Все активные брони указанных ресурсов в окне `[from, to]` (для расчёта `suggestedSlots`). */
  async findBusyInRange(
    resourceIds: readonly string[],
    from: Date,
    to: Date,
    excludeBookingId?: string,
    tx?: TransactionClient,
  ) {
    if (resourceIds.length === 0) return [];
    return this.db(tx).resourceBooking.findMany({
      where: {
        resourceId: { in: [...resourceIds] },
        status: { in: ['pending', 'confirmed'] },
        ...(excludeBookingId ? { id: { not: excludeBookingId } } : {}),
        startsAt: { lt: to },
        OR: [{ endsAt: null }, { endsAt: { gt: from } }],
      },
      select: { resourceId: true, startsAt: true, endsAt: true, slotIndex: true },
    });
  }

  /** Создаёт метаданные серии повторяющихся броней. */
  async createSeries(
    data: Prisma.ResourceBookingSeriesUncheckedCreateInput,
    tx: TransactionClient,
  ) {
    return tx.resourceBookingSeries.create({ data });
  }

  /** Создаёт бронь ресурса. */
  async createBooking(
    data: Prisma.ResourceBookingUncheckedCreateInput,
    tx: TransactionClient,
  ): Promise<BookingWithRelations> {
    return tx.resourceBooking.create({ data, include: BOOKING_INCLUDE });
  }

  /** Обновляет бронь ресурса. */
  async updateBooking(
    id: string,
    data: Prisma.ResourceBookingUncheckedUpdateInput,
    tx: TransactionClient,
  ): Promise<BookingWithRelations> {
    return tx.resourceBooking.update({ where: { id }, data, include: BOOKING_INCLUDE });
  }

  /** Загружает будущие/активные родительские брони серии для `scope: 'following' | 'all'`. */
  async findSeriesTargets(
    seriesId: string,
    minStartsAt: Date | null,
    now: Date,
    tx: TransactionClient,
  ): Promise<BookingWithRelations[]> {
    const floor = minStartsAt && minStartsAt > now ? minStartsAt : now;
    return tx.resourceBooking.findMany({
      where: {
        seriesId,
        linkedParentBookingId: null,
        status: { in: ['pending', 'confirmed'] },
        startsAt: { gte: floor },
      },
      include: BOOKING_INCLUDE,
      orderBy: [{ startsAt: 'asc' }, { id: 'asc' }],
    });
  }

  /** Атомарная очистка удалённого портального атрибута из JSONB `custom_fields` всех броней. */
  async bulkRemoveCustomField(fieldId: string): Promise<number> {
    return this.prisma.$executeRaw`
      UPDATE "resource_bookings"
         SET "custom_fields" = "custom_fields" - ${fieldId}
       WHERE "custom_fields" ? ${fieldId}
    `;
  }
}
