import { describe, expect, it, vi } from 'vitest';

import { encodeCursor } from '../../../core/pagination/cursor.util.js';
import type { FavoriteRow } from './favorites.repository.js';
import { FavoritesService } from './favorites.service.js';

const ME = '00000000-0000-4000-8000-000000000001';

const makeRow = (messageId: string): FavoriteRow =>
  ({
    userId: ME,
    messageId,
    conversationId: '00000000-0000-4000-8000-0000000000c1',
    labels: [],
    createdAt: new Date('2026-10-04T01:00:00.000Z'),
  }) as unknown as FavoriteRow;

describe('FavoritesService.list — автосмена раскладки (#1807)', () => {
  it('успешный поиск по q → 1 вызов; при 0 результатов → fallback раскладки; с курсором → probe limit=1', async () => {
    const favorites = { list: vi.fn() };
    const cards = {
      toDtos: vi.fn((rows: FavoriteRow[]) => rows.map((r) => ({ messageId: r.messageId }))),
    };
    const service = new FavoritesService(
      favorites as never,
      cards as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    favorites.list.mockResolvedValueOnce({ rows: [makeRow('m-direct')], nextCursor: null });
    const direct = await service.list(ME, { limit: 20, q: 'привет' });
    expect(direct.items).toEqual([{ messageId: 'm-direct' }]);
    expect(favorites.list).toHaveBeenCalledTimes(1);

    favorites.list.mockReset();
    favorites.list
      .mockResolvedValueOnce({ rows: [], nextCursor: null })
      .mockResolvedValueOnce({ rows: [makeRow('m-fallback')], nextCursor: null });
    const fallback = await service.list(ME, { limit: 20, q: 'ghbdtn' });
    expect(fallback.items).toEqual([{ messageId: 'm-fallback' }]);
    expect(favorites.list).toHaveBeenNthCalledWith(
      2,
      ME,
      expect.objectContaining({ q: 'привет' }),
      null,
    );

    favorites.list.mockReset();
    const cursor = encodeCursor({
      t: '2026-10-04T01:00:00.000Z',
      id: '00000000-0000-4000-8000-000000000001',
    });
    favorites.list
      .mockResolvedValueOnce({ rows: [], nextCursor: null })
      .mockResolvedValueOnce({ rows: [makeRow('m-first')], nextCursor: null });
    const blocked = await service.list(ME, { limit: 20, cursor, q: 'ghbdtn' });
    expect(blocked.items).toEqual([]);
    expect(favorites.list).toHaveBeenCalledTimes(2);
    expect(favorites.list).toHaveBeenNthCalledWith(
      2,
      ME,
      expect.objectContaining({ q: 'ghbdtn', limit: 1 }),
      null,
    );
  });
});
