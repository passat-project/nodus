import { describe, expect, it, vi } from 'vitest';
import { EMPTY_UNREAD_BUCKETS, type AuthUser } from '@nodus/contracts';

import { Prisma } from '../../../generated/prisma/client.js';
import { TaskCountersRepository } from './task-counters.repository.js';
import { TaskCountersService } from './task-counters.service.js';

const USER = { id: 'u1', permissions: [] } as unknown as AuthUser;

describe('TaskCountersService и TaskCountersRepository (#1416)', () => {
  it('TaskCountersService.counters передаёт visibleSql, текущее время и unreadTaskIds в репозиторий (#1676, #2028)', async () => {
    const expected = {
      actionRequired: 2,
      unreadMessages: 1,
      overdue: 1,
      buckets: { urgent: 0, important: 1, normal: 1, quiet: 0 },
      byRole: {
        assignee: { urgent: 0, important: 1, normal: 1, quiet: 0 },
        creator: { ...EMPTY_UNREAD_BUCKETS },
        coexecutor: { ...EMPTY_UNREAD_BUCKETS },
        observer: { ...EMPTY_UNREAD_BUCKETS },
      },
    };
    const repo = {
      countSummary: vi.fn().mockResolvedValue(expected),
      markViewedIfVisible: vi.fn(),
    };
    const viewers = {
      resolve: vi.fn().mockResolvedValue({
        id: 'u1',
        permissions: [],
        subordinateIds: [],
        visibleProjectIds: [],
        hiddenProjectIds: [],
      }),
    };
    const chatAccess = {
      unreadTaskIds: vi.fn().mockResolvedValue(['t-unread-1']),
    };
    const service = new TaskCountersService(repo as never, viewers as never, chatAccess as never);
    const res = await service.counters(USER);

    expect(res).toEqual(expected);
    expect(repo.countSummary).toHaveBeenCalledTimes(1);
    const [, userId, now, unreadIds] = repo.countSummary.mock.calls[0]!;
    expect(userId).toBe('u1');
    expect(now).toBeInstanceOf(Date);
    expect(unreadIds).toEqual(['t-unread-1']);
    expect(repo.countSummary.mock.calls[0]).toHaveLength(4);
  });

  it('TaskCountersService.markViewed кидает 404, если задача невидима', async () => {
    const repo = {
      countSummary: vi.fn(),
      markViewedIfVisible: vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false),
    };
    const viewers = {
      resolve: vi.fn().mockResolvedValue({
        id: 'u1',
        permissions: ['task.view_all'],
        subordinateIds: [],
        visibleProjectIds: [],
        hiddenProjectIds: [],
      }),
    };
    const service = new TaskCountersService(repo as never, viewers as never);

    await expect(service.markViewed(USER, 't1')).resolves.toBeUndefined();
    await expect(service.markViewed(USER, 't-hidden')).rejects.toThrow('Task not found');
  });

  it('TaskCountersRepository.countSummary и markViewedIfVisible корректно мапят SQL-ответ', async () => {
    const prisma = {
      $queryRaw: vi
        .fn()
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([
          {
            action_required: 3,
            unread_messages: 2,
            overdue: 1,
            total_important: 1,
            total_normal: 2,
            total_quiet: 1,
            assignee_important: 1,
            assignee_normal: 1,
            creator_important: 1,
            creator_normal: 0,
            coexecutor_important: 0,
            coexecutor_normal: 1,
            observer_quiet: 1,
          },
        ])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([{ id: 't1' }]),
      taskView: { upsert: vi.fn().mockResolvedValue(undefined) },
    };
    const repo = new TaskCountersRepository(prisma as never);
    const visible = Prisma.sql`TRUE`;

    const empty = await repo.countSummary(visible, 'u1', new Date());
    expect(empty.actionRequired).toBe(0);
    expect(empty.unreadMessages).toBe(0);
    expect(empty.buckets).toEqual(EMPTY_UNREAD_BUCKETS);

    const full = await repo.countSummary(visible, 'u1', new Date(), ['t1', 't2']);
    expect(full.actionRequired).toBe(3);
    expect(full.unreadMessages).toBe(2);
    expect(full.overdue).toBe(1);
    expect(full.buckets).toEqual({ urgent: 0, important: 1, normal: 2, quiet: 1 });
    expect(full.byRole.observer).toEqual({ urgent: 0, important: 0, normal: 0, quiet: 1 });
    const sqlText = (prisma.$queryRaw.mock.calls[0]![0] as readonly string[]).join('?');
    expect(sqlText).toContain('is_overdue');
    expect(sqlText).not.toContain('is_soon');

    expect(await repo.markViewedIfVisible(visible, 't-missing', 'u1')).toBe(false);
    expect(await repo.markViewedIfVisible(visible, 't1', 'u1')).toBe(true);
    expect(prisma.taskView.upsert).toHaveBeenCalledTimes(1);
  });
});
