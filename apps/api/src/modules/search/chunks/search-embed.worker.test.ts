import { describe, expect, it, vi } from 'vitest';
import type { Job } from 'bullmq';

import { SEARCH_EMBED_PRIORITY, type SearchEmbedJobData } from './search-embed.queue.js';
import { SearchEmbedWorker } from './search-embed.worker.js';

const CONV_ID = '11111111-1111-4111-8111-111111111111';

describe('SearchEmbedWorker (#1278)', () => {
  /** Создаёт воркер с моками сервисов и очереди без подключения к Redis. */
  function setup() {
    const embeddings = { isAvailable: vi.fn(() => true) };
    const embedService = { processSource: vi.fn(async () => ({ status: 'updated' })) };
    const chatEpisodeEmbed = {
      processChatEpisode: vi.fn(async () => ({
        status: 'updated' as const,
        embedded: 24,
        skipped: 0,
        deleted: 0,
        hasMore: true,
      })),
      processConversationBackfill: vi.fn(async () => ({ status: 'updated' })),
    };
    const embedQueue = { enqueueChatEpisode: vi.fn(async () => true) };
    const logger = { setContext: vi.fn(), warn: vi.fn() };
    const worker = new SearchEmbedWorker(
      embeddings as never,
      embedService as never,
      chatEpisodeEmbed as never,
      logger as never,
      embedQueue as never,
    );
    return { worker, chatEpisodeEmbed, embedQueue };
  }

  it('при hasMore: true и embedded > 0 ставит быстрый догон (1.5 с) в SearchEmbedQueue', async () => {
    const { worker, embedQueue } = setup();
    const job = {
      data: { kind: 'chat-episode', conversationId: CONV_ID, threadRootId: null },
    } as Job<SearchEmbedJobData>;

    await (worker as unknown as { handleJob(j: Job<SearchEmbedJobData>): Promise<void> }).handleJob(
      job,
    );

    expect(embedQueue.enqueueChatEpisode).toHaveBeenCalledWith({
      conversationId: CONV_ID,
      threadRootId: null,
      delayMs: 1_500,
      priority: SEARCH_EMBED_PRIORITY.fresh,
    });
  });

  it('при hasMore: true и embedded === 0 (активное окно занято) ставит паузу 5 с', async () => {
    const { worker, chatEpisodeEmbed, embedQueue } = setup();
    chatEpisodeEmbed.processChatEpisode.mockResolvedValueOnce({
      status: 'unchanged' as never,
      embedded: 0,
      skipped: 0,
      deleted: 0,
      hasMore: true,
    });
    const job = {
      data: { kind: 'chat-episode', conversationId: CONV_ID, threadRootId: null },
    } as Job<SearchEmbedJobData>;

    await (worker as unknown as { handleJob(j: Job<SearchEmbedJobData>): Promise<void> }).handleJob(
      job,
    );

    expect(embedQueue.enqueueChatEpisode).toHaveBeenCalledWith({
      conversationId: CONV_ID,
      threadRootId: null,
      delayMs: 5_000,
      priority: SEARCH_EMBED_PRIORITY.fresh,
    });
  });

  it('при hasMore !== true догон не планируется', async () => {
    const { worker, chatEpisodeEmbed, embedQueue } = setup();
    chatEpisodeEmbed.processChatEpisode.mockResolvedValueOnce({
      status: 'updated',
      embedded: 3,
      skipped: 0,
      deleted: 0,
    } as never);
    const job = {
      data: { kind: 'chat-episode', conversationId: CONV_ID, threadRootId: null },
    } as Job<SearchEmbedJobData>;

    await (worker as unknown as { handleJob(j: Job<SearchEmbedJobData>): Promise<void> }).handleJob(
      job,
    );

    expect(embedQueue.enqueueChatEpisode).not.toHaveBeenCalled();
  });
});
