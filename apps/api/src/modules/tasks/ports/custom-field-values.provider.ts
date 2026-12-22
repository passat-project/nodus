import { Injectable } from '@nestjs/common';

import { Prisma } from '../../../generated/prisma/client.js';
import {
  countJsonbMultiValuesSql,
  normalizeJsonbSingleValuesSql,
} from '../../../core/database/jsonb-multi.sql.js';
import { PrismaService } from '../../../core/database/prisma.service.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { CustomFieldValuesReader } from './custom-field-values.port.js';

/**
 * Реализация порта значений атрибутов задач (#431, #631): `?` проверяет
 * наличие ключа, но `jsonb_path_ops` его НЕ обслуживает (оператор поддержан
 * только default-оператором GIN — `jsonb_ops`) — на 170-1000 строках работает
 * seq scan, индекс не нужен. Мягко удалённые задачи СЧИТАЮТСЯ: уборка
 * удалённого определения стирает и их значения, окно обязано показать
 * реальный объём потерь (#646).
 */
@Injectable()
export class TaskCustomFieldValuesProvider implements CustomFieldValuesReader {
  constructor(private readonly prisma: PrismaService) {}

  async countValues(fieldId: string): Promise<number> {
    const rows = await this.prisma.$queryRaw<{ count: bigint }[]>(Prisma.sql`
      SELECT count(*)::bigint AS count FROM tasks
      WHERE custom_fields ? ${fieldId}
    `);
    return Number(rows[0]?.count ?? 0);
  }

  /** Число задач с > 1 значением в массиве атрибута (проверка сужения `multiple`, #1748). */
  async countMultiValues(fieldId: string, tx?: TransactionClient): Promise<number> {
    const rows = await (tx ?? this.prisma).$queryRaw<{ count: bigint }[]>(
      countJsonbMultiValuesSql('tasks', fieldId),
    );
    return Number(rows[0]?.count ?? 0);
  }

  /** Нормализует `[x] → x` и удаляет `[]` в задачах при сужении `multiple: true → false` (#1748). */
  async normalizeSingleValues(fieldId: string, tx?: TransactionClient): Promise<void> {
    await (tx ?? this.prisma).$executeRaw(normalizeJsonbSingleValuesSql('tasks', fieldId));
  }
}
