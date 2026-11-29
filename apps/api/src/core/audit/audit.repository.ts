import { Injectable } from '@nestjs/common';

import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../database/prisma.service.js';

/** Параметры записи аудита (append-only `audit_logs`, I7). */
export interface AuditEntry {
  actorId: string | null;
  action: string;
  entityType?: string;
  entityId?: string;
  details?: Record<string, unknown>;
  ip?: string;
  userAgent?: string;
}

/** Доступ к таблице audit_logs (единственная точка, repository pattern). */
@Injectable()
export class AuditRepository {
  constructor(private readonly prisma: PrismaService) {}

  async append(entry: AuditEntry): Promise<void> {
    await this.prisma.auditLog.create({
      data: {
        actorId: entry.actorId,
        action: entry.action,
        entityType: entry.entityType ?? null,
        entityId: entry.entityId ?? null,
        details: (entry.details ?? undefined) as Prisma.InputJsonValue | undefined,
        ip: entry.ip ?? null,
        userAgent: entry.userAgent ?? null,
      },
    });
  }

  /** Чтение журнала по сущностям: свежие сверху (история изменений, #1097). */
  async listByEntities(params: {
    entityType: string;
    entityIds: readonly string[];
    from: Date;
    to: Date;
    limit: number;
  }): Promise<
    {
      id: string;
      action: string;
      entityId: string | null;
      details: unknown;
      createdAt: Date;
      actorId: string | null;
    }[]
  > {
    if (params.entityIds.length === 0) return [];
    return this.prisma.auditLog.findMany({
      where: {
        entityType: params.entityType,
        entityId: { in: [...params.entityIds] },
        createdAt: { gte: params.from, lte: params.to },
      },
      select: {
        id: true,
        action: true,
        entityId: true,
        details: true,
        createdAt: true,
        actorId: true,
      },
      orderBy: { createdAt: 'desc' },
      take: params.limit,
    });
  }
}
