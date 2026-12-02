import { describe, expect, it, vi } from 'vitest';

import type { PrismaService } from '../database/prisma.service.js';
import { OrgStructureProvider } from './org-structure.provider.js';

/**
 * Юнит-тесты расширенного метода `departmentAncestorIds` порта оргструктуры (#1208):
 * проверяет передачу `userId`, использование транзакции `tx` и извлечение цепочки UUID.
 */
describe('OrgStructureProvider.departmentAncestorIds', () => {
  it('возвращает цепочку ID подразделений от отдела сотрудника к корню', async () => {
    const queryRaw = vi
      .fn()
      .mockResolvedValue([
        { id: '00000000-0000-4000-8000-000000000002' },
        { id: '00000000-0000-4000-8000-000000000001' },
      ]);
    const prisma = { $queryRaw: queryRaw } as unknown as PrismaService;
    const provider = new OrgStructureProvider(prisma);

    const ids = await provider.departmentAncestorIds('00000000-0000-4000-8000-000000000010');

    expect(ids).toEqual([
      '00000000-0000-4000-8000-000000000002',
      '00000000-0000-4000-8000-000000000001',
    ]);
    expect(queryRaw).toHaveBeenCalledTimes(1);
  });

  it('использует переданный TransactionClient вместо основного PrismaService', async () => {
    const prismaQuery = vi.fn();
    const txQuery = vi.fn().mockResolvedValue([{ id: '00000000-0000-4000-8000-000000000003' }]);
    const prisma = { $queryRaw: prismaQuery } as unknown as PrismaService;
    const tx = { $queryRaw: txQuery } as unknown as Parameters<
      OrgStructureProvider['departmentAncestorIds']
    >[1];
    const provider = new OrgStructureProvider(prisma);

    const ids = await provider.departmentAncestorIds('00000000-0000-4000-8000-000000000010', tx);

    expect(ids).toEqual(['00000000-0000-4000-8000-000000000003']);
    expect(prismaQuery).not.toHaveBeenCalled();
    expect(txQuery).toHaveBeenCalledTimes(1);
  });
});
