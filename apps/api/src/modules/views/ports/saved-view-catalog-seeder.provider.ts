import { Injectable } from '@nestjs/common';
import { Prisma } from '../../../generated/prisma/client.js';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type {
  CatalogSavedViewSeed,
  SavedViewCatalogSeeder,
} from './saved-view-catalog-seeder.port.js';

/**
 * Провайдер «засева один раз» системных сохранённых списков (`saved_views`, ADR-0021, #638):
 * идемпотентно создаёт запись `level = 'type_default'` по фиксированному UUID,
 * не перезаписывая существующую (сохраняет ручные правки администратора).
 */
@Injectable()
export class SavedViewCatalogSeederProvider implements SavedViewCatalogSeeder {
  async ensureTypeDefaultView(tx: TransactionClient, seed: CatalogSavedViewSeed): Promise<boolean> {
    const existing = await tx.savedView.findUnique({
      where: { id: seed.id },
      select: { id: true },
    });
    if (existing) return false;
    await tx.savedView.create({
      data: {
        id: seed.id,
        name: seed.name,
        entity: seed.entity,
        level: 'type_default',
        scopeKind: 'type_default',
        scopeJson: { kind: 'type_default', typeId: seed.typeId } as Prisma.InputJsonValue,
        configJson: {
          filter: seed.filter,
          sort: seed.sort ?? [],
          group: seed.group ?? null,
          totals: seed.totals ?? [],
          columns: seed.columns,
        } as unknown as Prisma.InputJsonValue,
        ownerId: null,
        projectId: null,
        typeId: seed.typeId,
        registryId: null,
        createdBy: '00000000-0000-4000-8000-000000000000',
      },
    });
    return true;
  }
}
