import { Injectable } from '@nestjs/common';
import { normalizeNodeKindConfig } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { NodeKindsRepository } from '../project-node-kinds.repository.js';
import type {
  CatalogNodeKindSeed,
  NodeKindCatalogSeeder,
} from './node-kind-catalog-seeder.port.js';

/**
 * Провайдер «засева один раз» конфигурации вида папки (ADR-0021, #557):
 * обновляет вид по `code` только при `customizedAt === null && catalogRevision < revision`,
 * сохраняя существующую форму (`form`), если в сиде она явно не задана.
 */
@Injectable()
export class NodeKindCatalogSeederProvider implements NodeKindCatalogSeeder {
  constructor(private readonly kinds: NodeKindsRepository) {}

  async seedCatalogKind(tx: TransactionClient, seed: CatalogNodeKindSeed): Promise<boolean> {
    const existing = await this.kinds.findCatalogSeedStateByCode(tx, seed.code);
    if (!existing || existing.customizedAt !== null || existing.catalogRevision >= seed.revision) {
      return false;
    }
    const base = normalizeNodeKindConfig(existing.config);
    const nextConfig = normalizeNodeKindConfig({
      ...base,
      ...(seed.form !== undefined ? { form: seed.form } : {}),
      ...(seed.titleFormula !== undefined ? { titleFormula: seed.titleFormula } : {}),
      ...(seed.indicators !== undefined ? { indicators: [...seed.indicators] } : {}),
      ...(seed.actions !== undefined ? { actions: [...seed.actions] } : {}),
    });
    await this.kinds.update(tx, existing.id, {
      config: nextConfig,
      catalogRevision: seed.revision,
    });
    return true;
  }
}
