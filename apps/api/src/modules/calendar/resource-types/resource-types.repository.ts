import { Injectable } from '@nestjs/common';
import { isFieldFormSlot } from '@nodus/contracts';

import {
  countJsonbMultiValuesSql,
  normalizeJsonbSingleValuesSql,
} from '../../../core/database/jsonb-multi.sql.js';
import { PrismaService } from '../../../core/database/prisma.service.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type {
  Prisma,
  ResourceType as PrismaResourceType,
} from '../../../generated/prisma/client.js';

/** Тип клиента БД: либо корневой `PrismaService`, либо активная транзакция. */
type DbClient = PrismaService | TransactionClient;

/**
 * Репозиторий типов ресурсов (`resource_types`, #470).
 * Изолирует Prisma-запросы к `resource_types` и подсчёт связанных ресурсов/броней.
 */
@Injectable()
export class ResourceTypesRepository {
  constructor(private readonly prisma: PrismaService) {}

  private db(tx?: TransactionClient): DbClient {
    return tx ?? this.prisma;
  }

  /** Список типов ресурсов с опциональной фильтрацией по архиву и списку id. */
  async findAll(
    options?: { includeArchived?: boolean; ids?: readonly string[] },
    tx?: TransactionClient,
  ): Promise<PrismaResourceType[]> {
    const where: Prisma.ResourceTypeWhereInput = {};
    if (!options?.includeArchived) where.archivedAt = null;
    if (options?.ids) where.id = { in: [...options.ids] };
    return this.db(tx).resourceType.findMany({
      where,
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
    });
  }

  /** Поиск типа ресурса по ID. */
  async findById(id: string, tx?: TransactionClient): Promise<PrismaResourceType | null> {
    return this.db(tx).resourceType.findUnique({ where: { id } });
  }

  /** Подсчёт неархивных типов ресурсов для контроля лимита каталога. */
  async countActive(tx?: TransactionClient): Promise<number> {
    return this.db(tx).resourceType.count({ where: { archivedAt: null } });
  }

  /** Подсчёт неархивных ресурсов по каждому типу (одним `groupBy`, без N+1). */
  async countActiveResourcesByType(tx?: TransactionClient): Promise<Map<string, number>> {
    const rows = await this.db(tx).resource.groupBy({
      by: ['typeId'],
      where: { status: { not: 'archived' } },
      _count: { _all: true },
    });
    return new Map(rows.map((row) => [row.typeId, row._count._all]));
  }

  /** Создание типа ресурса. */
  async create(
    data: Prisma.ResourceTypeUncheckedCreateInput,
    tx?: TransactionClient,
  ): Promise<PrismaResourceType> {
    return this.db(tx).resourceType.create({ data });
  }

  /** Обновление типа ресурса. */
  async update(
    id: string,
    data: Prisma.ResourceTypeUncheckedUpdateInput,
    tx?: TransactionClient,
  ): Promise<PrismaResourceType> {
    return this.db(tx).resourceType.update({ where: { id }, data });
  }

  /** Есть ли неархивные ресурсы указанного типа (для `RESOURCE_TYPE_IN_USE`). */
  async hasActiveResources(typeId: string, tx?: TransactionClient): Promise<boolean> {
    const found = await this.db(tx).resource.findFirst({
      where: { typeId, status: { not: 'archived' } },
      select: { id: true },
    });
    return found !== null;
  }

  /** Есть ли живые ресурсы типа с `quantity > 1` (запрет снятия `allowQuantityPool`). */
  async hasPoolResources(typeId: string, tx?: TransactionClient): Promise<boolean> {
    const found = await this.db(tx).resource.findFirst({
      where: { typeId, status: { not: 'archived' }, quantity: { gt: 1 } },
      select: { id: true },
    });
    return found !== null;
  }

  /** Есть ли активные бессрочные брони типа (запрет снятия `allowOpenEnded`). */
  async hasActiveOpenEndedBookings(typeId: string, tx?: TransactionClient): Promise<boolean> {
    const found = await this.db(tx).resourceBooking.findFirst({
      where: {
        resource: { typeId },
        status: { in: ['pending', 'confirmed'] },
        endsAt: null,
      },
      select: { id: true },
    });
    return found !== null;
  }

  /** Количество броней с заполненным значением кастомного атрибута `fieldId`. */
  async countBookingsWithField(fieldId: string, tx?: TransactionClient): Promise<number> {
    const rows = await this.db(tx).$queryRaw<{ count: bigint }[]>`
      SELECT COUNT(*)::bigint AS count
        FROM "resource_bookings"
       WHERE "custom_fields" ? ${fieldId}
    `;
    return Number(rows[0]?.count ?? 0);
  }

  /** Количество броней с > 1 значением в массиве атрибута `fieldId` (#1748). */
  async countBookingsWithMultiField(fieldId: string, tx?: TransactionClient): Promise<number> {
    const rows = await this.db(tx).$queryRaw<{ count: bigint }[]>(
      countJsonbMultiValuesSql('resource_bookings', fieldId),
    );
    return Number(rows[0]?.count ?? 0);
  }

  /** Нормализует `[x] → x` и удаляет `[]` в бронированиях при сужении `multiple` (#1748). */
  async normalizeBookingsSingleField(fieldId: string, tx?: TransactionClient): Promise<void> {
    await this.db(tx).$executeRaw(normalizeJsonbSingleValuesSql('resource_bookings', fieldId));
  }

  /**
   * Удаляет слоты атрибута `fieldId` из `form_json` затронутых типов ресурсов.
   * Возвращает список ID типов, чья форма действительно изменилась.
   */
  async removeFieldFromForms(
    fieldId: string,
    targetIds: readonly string[] | null,
    tx: TransactionClient,
  ): Promise<string[]> {
    const types = await tx.resourceType.findMany({
      where: targetIds ? { id: { in: [...targetIds] } } : undefined,
      select: { id: true, formJson: true },
    });
    const touchedIds: string[] = [];
    for (const type of types) {
      const raw = type.formJson as { fields?: unknown[] } | null;
      const fields = Array.isArray(raw?.fields) ? raw.fields : [];
      const nextFields = fields.filter((el) => !(isFieldFormSlot(el) && el.fieldId === fieldId));
      if (nextFields.length === fields.length) continue;
      await tx.resourceType.update({
        where: { id: type.id },
        data: { formJson: { fields: nextFields } as unknown as Prisma.InputJsonValue },
      });
      touchedIds.push(type.id);
    }
    return touchedIds;
  }
}
