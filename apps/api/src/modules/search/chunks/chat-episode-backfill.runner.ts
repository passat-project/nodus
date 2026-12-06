import type { PinoLogger } from 'nestjs-pino';

import type { EmbeddingProvider } from '../../../core/ports/embedding-provider.port.js';
import {
  isChatEpisodeBoundary,
  type ChatConversationMeta,
  type ChatEpisodeMessage,
  type ChatEpisodeReader,
} from '../../chat/chat-episode-reader.port.js';
import { buildChatEpisodeChunks, CHAT_EPISODE_GAP_MS } from './chat-episode-chunker.js';
import { commitBackfillBatch, purgeStaleMainFeedChunks } from './chat-episode-backfill-batch.js';
import {
  assertChatEmbedNotAborted,
  backfillConversationThreads,
  CHAT_SYNC_MAX_CHUNKS_PER_TX,
  splitOpenEpisodeOnOverflow,
  toMainEpisodeScope,
  type PendingBackfillEpisode,
} from './chat-episode-embed.helpers.js';
import type { PreparedSearchChunk } from './search-chunker.js';
import type { SearchChunksRepository } from './search-chunks.repository.js';
import type { ProcessSourceEmbedResult } from './search-embed.service.js';

/** Размер страницы чтения основной ленты при потоковом бэкфилле беседы. */
const CONVERSATION_BACKFILL_PAGE_SIZE = 250;
/** Защитный потолок длины одного `openEpisode` (600) и пачки `pendingEpisodes` (500). */
const MAX_OPEN_EPISODE_MESSAGES = 600;
const MAX_PENDING_BATCH_MESSAGES = 500;

/** Зависимости потокового бэкфилла беседы, передаваемые из `ChatEpisodeEmbedService`. */
export interface ChatBackfillDeps {
  chunksRepo: SearchChunksRepository;
  embeddings: EmbeddingProvider;
  chatReader: ChatEpisodeReader;
  logger: PinoLogger;
  computeVectors: (
    toEmbed: readonly PreparedSearchChunk[],
    vectorCache: Map<string, number[]>,
    signal?: AbortSignal,
  ) => Promise<void>;
  processThread: (
    conversationId: string,
    threadRootId: string,
    signal?: AbortSignal,
  ) => Promise<ProcessSourceEmbedResult>;
}

/**
 * Потоковый идемпотентный бэкфилл одной беседы (основная лента + живые и мёртвые треды, #1269):
 * - держит `vectorCache` строго внутри одной пачки (0 утечки heap);
 * - не накапливает шумовые эпизоды (`0` чанков) в `pendingEpisodes`;
 * - обновляет `seenMainKeys` строго ПОСЛЕ подтверждённого коммита пачки;
 * - обходит треды курсором (I7) и ставит водяной знак `markChatBackfillCompleted` в конце.
 */
export async function runConversationBackfill(
  deps: ChatBackfillDeps,
  conversationId: string,
  signal?: AbortSignal,
): Promise<ProcessSourceEmbedResult> {
  assertChatEmbedNotAborted(signal);
  const meta = await deps.chatReader.loadConversationMeta(conversationId);
  if (meta.confidential || meta.deleted) {
    const deleted = await deps.chunksRepo.deleteByConversation(conversationId);
    return { status: 'deleted', embedded: 0, skipped: 0, deleted };
  }
  if (!deps.embeddings.isAvailable()) {
    return { status: 'disabled', embedded: 0, skipped: 0, deleted: 0 };
  }

  const activeModel = deps.embeddings.modelName();
  const currentMeta: ChatConversationMeta = { ...meta };
  let totalEmbedded = 0;
  let totalSkipped = 0;
  let totalDeleted = 0;
  const seenMainKeys = new Set<string>();

  let afterSeq: number | null = null;
  let openEpisode: ChatEpisodeMessage[] = [];
  /** Флаг переполнения (> 600 сообщений) текущего непрерывного эпизода: сбрасывается на каждом `boundary` (#1269). */
  let overflowCurrentEpisode = false;
  let pendingEpisodes: PendingBackfillEpisode[] = [];
  let pendingChunks: PreparedSearchChunk[] = [];
  let pendingMsgCount = 0;

  const deletedResult = (extra = 0): ProcessSourceEmbedResult => ({
    status: 'deleted',
    embedded: totalEmbedded,
    skipped: totalSkipped,
    deleted: totalDeleted + extra,
  });

  const flushPending = async (): Promise<boolean> => {
    if (pendingEpisodes.length === 0) return true;
    const batchEpisodes = pendingEpisodes;
    const batchChunks = pendingChunks;
    pendingEpisodes = [];
    pendingChunks = [];
    pendingMsgCount = 0;
    const res = await commitBackfillBatch({
      deps,
      conversationId,
      meta: { ...currentMeta },
      batchEpisodes,
      initialChunks: batchChunks,
      activeModel,
      vectorCache: new Map(),
      seenMainKeys,
      coveredIds: batchEpisodes.flatMap((ep) => ep.messages.map((m) => m.id)),
      signal,
    });
    totalEmbedded += res.embedded;
    totalSkipped += res.skipped;
    totalDeleted += res.deleted;
    if (res.metaLabel !== undefined) currentMeta.label = res.metaLabel;
    return !res.abortedByPrivacy;
  };

  /** Отправляет завершённый эпизод в буфер пачки и при достижении лимита коммитит её. */
  const pushCompletedEpisode = async (
    episode: ChatEpisodeMessage[],
    splitBySubBucket = false,
  ): Promise<boolean> => {
    const epChunks = buildChatEpisodeChunks(
      toMainEpisodeScope(conversationId, currentMeta, episode, splitBySubBucket),
    );
    if (epChunks.length === 0) return true;
    // Гомогенность пачки по `splitBySubBucket`: смена режима сбрасывает буфер до добавления,
    // чтобы при TOCTOU-повторе обычный эпизод не унаследовал `splitBySubBucket = true` (#1269).
    const regimeChanged =
      pendingEpisodes.length > 0 && pendingEpisodes[0]!.splitBySubBucket !== splitBySubBucket;
    const wouldOverflow =
      pendingChunks.length + epChunks.length > CHAT_SYNC_MAX_CHUNKS_PER_TX ||
      pendingMsgCount + episode.length > MAX_PENDING_BATCH_MESSAGES;
    if (pendingChunks.length > 0 && (regimeChanged || wouldOverflow) && !(await flushPending())) {
      return false;
    }
    pendingEpisodes.push({ messages: episode, splitBySubBucket });
    pendingChunks.push(...epChunks);
    pendingMsgCount += episode.length;
    const reachedLimit =
      pendingChunks.length >= CHAT_SYNC_MAX_CHUNKS_PER_TX ||
      pendingMsgCount >= MAX_PENDING_BATCH_MESSAGES;
    return reachedLimit ? flushPending() : true;
  };

  for (;;) {
    assertChatEmbedNotAborted(signal);
    const page = await deps.chatReader.loadMainFeedBatch(
      conversationId,
      afterSeq,
      CONVERSATION_BACKFILL_PAGE_SIZE,
    );
    if (page.confidential || page.deleted) {
      return deletedResult(await deps.chunksRepo.deleteByConversation(conversationId));
    }
    if (page.conversationLabel !== currentMeta.label) {
      currentMeta.label = page.conversationLabel;
      pendingChunks = pendingEpisodes.flatMap((ep) =>
        buildChatEpisodeChunks(
          toMainEpisodeScope(conversationId, currentMeta, ep.messages, ep.splitBySubBucket),
        ),
      );
    }

    for (const msg of page.messages) {
      const boundary =
        openEpisode.length > 0 &&
        isChatEpisodeBoundary(
          openEpisode[openEpisode.length - 1]!.createdAt,
          msg.createdAt,
          CHAT_EPISODE_GAP_MS,
        );
      if (boundary) {
        if (!(await pushCompletedEpisode(openEpisode, overflowCurrentEpisode))) {
          return deletedResult();
        }
        overflowCurrentEpisode = false;
        openEpisode = [msg];
      } else if (openEpisode.length >= MAX_OPEN_EPISODE_MESSAGES) {
        overflowCurrentEpisode = true;
        const { completed, remainder } = splitOpenEpisodeOnOverflow(openEpisode);
        if (!(await pushCompletedEpisode(completed, true))) return deletedResult();
        openEpisode = [...remainder, msg];
      } else {
        openEpisode.push(msg);
      }
    }

    if (page.nextAfterSeq === null || (afterSeq !== null && page.nextAfterSeq <= afterSeq)) break;
    afterSeq = page.nextAfterSeq;
  }

  if (
    openEpisode.length > 0 &&
    !(await pushCompletedEpisode(openEpisode, overflowCurrentEpisode))
  ) {
    return deletedResult();
  }
  if (!(await flushPending())) return deletedResult();

  // Финальная зачистка устаревших/шумовых текстовых чанков основной ленты беседы (постранично по I7 без пика heap).
  totalDeleted += await purgeStaleMainFeedChunks(
    deps.chunksRepo,
    conversationId,
    seenMainKeys,
    signal,
  );

  const threadRes = await backfillConversationThreads(deps, conversationId, signal);
  totalEmbedded += threadRes.embedded;
  totalSkipped += threadRes.skipped;
  totalDeleted += threadRes.deleted;
  if (threadRes.abortedStatus) {
    return {
      status: threadRes.abortedStatus,
      embedded: totalEmbedded,
      skipped: totalSkipped,
      deleted: totalDeleted,
    };
  }

  // Финальная проверка ADR-0050 перед записью водяного знака: не ставим ложный watermark, если беседа стала секретной (#1269).
  assertChatEmbedNotAborted(signal);
  const finalMeta = await deps.chatReader.loadConversationMeta(conversationId);
  if (finalMeta.confidential || finalMeta.deleted) {
    return deletedResult(await deps.chunksRepo.deleteByConversation(conversationId));
  }
  await deps.chunksRepo.markChatBackfillCompleted?.(conversationId, activeModel);

  const status = totalEmbedded > 0 || totalDeleted > 0 ? 'updated' : 'unchanged';
  return { status, embedded: totalEmbedded, skipped: totalSkipped, deleted: totalDeleted };
}
