import { describe, expect, it, vi } from 'vitest';

import { DuplicateTaskSourceError, TasksRepository, type NewTaskData } from './tasks.repository.js';

const DATA = {
  title: 'T',
  sourceId: 'm1',
  source: 'chat_message',
  participants: [{ userId: 'u', role: 'observer', muted: true }],
} as unknown as NewTaskData;

const unique = Object.assign(new Error('Unique constraint failed'), { code: 'P2002' });

describe('TasksRepository.create', () => {
  it('участники — вложенным созданием того же INSERT', async () => {
    const create = vi.fn().mockResolvedValue({ id: 't1' });
    await new TasksRepository({} as never).create(DATA, { task: { create } } as never);
    expect(create).toHaveBeenCalledWith({
      data: {
        title: 'T',
        sourceId: 'm1',
        source: 'chat_message',
        customFields: {},
        // Замки окна создания (#496): карта в той же строке.
        fieldLocks: {},
        participants: { create: DATA.participants },
      },
    });
  });

  it('P2002 у задачи с источником → DuplicateTaskSourceError (дедуп «В задачу»)', async () => {
    const tx = { task: { create: vi.fn().mockRejectedValue(unique) } };
    await expect(new TasksRepository({} as never).create(DATA, tx as never)).rejects.toBeInstanceOf(
      DuplicateTaskSourceError,
    );
  });

  it('P2002 у ручной задачи — исходная ошибка (дедупа нет)', async () => {
    const tx = { task: { create: vi.fn().mockRejectedValue(unique) } };
    await expect(
      new TasksRepository({} as never).create({ ...DATA, sourceId: null }, tx as never),
    ).rejects.toBe(unique);
  });
});

describe('TasksRepository.stageKeyAt (#1448)', () => {
  it('берёт advisory-лок стадии, фильтрует deletedAt: null и не падает на хвостовом 0', async () => {
    const $executeRaw = vi.fn().mockResolvedValue(1);
    const findFirst = vi.fn().mockResolvedValue({ stageOrder: 'a0000010' });
    const tx = { $executeRaw, task: { findFirst } };

    const key = await new TasksRepository({} as never).stageKeyAt(tx as never, 'st-1', 0, 't-self');

    expect($executeRaw).toHaveBeenCalledTimes(1);
    expect(findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { stageId: 'st-1', deletedAt: null, id: { not: 't-self' } },
      }),
    );
    expect(key < 'a0000010').toBe(true);
    expect(key.endsWith('0')).toBe(false);
  });

  it('при дубле ключей соседей перешагивает к следующему строго большему ключу без 500', async () => {
    const $executeRaw = vi.fn().mockResolvedValue(1);
    const findMany = vi.fn().mockResolvedValue([{ stageOrder: 'V' }, { stageOrder: 'V' }]);
    const findFirst = vi.fn().mockResolvedValue({ stageOrder: 'k' });
    const tx = { $executeRaw, task: { findMany, findFirst } };

    const key = await new TasksRepository({} as never).stageKeyAt(tx as never, 'st-1', 1);

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { stageId: 'st-1', deletedAt: null } }),
    );
    expect(findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { stageId: 'st-1', deletedAt: null, stageOrder: { gt: 'V' } },
      }),
    );
    expect('V' < key && key < 'k').toBe(true);
  });
});
