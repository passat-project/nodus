import { describe, expect, it, vi } from 'vitest';
import type { Prisma } from '../../generated/prisma/client.js';
import type { PrismaService } from '../../core/database/prisma.service.js';
import { NotificationsDeactivationRepository } from './notifications-deactivation.repository.js';

const USER = '00000000-0000-4000-8000-000000000001';

function sqlText(query: Prisma.Sql): string {
  return query.sql.replace(/\s+/g, ' ').trim();
}

describe('NotificationsDeactivationRepository.stopUrgentRepeatsForUser (#1786)', () => {
  it('гасит только открытые urgent-уведомления пользователя и возвращает их id', async () => {
    const $queryRaw = vi.fn(async () => [{ id: 'n-1' }, { id: 'n-2' }]);
    const repo = new NotificationsDeactivationRepository({ $queryRaw } as unknown as PrismaService);

    await expect(repo.stopUrgentRepeatsForUser(USER)).resolves.toEqual(['n-1', 'n-2']);

    const query = ($queryRaw.mock.calls[0] as unknown as [Prisma.Sql])[0];
    const text = sqlText(query);
    expect(text).toMatch(/UPDATE notifications SET repeats_stopped_at = now\(\)/);
    expect(text).toMatch(/user_id = .+::uuid/);
    expect(text).toMatch(/priority = 'urgent'/);
    expect(text).toMatch(/ack_at IS NULL/);
    expect(text).toMatch(/read_at IS NULL/);
    expect(text).toMatch(/repeats_stopped_at IS NULL/);
    expect(text).toMatch(/RETURNING id/);
    expect(query.values).toEqual([USER]);
  });

  it('прокидывает переданную транзакцию', async () => {
    const $queryRaw = vi.fn(async () => []);
    const tx = { $queryRaw };
    const repo = new NotificationsDeactivationRepository({
      $queryRaw: vi.fn(),
    } as unknown as PrismaService);

    await expect(repo.stopUrgentRepeatsForUser(USER, tx as never)).resolves.toEqual([]);
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
  });
});
