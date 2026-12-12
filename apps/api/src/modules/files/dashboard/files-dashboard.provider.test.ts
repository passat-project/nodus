import { describe, expect, it, vi } from 'vitest';
import type { AuthUser } from '@nodus/contracts';

import type { PrismaService } from '../../../core/database/prisma.service.js';
import { FilesDashboardProvider } from './files-dashboard.provider.js';

const USER_A: AuthUser = {
  id: '00000000-0000-4000-8000-0000000000a1',
  email: 'a@nodus.local',
  displayName: 'Алиса А.А.',
  permissions: [],
};

/** Тесты RLS-изоляции BI-провайдера файлов (`FilesDashboardProvider`, #1466, I8). */
describe('FilesDashboardProvider (#1466)', () => {
  it('ограничивает SQL-выборку только файлами самого пользователя без прав администратора', async () => {
    const queryRaw = vi.fn(async () => [{ total: 0 }]);
    const prisma = { $queryRaw: queryRaw } as unknown as PrismaService;
    const provider = new FilesDashboardProvider(prisma);

    await provider.execute(
      { kind: 'kpi', source: 'files', metric: 'files_storage_bytes_total', period: 'all' },
      USER_A,
    );

    expect(queryRaw).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(queryRaw.mock.calls[0])).toContain(USER_A.id);
  });
});
