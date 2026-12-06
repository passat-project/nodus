import { describe, expect, it, vi } from 'vitest';

import { findProjectsByRawSort } from './projects-sort.repository.js';

const P1 = '10000000-0000-4000-8000-000000000001';
const P2 = '10000000-0000-4000-8000-000000000002';
const S1 = '51000000-0000-4000-8100-000000000001';
const S2 = '51000000-0000-4000-8100-000000000002';

describe('findProjectsByRawSort (#856)', () => {
  it('возвращает пустой список без raw-запроса, если базовый фильтр ничего не нашёл', async () => {
    const prisma = {
      project: { findMany: vi.fn(async () => []) },
      $queryRaw: vi.fn(),
    };
    const rows = await findProjectsByRawSort(prisma as never, {}, 'stage', 'asc', [S1, S2], 0, 20);
    expect(rows).toEqual([]);
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });

  it('сортирует по порядку стадий (array_position) и восстанавливает порядок строк DTO', async () => {
    const prisma = {
      project: {
        findMany: vi
          .fn()
          .mockResolvedValueOnce([{ id: P1 }, { id: P2 }])
          .mockResolvedValueOnce([
            { id: P1, name: 'Первый' },
            { id: P2, name: 'Второй' },
          ]),
      },
      $queryRaw: vi.fn(async () => [{ id: P2 }, { id: P1 }]),
    };

    const rows = await findProjectsByRawSort(prisma as never, {}, 'stage', 'desc', [S1, S2], 0, 10);
    expect(rows.map((r) => r.id)).toEqual([P2, P1]);
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
  });

  it('сортирует по шифру (JSONB) с сохранением порядка из SQL-выборки', async () => {
    const prisma = {
      project: {
        findMany: vi
          .fn()
          .mockResolvedValueOnce([{ id: P1 }, { id: P2 }])
          .mockResolvedValueOnce([
            { id: P1, name: 'А' },
            { id: P2, name: 'Б' },
          ]),
      },
      $queryRaw: vi.fn(async () => [{ id: P1 }, { id: P2 }]),
    };

    const rows = await findProjectsByRawSort(prisma as never, {}, 'code', 'asc', undefined, 0, 10);
    expect(rows.map((r) => r.id)).toEqual([P1, P2]);
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
  });
});
