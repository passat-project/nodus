import { describe, expect, it, vi } from 'vitest';

import { FavoriteSourcesRepository } from './favorite-sources.repository.js';

describe('FavoriteSourcesRepository.sourcesSummary', () => {
  /** Голосовое — это вложение `kind='voice'` с аудио-MIME; фильтр только
   *  `kind='file' AND mime LIKE 'audio/%'` его терял: карточка в «Избранном»
   *  есть, а счётчик «Аудио» её не видит (#1183). */
  it('голосовые вложения считаются в категории «Аудио»', async () => {
    const queryRaw = vi.fn<(sql: unknown) => Promise<unknown[]>>(async () => [
      {
        image_count: 0n,
        video_count: 0n,
        audio_count: 1n,
        document_count: 0n,
        link_count: 0n,
        notes_count: 0n,
        notes_last: null,
      },
    ]);
    const repo = new FavoriteSourcesRepository({ $queryRaw: queryRaw } as never);

    const summary = await repo.sourcesSummary('u1');

    expect(summary.counts.audio).toBe(1);
    const sqlArg = queryRaw.mock.calls[0]?.[0] as { strings?: string[] } | undefined;
    expect(sqlArg?.strings?.join(' ')).toContain(
      "a.kind = 'voice' OR (a.kind = 'file' AND a.mime LIKE 'audio/%')",
    );
  });
});
