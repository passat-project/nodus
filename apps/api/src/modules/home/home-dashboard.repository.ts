import { Injectable } from '@nestjs/common';

import type { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../core/database/prisma.service.js';
import type { TransactionClient } from '../../core/database/transaction-runner.js';

/** Строка таблицы `dashboards` в доменной форме. */
export interface DashboardRow {
  id: string;
  scope: string;
  scopeId: string;
  schemaVersion: number;
  revision: number;
  document: unknown;
  updatedBy: string | null;
  updatedAt: Date;
}

/**
 * Единственная точка доступа к таблице `dashboards` (#1201, ADR-0058).
 * Запись и проверка ревизии выполняются под `SELECT ... FOR UPDATE` строки
 * внутри транзакции вызывающего сервиса.
 */
@Injectable()
export class HomeDashboardRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Чтение документа дашборда по ключу `(scope, scopeId)`. */
  async findByScope(
    scope: string,
    scopeId: string,
    tx?: TransactionClient,
  ): Promise<DashboardRow | null> {
    return (tx ?? this.prisma).dashboard.findUnique({
      where: { scope_scopeId: { scope, scopeId } },
    });
  }

  /**
   * Блокировка строки `(scope, scopeId)` в транзакции для оптимистичной
   * проверки `revision` (сериализует параллельные сохранения двух редакторов).
   */
  async lockRow(
    scope: string,
    scopeId: string,
    tx: TransactionClient,
  ): Promise<{ id: string; revision: number } | null> {
    const rows = await tx.$queryRaw<{ id: string; revision: number }[]>`
      SELECT "id", "revision"
      FROM "dashboards"
      WHERE "scope" = ${scope} AND "scope_id" = ${scopeId}
      FOR UPDATE
    `;
    return rows[0] ?? null;
  }

  /** Создание первой сохранённой ревизии документа (revision = 1). */
  async create(
    data: {
      scope: string;
      scopeId: string;
      schemaVersion: number;
      document: Prisma.InputJsonValue;
      updatedBy: string;
    },
    tx: TransactionClient,
  ): Promise<DashboardRow> {
    return tx.dashboard.create({
      data: {
        scope: data.scope,
        scopeId: data.scopeId,
        schemaVersion: data.schemaVersion,
        revision: 1,
        document: data.document,
        updatedBy: data.updatedBy,
      },
    });
  }

  /** Сериализует загрузку медиа Главной в рамках транзакции (даже пока строка `dashboards` ещё не создана). */
  async lockHomeMedia(scopeId: string, tx: TransactionClient): Promise<void> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`home:media:${scopeId}`}))`;
  }

  /** Возвращает `fileId`, реально привязанные к Главной в `report_files` (защита от IDOR подписи чужого файла). */
  async findBoundMediaFileIds(scopeId: string, fileIds: readonly string[]): Promise<string[]> {
    if (fileIds.length === 0 || !this.prisma.reportFile) return [];
    const rows = await this.prisma.reportFile.findMany({
      where: { ownerScope: 'home', ownerId: scopeId, fileId: { in: [...fileIds] } },
      select: { fileId: true },
    });
    return rows.map((r) => r.fileId);
  }

  /** Обновление существующего документа с монотонным инкрементом ревизии. */
  async update(
    id: string,
    data: {
      schemaVersion: number;
      revision: number;
      document: Prisma.InputJsonValue;
      updatedBy: string;
    },
    tx: TransactionClient,
  ): Promise<DashboardRow> {
    return tx.dashboard.update({
      where: { id },
      data: {
        schemaVersion: data.schemaVersion,
        revision: data.revision,
        document: data.document,
        updatedBy: data.updatedBy,
      },
    });
  }
}
