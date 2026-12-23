import { beforeEach, describe, expect, it, vi } from 'vitest';

import { encodeCursor } from '../../../core/pagination/cursor.util.js';
import { CounterpartiesQueryService } from './counterparties-query.service.js';

const ID = '00000000-0000-4000-8000-000000000401';
const OTHER = '00000000-0000-4000-8000-000000000402';

/** Создаёт тестовую запись контрагента для проверок автосмены раскладки (#1807). */
function makeCounterpartyRow(overrides: Record<string, unknown> = {}) {
  return {
    id: ID,
    shortName: 'ООО «Тест»',
    fullName: 'Общество с ограниченной ответственностью «Тест»',
    unp: null,
    address: null,
    email: null,
    phone: null,
    customFields: { note: 'x' },
    archivedAt: null,
    createdAt: new Date('2026-10-01T10:00:00.000Z'),
    updatedAt: new Date('2026-10-02T10:00:00.000Z'),
    ...overrides,
  };
}

describe('CounterpartiesQueryService: автосмена раскладки (#1807)', () => {
  const counterparties = {
    findPage: vi.fn(),
    countsByIds: vi.fn(),
    findById: vi.fn(),
    findSimilar: vi.fn(),
    letterUsages: vi.fn(),
  };
  const contacts = { countActiveByCounterparties: vi.fn(), findByCounterparty: vi.fn() };
  const letters = { visibleLetterIds: vi.fn(async () => new Set<string>()) };
  const viewer = { id: 'u1', permissions: [] as string[] };
  let service: CounterpartiesQueryService;

  beforeEach(() => {
    vi.clearAllMocks();
    counterparties.countsByIds.mockResolvedValue(new Map());
    counterparties.letterUsages.mockResolvedValue([]);
    contacts.countActiveByCounterparties.mockResolvedValue(new Map());
    letters.visibleLetterIds.mockResolvedValue(new Set<string>());
    service = new CounterpartiesQueryService(
      counterparties as never,
      contacts as never,
      letters as never,
    );
  });

  it('list: 1 вызов без повтора при успехе и fallback раскладки при 0 на 1-й странице', async () => {
    counterparties.findPage.mockResolvedValueOnce([makeCounterpartyRow()]);
    const direct = await service.list(
      { limit: 20, includeArchived: false, search: 'галургия' },
      viewer,
    );
    expect(direct.items).toHaveLength(1);
    expect(counterparties.findPage).toHaveBeenCalledTimes(1);

    counterparties.findPage.mockReset();
    counterparties.findPage.mockImplementation(async (filter: { search?: string }) =>
      filter.search === 'галургия' ? [makeCounterpartyRow()] : [],
    );
    const fallback = await service.list(
      { limit: 20, includeArchived: false, search: 'ufkehubz' },
      viewer,
    );
    expect(fallback.items).toHaveLength(1);
    expect(counterparties.findPage).toHaveBeenCalledTimes(2);
    expect(counterparties.findPage).toHaveBeenNthCalledWith(
      1,
      { search: 'ufkehubz', includeArchived: false },
      null,
      20,
    );
    expect(counterparties.findPage).toHaveBeenNthCalledWith(
      2,
      { search: 'галургия', includeArchived: false },
      null,
      20,
    );
  });

  it('list: на 2-й странице (cursor) проверяет probe и блокирует fallback при наличии записей', async () => {
    const afterCursor = encodeCursor({ shortName: 'АО «Галургия»', id: ID });
    counterparties.findPage.mockImplementation(
      async (filter: { search?: string }, after: unknown, limit: number) => {
        if (filter.search === 'ufkehubz' && after === null && limit === 1) {
          return [makeCounterpartyRow()];
        }
        return [];
      },
    );
    const blocked = await service.list(
      { limit: 20, includeArchived: false, search: 'ufkehubz', cursor: afterCursor },
      viewer,
    );
    expect(blocked.items).toEqual([]);
    expect(counterparties.findPage).toHaveBeenCalledTimes(2);

    counterparties.findPage.mockReset();
    counterparties.findPage.mockImplementation(
      async (filter: { search?: string }, after: unknown) =>
        filter.search === 'галургия' && after !== null ? [makeCounterpartyRow()] : [],
    );
    const allowed = await service.list(
      { limit: 20, includeArchived: false, search: 'ufkehubz', cursor: afterCursor },
      viewer,
    );
    expect(allowed.items).toHaveLength(1);
    expect(counterparties.findPage).toHaveBeenCalledTimes(3);
  });

  it('similar: при 0 совпадений по УНП и названию делает fallback раскладки; при успехе — 1 вызов', async () => {
    counterparties.findSimilar.mockResolvedValueOnce([
      {
        id: ID,
        shortName: 'АО «Галургия»',
        fullName: 'ОАО «Галургия»',
        unp: '100123456',
        archivedAt: null,
        unpMatch: true,
        score: 0.9,
      },
    ]);
    const direct = await service.similar({ name: 'галургия', unp: '100123456' });
    expect(direct).toHaveLength(1);
    expect(counterparties.findSimilar).toHaveBeenCalledTimes(1);

    counterparties.findSimilar.mockReset();
    counterparties.findSimilar.mockImplementation(async (args: { name: string }) =>
      args.name === 'галургия'
        ? [
            {
              id: OTHER,
              shortName: 'АО «Галургия»',
              fullName: 'ОАО «Галургия»',
              unp: null,
              archivedAt: null,
              unpMatch: false,
              score: 0.8,
            },
          ]
        : [],
    );
    const fallback = await service.similar({ name: 'ufkehubz', unp: '999999999' });
    expect(fallback).toHaveLength(1);
    expect(fallback[0]?.matchedBy).toBe('name');
    expect(counterparties.findSimilar).toHaveBeenCalledTimes(2);
    expect(counterparties.findSimilar).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ unp: '999999999', name: 'ufkehubz' }),
    );
    expect(counterparties.findSimilar).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ unp: '999999999', name: 'галургия' }),
    );
  });
});
