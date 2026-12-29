import { Injectable } from '@nestjs/common';

import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../database/prisma.service.js';
import { RequestSecurityContext } from '../http/request-security-context.js';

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

  /** Записывает событие в `audit_logs`, автоматически помечая `adminMode`/`adminSupervision` из ALS (#2018). */
  async append(entry: AuditEntry): Promise<void> {
    const security = RequestSecurityContext.current();
    const details =
      security?.adminMode === true
        ? {
            ...(entry.details ?? {}),
            adminMode: true,
            ...(security.supervision ? { adminSupervision: true } : {}),
          }
        : entry.details;
    await this.prisma.auditLog.create({
      data: {
        actorId: entry.actorId,
        action: entry.action,
        entityType: entry.entityType ?? null,
        entityId: entry.entityId ?? null,
        details: (details ?? undefined) as Prisma.InputJsonValue | undefined,
        ip: entry.ip ?? null,
        userAgent: entry.userAgent ?? null,
      },
    });
  }
}
