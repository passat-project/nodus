import { describe, expect, it, vi } from 'vitest';

import { fetchThreadScopeSelection } from './chat-episode-thread.repository.js';

const CONV_ID = '11111111-1111-4111-8111-111111111111';
const USER_1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

/** Создаёт сырую строку Prisma-сообщения для тестов `fetchThreadScopeSelection`. */
function rawReply(id: string, seq: number, minute: number, text: string, threadRootId: string) {
  return {
    id,
    conversationId: CONV_ID,
    seq: BigInt(seq),
    authorId: USER_1,
    text,
    threadRootId,
    createdAt: new Date(Date.UTC(2026, 11, 6, 10, 0, 0) + minute * 60_000),
    editedAt: null,
    deletedAt: null,
    obliterated: false,
    attachments: [],
  };
}

describe('fetchThreadScopeSelection (#1269)', () => {
  it('в длинном треде (>400) правка ответа в обрезаемом префиксе делегируется в pivot-окно и игнорирует ранний стикер при isHead', async () => {
    const rootId = '00000000-0000-4000-8000-000000000100';
    const pivotId = '00000000-0000-4000-8000-000000000180';
    const tail401 = Array.from({ length: 401 }, (_, i) =>
      rawReply(
        i === 350 ? pivotId : `r-${450 - i}`,
        450 - i,
        i < 300 ? 115 - i * 0.1 : 55 - (i - 300) * 0.1,
        `Ответ ${450 - i}`,
        rootId,
      ),
    );
    const pivotRow = rawReply(pivotId, 100, 10, 'Отредактированный ранний ответ в треде', rootId);
    const earlySticker = {
      ...rawReply('r-sticker', 10, 5, '', rootId),
      attachments: [{ name: 'st.webp', kind: 'sticker', transcriptText: null }],
    };
    const prisma = {
      message: {
        findUnique: vi.fn(async () => ({
          conversationId: CONV_ID,
          threadRootId: rootId,
          seq: pivotRow.seq,
          createdAt: pivotRow.createdAt,
        })),
        findMany: vi
          .fn()
          .mockResolvedValueOnce(tail401)
          .mockResolvedValueOnce([pivotRow])
          // `hasEarlierIndexableReply` видит только ранний стикер → `isHead = true`!
          .mockResolvedValueOnce([earlySticker]),
      },
    };
    const sel = await fetchThreadScopeSelection(prisma as never, CONV_ID, rootId, {
      pivotMessageId: pivotId,
    });
    expect(sel.rows.map((r) => r.id)).toEqual([pivotId]);
    expect(sel.isThreadHead).toBe(true);
    expect(sel.attachRoot).toBe(true);
  });

  it('тред из 450 непрерывных ответов в одном часе расширяет выборку до 600 без ложного splitBySubBucket', async () => {
    const rootId = '00000000-0000-4000-8000-000000000300';
    const all450Desc = Array.from({ length: 450 }, (_, i) =>
      rawReply(`r-${450 - i}`, 450 - i, 50 - i * 0.08, `Ответ ${450 - i}`, rootId),
    );
    const prisma = {
      message: {
        findMany: vi
          .fn()
          .mockResolvedValueOnce(all450Desc.slice(0, 401))
          .mockResolvedValueOnce(all450Desc),
      },
    };
    const sel = await fetchThreadScopeSelection(prisma as never, CONV_ID, rootId);
    expect(sel.truncated).toBe(false);
    expect(sel.splitBySubBucket).toBeUndefined();
    expect(sel.attachRoot).toBe(true);
    expect(sel.rows).toHaveLength(450);
  });

  it('mergeRecentDroppedEpisode на 600+ ответах при захвате начала треда (и раннего стикера) сохраняет attachRoot и isThreadHead (#1269)', async () => {
    const rootId = '00000000-0000-4000-8000-000000000400';
    // 610 ответов: r-1..r-580 в 10:00..10:50, затем r-581..r-610 в 11:00..11:03 (граница UTC-часа, дельта 10 мин ≤ 30 мин!).
    // При take=400 и take=600 `hasMore = true` → на 600 срабатывает `mergeRecentDroppedEpisode`, догружая r-1..r-580 до начала треда.
    const all610Desc = Array.from({ length: 610 }, (_, idx) => {
      const n = 610 - idx;
      const minute = n > 580 ? 60 + (n - 581) * 0.1 : 50 - (580 - n) * 0.08;
      return rawReply(`r-${n}`, n + 10, minute, `Ответ ${n}`, rootId);
    });
    const earlySticker = {
      ...rawReply('r-early-sticker', 2, 1, '', rootId),
      attachments: [{ name: 'st.webp', kind: 'sticker', transcriptText: null }],
    };
    const droppedLast = all610Desc.find((r) => r.id === 'r-580')!;
    const prisma = {
      message: {
        findUnique: vi.fn(async () => ({
          conversationId: CONV_ID,
          threadRootId: rootId,
          seq: droppedLast.seq,
          createdAt: droppedLast.createdAt,
        })),
        findMany: vi
          .fn()
          // 1-й проход: take=400 (+1)
          .mockResolvedValueOnce(all610Desc.slice(0, 401))
          // 2-й проход: take=600 (+1)
          .mockResolvedValueOnce(all610Desc.slice(0, 601))
          // Догрузка в `mergeRecentDroppedEpisode` (весь 10-й час в ASC, ≤ 600 индексируемых)
          .mockResolvedValueOnce([...all610Desc.slice(30)].reverse())
          // `findPriorIndexableMessage` перед r-1 видит только стикер → `isHead = true`!
          .mockResolvedValueOnce([earlySticker]),
      },
    };
    const sel = await fetchThreadScopeSelection(prisma as never, CONV_ID, rootId);
    expect(sel.isThreadHead).toBe(true);
    expect(sel.attachRoot).toBe(true);
    expect(sel.rows[0]?.id).toBe('r-1');
    expect(sel.rows[sel.rows.length - 1]?.id).toBe('r-610');
  });
});
