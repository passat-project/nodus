import { describe, expect, it, vi } from 'vitest';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { PrismaService } from '../../../core/database/prisma.service.js';
import {
  claimDeadlineSoonTaskNotified,
  claimOverdueTaskNotified,
  queryDeadlineSoonToNotify,
  queryOverdueToNotify,
  queryTasksByIdsWithParticipants,
  updateOverdueNotified,
} from './task-deadline-scan.queries.js';
import { queryIsDescendant, queryLiveAncestorId } from './tasks-tree.queries.js';
import { TasksRepository } from './tasks.repository.js';

/** Собирает минимальный мок транзакции для проверки запросов сканера сроков и дерева задач. */
function makeTx() {
  return {
    task: {
      findMany: vi.fn(async () => []),
      update: vi.fn(async () => ({})),
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
    $executeRaw: vi.fn(async () => 1),
    $queryRaw: vi.fn(async () => [{ id: 'a1' }]),
  };
}

/** Достаёт SQL-строку из аргумента tagged template `Prisma.sql`. */
function sqlText(call: readonly unknown[] | undefined): string {
  return (call?.[0] as { sql?: string } | undefined)?.sql ?? '';
}

describe('task-deadline-scan.queries (#1676)', () => {
  const now = new Date('2026-12-19T12:00:00.000Z');
  const soonEnd = new Date('2026-12-22T12:00:00.000Z');
  const deadline = new Date('2026-12-21T14:00:00.000Z');

  it('queryOverdueToNotify / queryDeadlineSoonToNotify / updateOverdueNotified формируют корректные условия', async () => {
    const tx = makeTx();
    const client = tx as unknown as TransactionClient;

    await queryOverdueToNotify(client, now, 50);
    expect(tx.task.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          deletedAt: null,
          overdueNotifiedAt: null,
          deadline: { lt: now },
        }),
        orderBy: [{ deadline: 'asc' }, { id: 'asc' }],
        take: 50,
      }),
    );

    await queryDeadlineSoonToNotify(client, now, soonEnd, 25);
    expect(tx.task.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          deletedAt: null,
          deadlineSoonNotifiedAt: null,
          overdueNotifiedAt: null,
          deadline: { gt: now, lte: soonEnd },
        }),
        orderBy: [{ deadline: 'asc' }, { id: 'asc' }],
        take: 25,
      }),
    );

    await updateOverdueNotified(client, 't1', now);
    // #1902: техническая метка пишется сырым UPDATE без `updated_at` —
    // Prisma update/updateMany с @updatedAt пересортировывали канбан.
    expect(tx.task.update).not.toHaveBeenCalled();
    expect(tx.task.updateMany).not.toHaveBeenCalled();
    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
    const updateSql = sqlText(tx.$executeRaw.mock.calls[0]);
    expect(updateSql).toContain('UPDATE tasks');
    expect(updateSql).toContain('overdue_notified_at');
    expect(updateSql).not.toContain('updated_at');
  });

  it('claimOverdueTaskNotified и claimDeadlineSoonTaskNotified возвращают false без срока и атомарно захватывают при count=1', async () => {
    const tx = makeTx();
    const client = tx as unknown as TransactionClient;

    expect(
      await claimOverdueTaskNotified(client, { id: 't1', deadline: null, assigneeId: 'u1' }, now),
    ).toBe(false);
    expect(
      await claimDeadlineSoonTaskNotified(
        client,
        { id: 't1', deadline: null, assigneeId: 'u1' },
        now,
      ),
    ).toBe(false);
    // Срок уже наступил/прошёл между выборкой и захватом.
    expect(
      await claimDeadlineSoonTaskNotified(
        client,
        { id: 't1', deadline: now, assigneeId: 'u1' },
        now,
      ),
    ).toBe(false);

    expect(
      await claimOverdueTaskNotified(client, { id: 't1', deadline, assigneeId: 'u1' }, now),
    ).toBe(true);
    expect(
      await claimDeadlineSoonTaskNotified(client, { id: 't1', deadline, assigneeId: 'u1' }, now),
    ).toBe(true);

    // Оба захвата — атомарный UPDATE без `updated_at` и без ORM-обновления (#1902).
    expect(tx.task.updateMany).not.toHaveBeenCalled();
    expect(tx.$executeRaw).toHaveBeenCalledTimes(2);
    const [overdueSql, soonSql] = tx.$executeRaw.mock.calls.map((call) => sqlText(call));
    expect(overdueSql).toContain('SET overdue_notified_at');
    expect(overdueSql).toContain('overdue_notified_at IS NULL');
    expect(overdueSql).not.toContain('updated_at');
    expect(soonSql).toContain('SET deadline_soon_notified_at');
    expect(soonSql).toContain('deadline_soon_notified_at IS NULL');
    expect(soonSql).toContain('overdue_notified_at IS NULL');
    expect(soonSql).not.toContain('updated_at');

    tx.$executeRaw.mockResolvedValueOnce(0);
    expect(
      await claimDeadlineSoonTaskNotified(client, { id: 't1', deadline, assigneeId: 'u1' }, now),
    ).toBe(false);
  });

  it('queryTasksByIdsWithParticipants возвращает [] для пустого списка и запрашивает живые строки иначе', async () => {
    const tx = makeTx();
    const client = tx as unknown as TransactionClient;

    expect(await queryTasksByIdsWithParticipants(client, [])).toEqual([]);
    expect(tx.task.findMany).not.toHaveBeenCalled();

    await queryTasksByIdsWithParticipants(client, ['t1', 't2']);
    expect(tx.task.findMany).toHaveBeenCalledWith({
      where: { id: { in: ['t1', 't2'] }, deletedAt: null },
      include: { participants: true },
    });
  });

  it('TasksRepository делегирует запросы сканера и дерева без изменения контракта', async () => {
    const tx = makeTx();
    const client = tx as unknown as TransactionClient;
    const repo = new TasksRepository({} as PrismaService);

    await repo.findOverdueToNotify(client, now, 10);
    await repo.markOverdueNotified(client, 't1', now);
    await repo.claimOverdueNotified(client, { id: 't1', deadline, assigneeId: 'u1' }, now);
    await repo.findByIdsWithParticipants(client, ['t1']);
    await repo.findDeadlineSoonToNotify(client, now, soonEnd, 10);
    await repo.claimDeadlineSoonNotified(client, { id: 't1', deadline, assigneeId: 'u1' }, now);
    expect(await repo.liveAncestorId(client, 't1')).toBe('a1');
    expect(await repo.isDescendant(client, 'a1', 't1')).toBe(true);

    expect(await queryLiveAncestorId(client, 't1')).toBe('a1');
    expect(await queryIsDescendant(client, 'a1', 't1')).toBe(true);
  });
});
