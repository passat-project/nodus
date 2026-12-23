import { describe, expect, it, vi } from 'vitest';
import { Permission, type AuthUser } from '@nodus/contracts';

import { encodeCursor } from '../../../core/pagination/cursor.util.js';
import { LettersQueryService } from './letters-query.service.js';

const USER: AuthUser = {
  id: '00000000-0000-4000-8000-000000000001',
  email: 'u@nodus.by',
  displayName: 'Иван',
  permissions: [Permission.CORRESPONDENCE_REGISTER],
};
const L1 = '10000000-0000-4000-8000-000000000001';

/** Создаёт `LettersQueryService` с моками для проверки fallback раскладки в `list` (#1807). */
function makeService() {
  const row = { id: L1, registeredAt: new Date('2026-12-01T10:00:00.000Z') };
  const repo = {
    list: vi.fn().mockResolvedValue([]),
    attachmentCounts: vi.fn().mockResolvedValue(new Map()),
    viewedLetterIds: vi.fn().mockResolvedValue(new Set()),
    replyTos: vi.fn().mockResolvedValue(new Map()),
    visibilityRows: vi.fn().mockResolvedValue([]),
    participantsOf: vi.fn().mockResolvedValue([]),
  };
  const mapper = {
    toListItems: vi.fn(async (rows: { id: string }[]) => rows.map((r) => ({ id: r.id }))),
  };
  const counterparties = { searchIds: vi.fn().mockResolvedValue([]) };
  const holders = { heldLetterIds: vi.fn().mockResolvedValue(new Set()) };

  const service = new LettersQueryService(
    repo as never,
    {} as never,
    mapper as never,
    {} as never,
    counterparties as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    holders as never,
    {} as never,
  );
  return { service, repo, counterparties, row };
}

describe('LettersQueryService.list — fallback раскладки (#1807)', () => {
  it('при пустой выдаче переключает раскладку и повторяет поиск контрагентов', async () => {
    const { service, repo, counterparties, row } = makeService();
    repo.list.mockResolvedValueOnce([]).mockResolvedValueOnce([row]);

    const res = await service.list(USER, { box: 'incoming', limit: 20, search: 'ghbdtn' });

    expect(res.items).toEqual([{ id: L1 }]);
    expect(counterparties.searchIds).toHaveBeenCalledTimes(2);
    expect(counterparties.searchIds).toHaveBeenNthCalledWith(1, 'ghbdtn', 50);
    expect(counterparties.searchIds).toHaveBeenNthCalledWith(2, 'привет', 50);
    expect(repo.list).toHaveBeenCalledTimes(2);
  });

  it('при успешном поиске делает ровно один вызов без повтора', async () => {
    const { service, repo, counterparties, row } = makeService();
    repo.list.mockResolvedValueOnce([row]);

    const res = await service.list(USER, { box: 'incoming', limit: 20, search: 'привет' });

    expect(res.items).toEqual([{ id: L1 }]);
    expect(counterparties.searchIds).toHaveBeenCalledTimes(1);
    expect(repo.list).toHaveBeenCalledTimes(1);
  });

  it('на 2-й странице (cursor) делает probe с limit=1 без курсора перед fallback', async () => {
    const { service, repo, row } = makeService();
    const cursor = encodeCursor({ at: '2026-12-01T10:00:00.000Z', id: L1 });
    repo.list.mockResolvedValueOnce([]).mockResolvedValueOnce([]).mockResolvedValueOnce([row]);

    const res = await service.list(USER, { box: 'incoming', limit: 20, cursor, search: 'ghbdtn' });

    expect(res.items).toEqual([{ id: L1 }]);
    expect(repo.list).toHaveBeenCalledTimes(3);
    expect(repo.list).toHaveBeenNthCalledWith(2, expect.anything(), 'registeredAt', undefined, 1);
  });
});
