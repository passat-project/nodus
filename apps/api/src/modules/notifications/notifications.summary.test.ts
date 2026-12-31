import { describe, expect, it, vi } from 'vitest';
import type { Prisma } from '../../generated/prisma/client.js';

import type { PrismaService } from '../../core/database/prisma.service.js';
import { NotificationsRepository } from './notifications.repository.js';

/** Текст SQL без лишних пробелов (Prisma.Sql.sql — шаблон с `?`/`$n`). */
function sqlText(query: Prisma.Sql): string {
  return query.sql.replace(/\s+/g, ' ').trim();
}

function makeRepo(prisma: Partial<Record<'$queryRaw' | '$executeRaw', unknown>>) {
  return new NotificationsRepository(
    prisma as unknown as PrismaService,
    { messageAliveGuard: vi.fn() } as never,
    { findRefs: vi.fn(async () => []) } as never,
  );
}

describe('NotificationsRepository.summary (#1967, #2081)', () => {
  const USER = '00000000-0000-4000-8000-000000000011';

  it('считает сводку колокольчика и taskbar-бакеты одним SQL-запросом с FILTER', async () => {
    const $queryRaw = vi.fn(async () => [
      {
        urgent: 5n,
        high: 33n,
        medium: 24n,
        low: 2n,
        mentions: 10n,
        tasks: 12n,
        task_chats: 4n,
        taskbar_urgent: 5n,
        taskbar_important: 8n,
        taskbar_normal: 11n,
        taskbar_quiet: 1n,
      },
    ]);
    const repo = makeRepo({ $queryRaw });

    const result = await repo.summary(USER);

    expect($queryRaw).toHaveBeenCalledTimes(1);
    const query = ($queryRaw.mock.calls[0] as unknown as [Prisma.Sql])[0];
    const text = sqlText(query);
    expect(text).toMatch(/FILTER \(WHERE .+priority = 'urgent'\) AS urgent/);
    expect(text).toMatch(/FILTER \(WHERE .+priority = 'high'\) AS high/);
    expect(text).toMatch(/FILTER \(WHERE .+priority = 'medium'\) AS medium/);
    expect(text).toMatch(/FILTER \(WHERE .+priority = 'low'\) AS low/);
    expect(text).toMatch(/FILTER \(WHERE .+kind = 'chat\.mention'\) AS mentions/);
    expect(text).toMatch(/FILTER \(WHERE .+kind = 'chat\.task_message'\) AS task_chats/);
    expect(text).toMatch(/FILTER \(WHERE .+priority = 'urgent'\) AS taskbar_urgent/);
    expect(text).toMatch(/FILTER \(WHERE .+priority = 'high'\) AS taskbar_important/);
    expect(text).toMatch(/FILTER \(WHERE .+priority = 'medium'\) AS taskbar_normal/);
    expect(text).toMatch(/FILTER \(WHERE .+priority = 'low'\) AS taskbar_quiet/);
    expect(text).toMatch(/read_at IS NULL/);
    expect(result).toEqual({
      urgent: 5,
      high: 33,
      medium: 24,
      low: 2,
      mentions: 10,
      tasks: 12,
      taskChats: 4,
      taskbar: { urgent: 5, important: 8, normal: 11, quiet: 1 },
    });
  });

  it('возвращает нули при пустом результате выборки', async () => {
    const $queryRaw = vi.fn(async () => []);
    const repo = makeRepo({ $queryRaw });

    await expect(repo.summary(USER)).resolves.toEqual({
      urgent: 0,
      high: 0,
      medium: 0,
      low: 0,
      mentions: 0,
      tasks: 0,
      taskChats: 0,
      taskbar: { urgent: 0, important: 0, normal: 0, quiet: 0 },
    });
  });
});
