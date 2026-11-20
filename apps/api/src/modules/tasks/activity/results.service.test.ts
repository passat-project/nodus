import { describe, expect, it, vi } from 'vitest';
import type { AuthUser } from '@nodus/contracts';

import { ResultsService } from './results.service.js';

/** Результат из карточки — тот же результат участника для сбора (#965). */

const TASK = {
  id: 't1',
  number: 1,
  creatorId: 'creator',
  assigneeId: 'u1',
  participants: [],
};

const USER = { id: 'u1', displayName: 'Иван', permissions: [] } as unknown as AuthUser;

function setup() {
  const repo = { listRecent: vi.fn(), findCurrent: vi.fn() };
  const txRunner = { run: vi.fn(async (fn: (tx: unknown) => unknown) => fn({})) };
  const query = { visibleRow: vi.fn(async () => TASK) };
  const revisions = {
    create: vi.fn(async () => ({
      result: { id: 'r1', text: 'Итог', createdAt: new Date('2026-11-20T10:00:00Z') },
      fileCount: 2,
    })),
  };
  const profiles = {
    findRefs: vi.fn(async () => [{ id: 'u1', displayName: 'Иван', avatarUrl: null }]),
  };
  const messages = { taskMessages: vi.fn(async () => []) };
  const press = { syncResult: vi.fn(async () => void 0) };
  const service = new ResultsService(
    repo as never,
    txRunner as never,
    query as never,
    revisions as never,
    profiles as never,
    messages as never,
    press as never,
  );
  return { service, query, revisions, messages, press };
}

describe('ResultsService: результат карточки и отметка сбора (#965)', () => {
  it('сохранённый результат обновляет отметку автора в открытом раунде', async () => {
    const { service, press } = setup();
    const result = await service.add(USER, 't1', { text: 'Итог', messageIds: [] });

    expect(result.text).toBe('Итог');
    expect(press.syncResult).toHaveBeenCalledWith(
      {},
      't1',
      'u1',
      expect.objectContaining({
        text: 'Итог',
        fileCount: 2,
        minutes: null,
        date: null,
      }),
    );
  });

  it('без права писать результат — 403 и без синхронизации отметки', async () => {
    const { service, query, press } = setup();
    query.visibleRow.mockResolvedValueOnce({
      ...TASK,
      creatorId: 'someone',
      assigneeId: 'someone',
    } as never);
    const stranger = { id: 'u2', displayName: 'Пётр', permissions: [] } as unknown as AuthUser;

    await expect(
      service.add(stranger, 't1', { text: 'Итог', messageIds: [] }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(press.syncResult).not.toHaveBeenCalled();
  });
});
