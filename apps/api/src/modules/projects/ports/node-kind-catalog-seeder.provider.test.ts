import { describe, expect, it, vi } from 'vitest';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { NodeKindsRepository } from '../project-node-kinds.repository.js';
import { NodeKindCatalogSeederProvider } from './node-kind-catalog-seeder.provider.js';

const KIND_ID = '33333333-3333-4333-8333-333333333307';
const FIELD_ID = '35560000-0000-4000-8000-000000000001';

describe('NodeKindCatalogSeederProvider (ADR-0021 «засев один раз», #557)', () => {
  it('обновляет вид папки при customizedAt === null && catalogRevision < revision и не затирает правки', async () => {
    const tx = {} as TransactionClient;
    const repo = {
      findCatalogSeedStateByCode: vi
        .fn()
        .mockResolvedValueOnce({
          id: KIND_ID,
          config: {
            form: { fields: [{ fieldId: FIELD_ID, state: 'required' }] },
          },
          customizedAt: null,
          catalogRevision: 0,
        })
        .mockResolvedValueOnce({
          id: KIND_ID,
          config: {},
          customizedAt: new Date(),
          catalogRevision: 0,
        })
        .mockResolvedValueOnce({
          id: KIND_ID,
          config: {},
          customizedAt: null,
          catalogRevision: 2,
        }),
      update: vi.fn(async () => null),
    };
    const seeder = new NodeKindCatalogSeederProvider(repo as unknown as NodeKindsRepository);

    expect(
      await seeder.seedCatalogKind(tx, {
        code: 'kit',
        revision: 2,
        form: { fields: [{ fieldId: FIELD_ID, state: 'optional' }] },
        titleFormula: '{name}',
        indicators: [],
        actions: [],
      }),
    ).toBe(true);
    expect(repo.update).toHaveBeenCalledTimes(1);
    expect(repo.update).toHaveBeenCalledWith(
      tx,
      KIND_ID,
      expect.objectContaining({
        catalogRevision: 2,
        config: expect.objectContaining({
          form: { fields: [{ fieldId: FIELD_ID, state: 'optional' }] },
          titleFormula: '{name}',
        }),
      }),
    );

    // Кастомизированный вид и повторный запуск той же ревизии не трогаются.
    expect(await seeder.seedCatalogKind(tx, { code: 'kit', revision: 2 })).toBe(false);
    expect(await seeder.seedCatalogKind(tx, { code: 'kit', revision: 2 })).toBe(false);
    expect(repo.update).toHaveBeenCalledTimes(1);
  });
});
