import { Injectable } from '@nestjs/common';

import { PrismaService } from '../../../core/database/prisma.service.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { Prisma } from '../../../generated/prisma/client.js';

type DbClient = PrismaService | TransactionClient;

import {
  executeBatchBookingUpdate,
  type BatchBookingUpdateRow,
} from './booking-batch-update.helper.js';
import { BOOKING_INCLUDE, activeChildOf, type BookingWithRelations } from './booking-include.js';

export { BOOKING_INCLUDE, activeChildOf, type BatchBookingUpdateRow, type BookingWithRelations };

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

  /** Пакетная загрузка броней по списку ID со связями (для серий `any_in_type`). */
  async findByIds(ids: readonly string[], tx?: TransactionClient): Promise<BookingWithRelations[]> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return [];
    return this.db(tx).resourceBooking.findMany({
      where: { id: { in: unique } },
      include: BOOKING_INCLUDE,
    });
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
        linkedParentBooking: {
          select: {
            holderUserId: true,
            createdById: true,
            hideDetails: true,
            resource: {
              select: {
                ownerUserId: true,
                type: { select: { accessJson: true } },
              },
            },
          },
        },
      },
      orderBy: [{ startsAt: 'asc' }, { slotIndex: 'asc' }],
    });
  }

  /** Все активные брони указанных ресурсов в окне `[from, to)` (для `suggestedSlots` и раскладки серий). */
  async findBusyInRange(
    resourceIds: readonly string[],
    from: Date,
    to: Date | null,
    excludeBookingIds?: readonly string[],
    tx?: TransactionClient,
  ) {
    if (resourceIds.length === 0) return [];
    return this.db(tx).resourceBooking.findMany({
      where: {
        resourceId: { in: [...resourceIds] },
        status: { in: ['pending', 'confirmed'] },
        ...(excludeBookingIds && excludeBookingIds.length > 0
          ? { id: { notIn: [...excludeBookingIds] } }
          : {}),
        ...(to !== null ? { startsAt: { lt: to } } : {}),
        OR: [{ endsAt: null }, { endsAt: { gt: from } }],
      },
      select: { resourceId: true, startsAt: true, endsAt: true, slotIndex: true },
    });
  }

  /** Возвращает ID активных дочерних броней для указанных родительских броней. */
  async findActiveChildIds(
    parentIds: readonly string[],
    tx?: TransactionClient,
  ): Promise<string[]> {
    if (parentIds.length === 0) return [];
    const rows = await this.db(tx).resourceBooking.findMany({
      where: {
        linkedParentBookingId: { in: [...parentIds] },
        status: { in: ['pending', 'confirmed'] },
      },
      select: { id: true },
    });
    return rows.map((r) => r.id);
  }

  /** Захватывает строки броней в детерминированном порядке `ORDER BY id ASC FOR UPDATE` (TOCTOU). */
  async lockBookingsForUpdate(
    ids: readonly string[],
    tx: TransactionClient,
  ): Promise<Array<{ id: string; status: string; resource_id: string }>> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return [];
    return tx.$queryRaw<Array<{ id: string; status: string; resource_id: string }>>`
      SELECT "id", "status", "resource_id"
        FROM "resource_bookings"
       WHERE "id" = ANY(${unique}::uuid[])
       ORDER BY "id" ASC
         FOR UPDATE
    `;
  }

  /** Временно сдвигает `slot_index` на `+1000` для безопасного сдвига серий без `23P01`. */
  async shiftSlotsTemporarily(ids: readonly string[], tx: TransactionClient): Promise<void> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return;
    await tx.$executeRaw`
      UPDATE "resource_bookings"
         SET "slot_index" = "slot_index" + 1000
       WHERE "id" = ANY(${unique}::uuid[])
    `;
  }

  /** Создаёт метаданные серии повторяющихся броней. */
  async createSeries(
    data: Prisma.ResourceBookingSeriesUncheckedCreateInput,
    tx: TransactionClient,
  ) {
    return tx.resourceBookingSeries.create({ data });
  }

  /** Батчевая вставка броней без тяжёлого `include` (исключает N+1 на сериях до 100 вхождений). */
  async createManyBookings(
    data: readonly Prisma.ResourceBookingCreateManyInput[],
    tx: TransactionClient,
  ): Promise<void> {
    if (data.length === 0) return;
    await tx.resourceBooking.createMany({ data: [...data] });
  }

  /** Создаёт одну бронь ресурса со связями. */
  async createBooking(
    data: Prisma.ResourceBookingUncheckedCreateInput,
    tx: TransactionClient,
  ): Promise<BookingWithRelations> {
    return tx.resourceBooking.create({ data, include: BOOKING_INCLUDE });
  }

  /** Батчевое обновление списка броней одним SQL-запросом (без N+1 в сериях). */
  async batchUpdateBookings(
    rows: readonly BatchBookingUpdateRow[],
    tx: TransactionClient,
  ): Promise<void> {
    await executeBatchBookingUpdate(rows, tx);
  }

  /** Батчевая отмена указанных броней по их ID (например, снятие дочерних броней серии). */
  async cancelManyByIds(ids: readonly string[], tx: TransactionClient): Promise<void> {
    if (ids.length === 0) return;
    await tx.resourceBooking.updateMany({
      where: { id: { in: [...ids] } },
      data: { status: 'cancelled' },
    });
  }

  /** Синхронизирует `hide_details` на всех дочерних бронях (включая отменённые) при смене приватности родителя. */
  async syncChildrenHideDetails(
    parentIds: readonly string[],
    hideDetails: boolean,
    tx: TransactionClient,
  ): Promise<void> {
    if (parentIds.length === 0) return;
    await tx.resourceBooking.updateMany({
      where: { linkedParentBookingId: { in: [...parentIds] } },
      data: { hideDetails },
    });
  }

  /** Обновляет бронь ресурса без загрузки тяжёлого `BOOKING_INCLUDE`. */
  async updateBookingLight(
    id: string,
    data: Prisma.ResourceBookingUncheckedUpdateInput,
    tx: TransactionClient,
  ): Promise<void> {
    await tx.resourceBooking.update({ where: { id }, data });
  }

  /** Обновляет бронь ресурса со связями. */
  async updateBooking(
    id: string,
    data: Prisma.ResourceBookingUncheckedUpdateInput,
    tx: TransactionClient,
  ): Promise<BookingWithRelations> {
    return tx.resourceBooking.update({ where: { id }, data, include: BOOKING_INCLUDE });
  }

  /** Загружает активные/будущие родительские брони серии для `scope: 'following' | 'all'`, гарантируя включение `currentId`. */
  async findSeriesTargets(
    seriesId: string,
    currentId: string,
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
        OR: [
          { id: currentId },
          {
            startsAt: { gte: floor },
            OR: [{ endsAt: null }, { endsAt: { gt: now } }],
          },
        ],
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
