import { Injectable } from '@nestjs/common';

import { PrismaService } from '../../../core/database/prisma.service.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { Prisma, Resource as PrismaResource } from '../../../generated/prisma/client.js';

type DbClient = PrismaService | TransactionClient;

/** Заблокированная строка ресурса под `SELECT ... FOR UPDATE`. */
export interface LockedResourceRow {
  id: string;
  type_id: string;
  name: string;
  quantity: number;
  status: string;
  owner_user_id: string | null;
}

/**
 * Репозиторий конкретных ресурсов компании (`resources`, #470).
 * Обеспечивает детерминированную блокировку `ORDER BY id ASC FOR UPDATE`,
 * подсчёт текущей занятости (`availableNow`) и двухфазную переупаковку `slot_index`.
 */
@Injectable()
export class ResourcesRepository {
  constructor(private readonly prisma: PrismaService) {}

  private db(tx?: TransactionClient): DbClient {
    return tx ?? this.prisma;
  }

  /** Список ресурсов с фильтрацией по типу, статусу, ответственному и архиву. */
  async findAll(
    filter?: {
      typeId?: string;
      status?: string;
      ownerUserId?: string;
      includeArchived?: boolean;
      ids?: readonly string[];
    },
    tx?: TransactionClient,
  ): Promise<PrismaResource[]> {
    const where: Prisma.ResourceWhereInput = {};
    if (filter?.typeId) where.typeId = filter.typeId;
    if (filter?.status) where.status = filter.status;
    else if (!filter?.includeArchived) where.status = { not: 'archived' };
    if (filter?.ownerUserId) where.ownerUserId = filter.ownerUserId;
    if (filter?.ids) where.id = { in: [...filter.ids] };
    return this.db(tx).resource.findMany({
      where,
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }, { id: 'asc' }],
    });
  }

  /** Поиск ресурса по ID. */
  async findById(id: string, tx?: TransactionClient): Promise<PrismaResource | null> {
    return this.db(tx).resource.findUnique({ where: { id } });
  }

  /** Подсчёт неархивных ресурсов для контроля лимита каталога. */
  async countActive(tx?: TransactionClient): Promise<number> {
    return this.db(tx).resource.count({ where: { status: { not: 'archived' } } });
  }

  /** Создание ресурса. */
  async create(
    data: Prisma.ResourceUncheckedCreateInput,
    tx?: TransactionClient,
  ): Promise<PrismaResource> {
    return this.db(tx).resource.create({ data });
  }

  /** Обновление ресурса. */
  async update(
    id: string,
    data: Prisma.ResourceUncheckedUpdateInput,
    tx?: TransactionClient,
  ): Promise<PrismaResource> {
    return this.db(tx).resource.update({ where: { id }, data });
  }

  /**
   * Захватывает строки ресурсов в строго детерминированном порядке `ORDER BY id ASC FOR UPDATE`
   * (протокол Р3: исключает deadlock при встречных парных бронях `[car1+driver]` vs `[car2+driver]`).
   */
  async lockByIdsForUpdate(
    ids: readonly string[],
    tx: TransactionClient,
  ): Promise<LockedResourceRow[]> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return [];
    return tx.$queryRaw<LockedResourceRow[]>`
      SELECT "id", "type_id", "name", "quantity", "status", "owner_user_id"
        FROM "resources"
       WHERE "id" = ANY(${unique}::uuid[])
       ORDER BY "id" ASC
         FOR UPDATE
    `;
  }

  /**
   * Подсчёт числа активных броней, пересекающих текущий момент `now` (одним SQL-запросом, без N+1).
   */
  async countActiveNowByResource(
    resourceIds: readonly string[],
    now: Date,
    tx?: TransactionClient,
  ): Promise<Map<string, number>> {
    if (resourceIds.length === 0) return new Map();
    const rows = await this.db(tx).$queryRaw<{ resource_id: string; count: bigint }[]>`
      SELECT "resource_id", COUNT(*)::bigint AS count
        FROM "resource_bookings"
       WHERE "resource_id" = ANY(${[...resourceIds]}::uuid[])
         AND "status" IN ('pending', 'confirmed')
         AND "starts_at" <= ${now}
         AND ("ends_at" IS NULL OR "ends_at" > ${now})
       GROUP BY "resource_id"
    `;
    return new Map(rows.map((r) => [r.resource_id, Number(r.count)]));
  }

  /**
   * Активные и будущие брони ресурса для переупаковки слотов или проверки перед архивацией.
   */
  async findActiveFutureBookings(resourceId: string, now: Date, tx: TransactionClient) {
    return tx.resourceBooking.findMany({
      where: {
        resourceId,
        status: { in: ['pending', 'confirmed'] },
        OR: [{ endsAt: null }, { endsAt: { gt: now } }],
      },
      orderBy: [{ startsAt: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        seriesId: true,
        eventId: true,
        eventOccurrenceStart: true,
        startsAt: true,
        endsAt: true,
        slotIndex: true,
        status: true,
        holderUserId: true,
        createdById: true,
        title: true,
        hideDetails: true,
        linkedParentBookingId: true,
        linkedChildBookings: {
          where: { status: { in: ['pending', 'confirmed'] } },
          take: 1,
          select: { id: true, resourceId: true, resource: { select: { ownerUserId: true } } },
        },
        linkedParentBooking: {
          select: {
            id: true,
            resourceId: true,
            seriesId: true,
            eventId: true,
            eventOccurrenceStart: true,
            holderUserId: true,
            createdById: true,
            title: true,
            startsAt: true,
            endsAt: true,
            status: true,
            hideDetails: true,
            resource: {
              select: {
                name: true,
                typeId: true,
                ownerUserId: true,
                type: { select: { linkedResourceOptional: true, requiresApproval: true } },
              },
            },
          },
        },
      },
    });
  }

  /**
   * Прошлые брони ресурса (`endsAt <= now`), которые по времени пересекаются с длинными
   * или бессрочными текущими выдачами (`endsAt > minStart`): их слоты участвуют в `EXCLUDE USING gist`.
   */
  async findOverlappingPastBookings(
    resourceId: string,
    minStart: Date,
    now: Date,
    tx: TransactionClient,
  ): Promise<Array<{ id: string; slotIndex: number }>> {
    return tx.resourceBooking.findMany({
      where: {
        resourceId,
        status: { in: ['pending', 'confirmed'] },
        endsAt: { lte: now, gt: minStart },
      },
      select: { id: true, slotIndex: true },
    });
  }

  /** Максимальный занятый `slot_index` среди активных (`pending`/`confirmed`) броней ресурса. */
  async findMaxActiveSlotIndex(resourceId: string, tx: TransactionClient): Promise<number> {
    const rows = await tx.$queryRaw<Array<{ max_slot: number }>>`
      SELECT COALESCE(MAX("slot_index"), -1)::int AS max_slot
        FROM "resource_bookings"
       WHERE "resource_id" = ${resourceId}::uuid
         AND "status" IN ('pending', 'confirmed')
    `;
    return rows[0]?.max_slot ?? -1;
  }

  /**
   * Двухфазная батчевая переупаковка `slot_index` без временного нарушения `EXCLUDE USING gist` (Р3):
   * 1) сдвигаем все переназначаемые слоты выше `maxExistingSlot` и целевых слотов одним запросом;
   * 2) выставляем целевые индексы одним батчевым `UPDATE ... FROM unnest(...)`.
   */
  async applySlotRepack(
    assignments: ReadonlyArray<{ id: string; slotIndex: number }>,
    tx: TransactionClient,
    maxExistingSlot = 0,
  ): Promise<void> {
    if (assignments.length === 0) return;
    const ids = assignments.map((a) => a.id);
    const slots = assignments.map((a) => a.slotIndex);
    const shiftBase = Math.max(maxExistingSlot, ...slots, 0) + 100;
    await tx.$executeRaw`
      UPDATE "resource_bookings"
         SET "slot_index" = ("slot_index" + ${shiftBase})::smallint
       WHERE "id" = ANY(${ids}::uuid[])
    `;
    await tx.$executeRaw`
      UPDATE "resource_bookings" AS rb
         SET "slot_index" = v.slot_index
        FROM (
          SELECT unnest(${ids}::uuid[]) AS id,
                 unnest(${slots}::smallint[]) AS slot_index
        ) AS v
       WHERE rb."id" = v.id
    `;
  }

  /** Захватывает строки броней в детерминированном порядке `ORDER BY id ASC FOR UPDATE`. */
  async lockBookingsForUpdate(ids: readonly string[], tx: TransactionClient): Promise<void> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return;
    await tx.$queryRaw`
      SELECT "id"
        FROM "resource_bookings"
       WHERE "id" = ANY(${unique}::uuid[])
       ORDER BY "id" ASC
         FOR UPDATE
    `;
  }

  /** Автоматически подтверждает `pending`-брони после снятия единственного требующего согласования ресурса. */
  async confirmPendingBookingsByIds(ids: readonly string[], tx: TransactionClient): Promise<void> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return;
    await tx.resourceBooking.updateMany({
      where: { id: { in: unique }, status: 'pending' },
      data: { status: 'confirmed', decidedById: null, decidedAt: new Date(), decisionReason: null },
    });
  }

  /** Отменяет указанные брони и их дочерние связанные брони (например, водителя) в одной tx. */
  async cancelBookingsWithChildren(ids: readonly string[], tx: TransactionClient): Promise<number> {
    if (ids.length === 0) return 0;
    const res = await tx.resourceBooking.updateMany({
      where: {
        OR: [{ id: { in: [...ids] } }, { linkedParentBookingId: { in: [...ids] } }],
        status: { in: ['pending', 'confirmed'] },
      },
      data: { status: 'cancelled' },
    });
    return res.count;
  }
}
