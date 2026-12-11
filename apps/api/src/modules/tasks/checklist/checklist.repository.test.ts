import { describe, expect, it, vi } from 'vitest';

import { ChecklistRepository } from './checklist.repository.js';
import { ChecklistService } from './checklist.service.js';

describe('ChecklistRepository (#1448)', () => {
  it('append генерирует валидный sortOrder даже после битого ключа с хвостовым 0', async () => {
    const findFirst = vi.fn().mockResolvedValue({ sortOrder: 'a0000010' });
    const create = vi.fn().mockImplementation(({ data }) => Promise.resolve({ id: 'i1', ...data }));
    const tx = { taskChecklistItem: { findFirst, create } };

    const item = await new ChecklistRepository().append(tx as never, 'task-1', 'Пункт');

    expect(item.sortOrder > 'a0000010').toBe(true);
    expect(item.sortOrder.endsWith('0')).toBe(false);
  });

  it('keyAt при index = 0 и при дублях ключей не падает с 500', async () => {
    const repo = new ChecklistRepository();

    const tx0 = {
      taskChecklistItem: {
        findMany: vi.fn().mockResolvedValue([{ sortOrder: 'a0000010' }]),
      },
    };
    const k0 = await repo.keyAt(tx0 as never, 'task-1', 'item-self', 0);
    expect(k0 < 'a0000010').toBe(true);
    expect(k0.endsWith('0')).toBe(false);

    const txDup = {
      taskChecklistItem: {
        findMany: vi.fn().mockResolvedValue([{ sortOrder: 'V' }, { sortOrder: 'V' }]),
        findFirst: vi.fn().mockResolvedValue({ sortOrder: 'm' }),
      },
    };
    const kDup = await repo.keyAt(txDup as never, 'task-1', 'item-self', 1);
    expect('V' < kDup && kDup < 'm').toBe(true);
  });

  it('recount сначала берёт FOR UPDATE блокировку задачи, затем считает и обновляет счётчики', async () => {
    const order: string[] = [];
    const tx = {
      $queryRaw: vi.fn().mockImplementation(async () => {
        order.push('lock');
        return [{ id: 'task-1' }];
      }),
      taskChecklistItem: {
        count: vi.fn().mockImplementation(async ({ where }) => {
          order.push(where.done ? 'count_done' : 'count_total');
          return where.done ? 2 : 3;
        }),
      },
      task: {
        update: vi.fn().mockImplementation(async () => {
          order.push('update');
          return {};
        }),
      },
    };

    const counts = await new ChecklistRepository().recount(tx as never, 'task-1');

    expect(counts).toEqual({ total: 3, done: 2 });
    expect(order[0]).toBe('lock');
    expect(order[order.length - 1]).toBe('update');
  });
});

describe('ChecklistService: сериализация мутаций под lockTask (#1448)', () => {
  const row = {
    id: 'task-1',
    number: 1,
    creatorId: 'u1',
    assigneeId: 'u1',
    participants: [],
  };
  const user = { id: 'u1', permissions: [] } as never;

  function setup() {
    const calls: string[] = [];
    const repo = {
      lockTask: vi.fn().mockImplementation(async () => {
        calls.push('lockTask');
      }),
      append: vi.fn().mockImplementation(async () => {
        calls.push('append');
        return { id: 'i1', text: 'A', done: false };
      }),
      findInTask: vi.fn().mockImplementation(async () => {
        calls.push('findInTask');
        return { id: 'i1', text: 'A', done: false };
      }),
      update: vi.fn().mockImplementation(async () => {
        calls.push('update');
        return { id: 'i1', text: 'A', done: true };
      }),
      removeFromTask: vi.fn().mockImplementation(async () => {
        calls.push('remove');
        return 1;
      }),
      recount: vi.fn().mockResolvedValue({ total: 1, done: 1 }),
    };
    const service = new ChecklistService(
      { run: (fn: (tx: unknown) => Promise<unknown>) => fn({}) } as never,
      { emit: vi.fn().mockResolvedValue(undefined) } as never,
      { visibleRow: vi.fn().mockResolvedValue(row) } as never,
      repo as never,
    );
    return { service, calls };
  }

  it('берёт lockTask в начале add, update и remove', async () => {
    const a = setup();
    await a.service.add(user, 'task-1', { text: 'A' });
    expect(a.calls.slice(0, 2)).toEqual(['lockTask', 'append']);

    const u = setup();
    await u.service.update(user, 'task-1', 'i1', { done: true });
    expect(u.calls.slice(0, 3)).toEqual(['lockTask', 'findInTask', 'update']);

    const r = setup();
    await r.service.remove(user, 'task-1', 'i1');
    expect(r.calls.slice(0, 2)).toEqual(['lockTask', 'remove']);
  });
});
