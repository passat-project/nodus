import { Injectable } from '@nestjs/common';
import { normalizeNodeKindConfig } from '@nodus/contracts';

import { PrismaService } from '../../../core/database/prisma.service.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { FieldBindingTarget, FieldBindingTargetReader } from './field-binding-targets.port.js';

/**
 * Реализация порта целей привязки (Р3 #631): оба справочника читаются из
 * своих таблиц модуля projects одним запросом. Списки малы (десятки строк),
 * вызов — точечный (создание/правка атрибута), кэш не нужен.
 */
@Injectable()
export class FieldBindingTargetsProvider implements FieldBindingTargetReader {
  constructor(private readonly prisma: PrismaService) {}

  async projectTypes(tx?: TransactionClient): Promise<FieldBindingTarget[]> {
    const client = tx ?? this.prisma;
    const rows = await client.projectType.findMany({
      select: { id: true, name: true, archivedAt: true, workflowId: true },
      orderBy: { name: 'asc' },
    });
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      archived: row.archivedAt !== null,
      workflowId: row.workflowId,
    }));
  }

  async nodeKinds(tx?: TransactionClient): Promise<FieldBindingTarget[]> {
    const client = tx ?? this.prisma;
    const rows = await client.nodeKind.findMany({
      select: { id: true, name: true, archivedAt: true, config: true },
      orderBy: { name: 'asc' },
    });
    return rows.map((row) => {
      const indicators = normalizeNodeKindConfig(row.config).indicators;
      const indicatorRegistryIds: Record<string, string> = {};
      for (const ind of indicators) {
        if (ind.source.kind === 'registry_rows')
          indicatorRegistryIds[ind.id] = ind.source.registryId;
      }
      return {
        id: row.id,
        name: row.name,
        archived: row.archivedAt !== null,
        indicatorIds: indicators.map((i) => i.id),
        indicatorRegistryIds,
      };
    });
  }
}
