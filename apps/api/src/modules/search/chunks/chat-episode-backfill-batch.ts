import type { ChatConversationMeta } from '../../chat/chat-episode-reader.port.js';
import { buildChatEpisodeChunks } from './chat-episode-chunker.js';
import {
  assertChatEmbedNotAborted,
  diffChatChunks,
  messageChunkKey,
  messagesDigest,
  syncChatChunksInBoundedTxs,
  toChunkUpsertItems,
  toMainEpisodeScope,
  type BackfillBatchResult,
  type PendingBackfillEpisode,
} from './chat-episode-embed.helpers.js';
import type { ChatBackfillDeps } from './chat-episode-backfill.runner.js';
import type { PreparedSearchChunk } from './search-chunker.js';
import type { SearchChunksRepository } from './search-chunks.repository.js';

/** Максимум автоматических TOCTOU-повторов на одну пачку бэкфилла. */
const MAX_TOCTOU_RETRIES = 1;
/** Размер страницы курсорной зачистки устаревших ключей основной ленты беседы (I7). */
const MAIN_FEED_PURGE_PAGE_SIZE = 2_000;

/** Параметры коммита одной пачки эпизодов бэкфилла. */
export interface CommitBackfillBatchInput {
  deps: ChatBackfillDeps;
  conversationId: string;
  meta: ChatConversationMeta;
  batchEpisodes: readonly PendingBackfillEpisode[];
  initialChunks: readonly PreparedSearchChunk[];
  activeModel: string;
  vectorCache: Map<string, number[]>;
  seenMainKeys: Set<string>;
  coveredIds: readonly string[];
  signal?: AbortSignal;
  attempt?: number;
}

/** Постранично удаляет устаревшие/шумовые текстовые чанки основной ленты беседы (I7, без пика heap, #1269). */
export async function purgeStaleMainFeedChunks(
  chunksRepo: SearchChunksRepository,
  conversationId: string,
  seenMainKeys: ReadonlySet<string>,
  signal?: AbortSignal,
): Promise<number> {
  assertChatEmbedNotAborted(signal);
  if (!chunksRepo.findMainFeedTextChunkKeysPage) {
    const allMain = await chunksRepo.findMainFeedTextSignatures(conversationId);
    const stale = allMain
      .filter((r) => !r.sourceId || !seenMainKeys.has(messageChunkKey(r.sourceId, r.chunkIndex)))
      .map((r) => r.id);
    if (stale.length > 0) await syncChatChunksInBoundedTxs(chunksRepo, [], stale, signal);
    return stale.length;
  }
  let deleted = 0;
  let afterId: string | null = null;
  for (;;) {
    assertChatEmbedNotAborted(signal);
    const page = await chunksRepo.findMainFeedTextChunkKeysPage(
      conversationId,
      afterId,
      MAIN_FEED_PURGE_PAGE_SIZE,
    );
    if (page.length === 0) break;
    const stale = page
      .filter((r) => !seenMainKeys.has(messageChunkKey(r.sourceId, r.chunkIndex)))
      .map((r) => r.id);
    if (stale.length > 0) {
      await syncChatChunksInBoundedTxs(chunksRepo, [], stale, signal);
      deleted += stale.length;
    }
    const lastId = page[page.length - 1]!.id;
    if (page.length < MAIN_FEED_PURGE_PAGE_SIZE || (afterId !== null && lastId <= afterId)) {
      break;
    }
    afterId = lastId;
  }
  return deleted;
}

/** Коммитит одну пачку эпизодов бэкфилла с TOCTOU-проверкой и фиксацией `seenMainKeys` строго ПОСЛЕ записи. */
export async function commitBackfillBatch(
  input: CommitBackfillBatchInput,
): Promise<BackfillBatchResult> {
  const {
    deps,
    conversationId,
    meta,
    batchEpisodes,
    initialChunks,
    activeModel,
    vectorCache,
    seenMainKeys,
    coveredIds,
    signal,
  } = input;
  const attempt = input.attempt ?? 0;
  assertChatEmbedNotAborted(signal);
  const batchMessages = batchEpisodes.flatMap((ep) => ep.messages);
  const splitBySubBucket = batchEpisodes.some((ep) => ep.splitBySubBucket);
  const allCoveredIds = [...new Set([...coveredIds, ...batchMessages.map((m) => m.id)])];
  const existing = await deps.chunksRepo.findMainFeedTextSignatures(conversationId, allCoveredIds);
  const { toEmbed, deleteIds, skipped } = diffChatChunks(initialChunks, existing, activeModel);

  if (toEmbed.length === 0 && deleteIds.length === 0) {
    for (const chunk of initialChunks) {
      seenMainKeys.add(messageChunkKey(chunk.sourceId, chunk.chunkIndex));
    }
    return { embedded: 0, skipped, deleted: 0, abortedByPrivacy: false, metaLabel: meta.label };
  }

  await deps.computeVectors(toEmbed, vectorCache, signal);
  assertChatEmbedNotAborted(signal);

  const [freshMeta, preloadedMessages] = await Promise.all([
    deps.chatReader.loadConversationMeta(conversationId),
    toEmbed.length > 0
      ? deps.chatReader.loadMainMessagesByIds(conversationId, allCoveredIds)
      : Promise.resolve(null),
  ]);
  if (freshMeta.confidential || freshMeta.deleted) {
    return {
      embedded: 0,
      skipped: 0,
      deleted: await deps.chunksRepo.deleteByConversation(conversationId),
      abortedByPrivacy: true,
    };
  }
  const labelChanged = meta.label !== freshMeta.label;
  const freshMessages =
    preloadedMessages ??
    (labelChanged
      ? await deps.chatReader.loadMainMessagesByIds(conversationId, allCoveredIds)
      : batchMessages);
  const changed =
    labelChanged ||
    (toEmbed.length > 0 && messagesDigest(batchMessages) !== messagesDigest(freshMessages));
  if (changed) {
    if (attempt >= MAX_TOCTOU_RETRIES) {
      throw new Error(
        `Concurrent chat backfill batch update for ${conversationId} after ${attempt + 1} attempts`,
      );
    }
    const rebuiltChunks = buildChatEpisodeChunks(
      toMainEpisodeScope(conversationId, freshMeta, freshMessages, splitBySubBucket),
    );
    const nextEps = freshMessages.length > 0 ? [{ messages: freshMessages, splitBySubBucket }] : [];
    return commitBackfillBatch({
      ...input,
      meta: freshMeta,
      batchEpisodes: nextEps,
      initialChunks: rebuiltChunks,
      coveredIds: allCoveredIds,
      attempt: attempt + 1,
    });
  }

  const upserts = toChunkUpsertItems(toEmbed, activeModel, vectorCache);
  const syncRes = await syncChatChunksInBoundedTxs(deps.chunksRepo, upserts, deleteIds, signal);
  if (syncRes.skippedConfidential > 0) {
    return {
      embedded: 0,
      skipped: 0,
      deleted: await deps.chunksRepo.deleteByConversation(conversationId),
      abortedByPrivacy: true,
    };
  }
  for (const chunk of initialChunks) {
    seenMainKeys.add(messageChunkKey(chunk.sourceId, chunk.chunkIndex));
  }
  return {
    embedded: upserts.length,
    skipped,
    deleted: deleteIds.length,
    abortedByPrivacy: false,
    metaLabel: freshMeta.label,
  };
}
