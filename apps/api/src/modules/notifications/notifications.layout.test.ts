import { beforeEach, describe, expect, it, vi } from 'vitest';

import { NotificationsService } from './notifications.service.js';

const USER = '00000000-0000-4000-8000-000000000001';
const NOTIF_ID = '00000000-0000-4000-8000-0000000000n1';
const makeRow = () => ({ id: NOTIF_ID, seq: BigInt(15) });

describe('NotificationsService.list — автосмена раскладки (#1807)', () => {
  const repo = { list: vi.fn(), toDtos: vi.fn() };
  const service = new NotificationsService(
    repo as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
  );

  beforeEach(() => {
    vi.clearAllMocks();
    repo.toDtos.mockImplementation(async (rows: Array<{ id: string }>) =>
      rows.map((r) => ({ id: r.id })),
    );
  });

  it('обычный успешный поиск по q → ровно 1 вызов repo.list без повтора', async () => {
    repo.list.mockResolvedValueOnce({ rows: [makeRow()], hasMore: false });
    const page = await service.list(USER, { filter: 'all', limit: 20, q: 'привет' });
    expect(page.items).toEqual([{ id: NOTIF_ID }]);
    expect(repo.list).toHaveBeenCalledTimes(1);
  });

  it('0 результатов → fallback раскладкой; на 2-й странице с курсором probe limit=1', async () => {
    repo.list
      .mockResolvedValueOnce({ rows: [], hasMore: false })
      .mockResolvedValueOnce({ rows: [makeRow()], hasMore: false });
    const fallback = await service.list(USER, { filter: 'all', limit: 20, q: 'ghbdtn' });
    expect(fallback.items).toEqual([{ id: NOTIF_ID }]);
    expect(repo.list).toHaveBeenNthCalledWith(2, USER, expect.objectContaining({ q: 'привет' }));

    vi.clearAllMocks();
    repo.list
      .mockResolvedValueOnce({ rows: [], hasMore: false })
      .mockResolvedValueOnce({ rows: [makeRow()], hasMore: false });
    const page2 = await service.list(USER, { filter: 'all', limit: 20, cursor: '10', q: 'ghbdtn' });
    expect(page2.items).toEqual([]);
    expect(repo.list).toHaveBeenCalledTimes(2);
    expect(repo.list).toHaveBeenNthCalledWith(
      2,
      USER,
      expect.objectContaining({ q: 'ghbdtn', cursor: undefined, limit: 1 }),
    );
  });

  it('инкрементальная дельта (afterSeq !== undefined) не запускает fallback', async () => {
    repo.list.mockResolvedValueOnce({ rows: [], hasMore: false });
    const delta = await service.list(USER, { filter: 'all', limit: 20, afterSeq: 5, q: 'ghbdtn' });
    expect(delta.items).toEqual([]);
    expect(repo.list).toHaveBeenCalledTimes(1);
  });
});
