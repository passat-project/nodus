import { Injectable } from '@nestjs/common';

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

  /** Транзакционная advisory-блокировка графа связей `linked_resource_type_id` (защита от циклов). */
  async lockGraphAdvisory(tx: TransactionClient): Promise<void> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('nodus:resource_types_graph'))`;
  }

  /** Захватывает типы ресурсов `FOR UPDATE` в каноническом порядке `ORDER BY id ASC`. */
  async lockByIdsForUpdate(ids: readonly string[], tx: TransactionClient): Promise<void> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return;
    await tx.$queryRaw`
      SELECT "id" FROM "resource_types"
       WHERE "id" = ANY(${unique}::uuid[])
       ORDER BY "id" ASC
         FOR UPDATE
    `;
  }

  /** Захватывает типы ресурсов `FOR SHARE` в каноническом порядке `ORDER BY id ASC`. */
  async lockByIdsForShare(ids: readonly string[], tx: TransactionClient): Promise<void> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return;
    await tx.$queryRaw`
      SELECT "id" FROM "resource_types"
       WHERE "id" = ANY(${unique}::uuid[])
       ORDER BY "id" ASC
         FOR SHARE
    `;
  }

  /** Есть ли активные типы ресурсов, ссылающиеся на `typeId` через `linked_resource_type_id`. */
  async hasActiveReferencingTypes(typeId: string, tx?: TransactionClient): Promise<boolean> {
    const found = await this.db(tx).resourceType.findFirst({
      where: { archivedAt: null, linkedResourceTypeId: typeId },
      select: { id: true },
    });
    return found !== null;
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
   * Атомарно удаляет слоты атрибута `fieldId` из `form_json` затронутых типов ресурсов
   * под `ORDER BY id ASC FOR UPDATE`, сохраняя порядок и не-полевые элементы (`IS DISTINCT FROM`).
   */
  async removeFieldFromForms(
    fieldId: string,
    targetIds: readonly string[] | null,
    tx: TransactionClient,
  ): Promise<string[]> {
    if (targetIds && targetIds.length === 0) return [];
    const targetFilter = targetIds ? [...new Set(targetIds)] : null;
    const rows = await tx.$queryRaw<{ id: string }[]>`
      WITH locked AS (
        SELECT "id"
          FROM "resource_types"
         WHERE (${targetFilter}::uuid[] IS NULL OR "id" = ANY(${targetFilter}::uuid[]))
           AND EXISTS (
             SELECT 1
               FROM jsonb_array_elements(COALESCE("form_json"->'fields', '[]'::jsonb)) AS e
              WHERE e->>'fieldId' = ${fieldId}::text
           )
         ORDER BY "id" ASC
           FOR UPDATE
      )
      UPDATE "resource_types" AS rt
         SET "form_json" = jsonb_set(
               COALESCE(rt."form_json", '{"fields":[]}'::jsonb),
               '{fields}',
               COALESCE(
                 (
                   SELECT jsonb_agg(e ORDER BY ord)
                     FROM jsonb_array_elements(COALESCE(rt."form_json"->'fields', '[]'::jsonb))
                          WITH ORDINALITY AS elem(e, ord)
                    WHERE (e->>'fieldId') IS DISTINCT FROM ${fieldId}::text
                 ),
                 '[]'::jsonb
               )
             ),
             "updated_at" = NOW()
        FROM locked
       WHERE rt."id" = locked."id"
      RETURNING rt."id"
    `;
    return rows.map((r) => r.id);
  }
}
