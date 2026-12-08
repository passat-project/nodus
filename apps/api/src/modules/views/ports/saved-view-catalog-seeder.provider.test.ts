import { describe, expect, it, vi } from 'vitest';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { SavedViewCatalogSeederProvider } from './saved-view-catalog-seeder.provider.js';

const VIEW_ID = '63800000-0000-4000-8700-000000000001';
const TYPE_ID = '11111111-1111-4111-8111-111111111111';

/** Тесты «засева один раз» системных сохранённых списков (ADR-0021, #638). */
describe('SavedViewCatalogSeederProvider', () => {
  it('создаёт список при отсутствии и не перезаписывает существующий', async () => {
    const create = vi.fn(async () => ({}));
    const findUnique = vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce({ id: VIEW_ID });
    const tx = { savedView: { findUnique, create } } as unknown as TransactionClient;
    const provider = new SavedViewCatalogSeederProvider();

    const seed = {
      id: VIEW_ID,
      name: 'Список',
      entity: 'task' as const,
      typeId: TYPE_ID,
      filter: [],
      columns: [{ field: 'title' as const }],
    };

    expect(await provider.ensureTypeDefaultView(tx, seed)).toBe(true);
    expect(await provider.ensureTypeDefaultView(tx, seed)).toBe(false);
    expect(create).toHaveBeenCalledTimes(1);
  });
});
