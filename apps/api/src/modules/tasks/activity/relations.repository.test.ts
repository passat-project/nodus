import { describe, expect, it, vi } from 'vitest';

import { RelationsRepository } from './relations.repository.js';

const T1 = '00000000-0000-4000-8000-000000000001';
const T2 = '00000000-0000-4000-8000-000000000002';
const ACTOR = '00000000-0000-4000-8000-000000000009';

describe('RelationsRepository (W3-23)', () => {
  it('listOutgoing и listIncoming ограничивают выборку take: 200', async () => {
    const findMany = vi.fn().mockResolvedValue([]);
    const repo = new RelationsRepository({ taskRelation: { findMany } } as never);

    await repo.listOutgoing(T1, { deletedAt: null });
    await repo.listIncoming(T1, { deletedAt: null });

    expect(findMany).toHaveBeenNthCalledWith(1, expect.objectContaining({ take: 200 }));
    expect(findMany).toHaveBeenNthCalledWith(2, expect.objectContaining({ take: 200 }));
  });

  it('lockRelationsGraph использует $executeRaw (не $queryRaw)', async () => {
    const tx = {
      $executeRaw: vi.fn().mockResolvedValue(1),
      $queryRaw: vi.fn(),
    };
    const repo = new RelationsRepository({} as never);

    await repo.lockRelationsGraph(tx as never);

    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
    expect(tx.$queryRaw).not.toHaveBeenCalled();
  });

  it('reachesByOrderKinds использует WITH RECURSIVE с UNION без UNION ALL', async () => {
    const tx = {
      $queryRaw: vi.fn().mockResolvedValue([{ task_id: T1 }]),
    };
    const repo = new RelationsRepository({} as never);

    const reached = await repo.reachesByOrderKinds(tx as never, T2, T1);
    expect(reached).toBe(true);
    const sqlObj = tx.$queryRaw.mock.calls[0]![0] as { strings?: readonly string[] };
    const sqlText = (sqlObj.strings ?? []).join(' ');
    expect(sqlText).toContain('WITH RECURSIVE reach(task_id)');
    expect(sqlText).toContain('UNION');
    expect(sqlText).not.toContain('UNION ALL');
  });

  it('ensure атомарно вставляет через ON CONFLICT DO NOTHING RETURNING id', async () => {
    const tx = {
      taskRelation: { findUnique: vi.fn().mockResolvedValue(null) },
      $queryRaw: vi
        .fn()
        .mockResolvedValueOnce([{ id: 'rel-1' }])
        .mockResolvedValueOnce([]),
    };
    const repo = new RelationsRepository({} as never);

    const first = await repo.ensure(tx as never, {
      fromTaskId: T1,
      toTaskId: T2,
      kind: 'blocks',
      createdBy: ACTOR,
    });
    const second = await repo.ensure(tx as never, {
      fromTaskId: T1,
      toTaskId: T2,
      kind: 'blocks',
      createdBy: ACTOR,
    });

    expect(first).toBe(true);
    expect(second).toBe(false);
    const sqlObj = tx.$queryRaw.mock.calls[0]![0] as { strings?: readonly string[] };
    const sqlText = (sqlObj.strings ?? []).join(' ');
    expect(sqlText).toContain('ON CONFLICT (from_task_id, to_task_id, kind) DO NOTHING');
    expect(sqlText).toContain('RETURNING id');
  });

  it('ensure для kind === relates проверяет обратную пару и возвращает false без вставки', async () => {
    const tx = {
      taskRelation: { findUnique: vi.fn().mockResolvedValue({ id: 'rev-1' }) },
      $queryRaw: vi.fn(),
    };
    const repo = new RelationsRepository({} as never);

    const created = await repo.ensure(tx as never, {
      fromTaskId: T1,
      toTaskId: T2,
      kind: 'relates',
      createdBy: ACTOR,
    });

    expect(created).toBe(false);
    expect(tx.taskRelation.findUnique).toHaveBeenCalledWith({
      where: {
        fromTaskId_toTaskId_kind: { fromTaskId: T2, toTaskId: T1, kind: 'relates' },
      },
      select: { id: true },
    });
    expect(tx.$queryRaw).not.toHaveBeenCalled();
  });
});
