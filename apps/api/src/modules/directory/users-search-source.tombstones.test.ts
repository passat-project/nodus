import { describe, expect, it, vi } from 'vitest';

import { EmployeeSearchSourceProvider } from './users-search-source.provider.js';

describe('EmployeeSearchSourceProvider tombstones (#1264)', () => {
  it('возвращает tombstone для отсутствующих сотрудников в load()', async () => {
    const prisma = { user: { findMany: vi.fn(async () => []) } };
    const provider = new EmployeeSearchSourceProvider(prisma as never);
    expect(await provider.load([])).toEqual([]);
    expect(await provider.load(['u-missing'])).toEqual([
      expect.objectContaining({ type: 'employee', id: 'u-missing', deleted: true }),
    ]);
  });
});
