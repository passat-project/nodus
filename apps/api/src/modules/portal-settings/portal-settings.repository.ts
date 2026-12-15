import { Injectable } from '@nestjs/common';
import type { Prisma } from '../../generated/prisma/client.js';

import { PrismaService } from '../../core/database/prisma.service.js';
import type { TransactionClient } from '../../core/database/transaction-runner.js';
import type { PortalSettingsStore } from '../../core/ports/portal-settings.port.js';

/**
 * Единственная точка доступа модуля «Настройки портала» к `portal_settings`
 * (patterns.md): ключ-значение, JSONB-данные валидируются контрактом на
 * границе. Чужих настроек нет — это настройки портала целиком.
 */
@Injectable()
export class PortalSettingsRepository implements PortalSettingsStore {
  constructor(private readonly prisma: PrismaService) {}

  async get(
    key: string,
    tx?: TransactionClient,
  ): Promise<{ value: unknown; updatedAt: Date } | null> {
    const row = await (tx ?? this.prisma).portalSetting.findUnique({ where: { key } });
    return row ? { value: row.value, updatedAt: row.updatedAt } : null;
  }

  async put(
    key: string,
    value: Prisma.InputJsonValue | Record<string, unknown>,
    tx?: TransactionClient,
  ): Promise<{ value: unknown; updatedAt: Date }> {
    const payload = value as Prisma.InputJsonValue;
    const row = await (tx ?? this.prisma).portalSetting.upsert({
      where: { key },
      create: { key, value: payload },
      update: { value: payload },
    });
    return { value: row.value, updatedAt: row.updatedAt };
  }
}
