import { describe, expect, it, vi } from 'vitest';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { NumberingApiService } from './numbering-api.service.js';

describe('NumberingApiService.counts — автосмена раскладки (#1807)', () => {
  it('находит контейнеры по названию при ошибочной раскладке клавиатуры', async () => {
    const FIELD = '11111111-1111-4111-8111-111111111111';
    const SERIES = '22222222-2222-4222-8222-222222222222';
    const FOLDER = '55555555-5555-4555-8555-555555555555';
    const service = new NumberingApiService(
      {
        findById: vi.fn(async () => ({
          id: FIELD,
          type: 'counter',
          numberSeriesId: SERIES,
        })),
      } as never,
      {
        byId: vi.fn(async () => ({
          id: SERIES,
          name: 'Изм.',
          containers: [{ kind: 'folder', nodeKindId: 'kind-1' }],
          period: 'none',
          template: [{ kind: 'counter' }],
          startValue: 1,
          step: 1,
        })),
        counters: vi.fn(async () => [
          { hits: [{ entity: 'node', id: FOLDER }], periodKey: '', lastValue: 2 },
        ]),
        issuedCounts: vi.fn(async () => new Map([[SERIES, 2]])),
      } as never,
      {} as never,
      {} as never,
      {
        refs: vi.fn(async () => [
          {
            entity: 'node',
            id: FOLDER,
            name: 'КЖ-01 Nodus',
            path: [],
            hidden: false,
            deleted: false,
          },
        ]),
      } as never,
      {} as never,
    );

    const byEnToRu = await service.counts(
      {} as TransactionClient,
      FIELD,
      { id: 'a', permissions: [] },
      'r;-01',
    );
    expect(byEnToRu.items).toHaveLength(1);

    const byRuToEn = await service.counts(
      {} as TransactionClient,
      FIELD,
      { id: 'a', permissions: [] },
      'тщвгы',
    );
    expect(byRuToEn.items).toHaveLength(1);
  });
});
