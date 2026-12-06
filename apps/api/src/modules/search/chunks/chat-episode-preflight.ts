import { messageChunkKey } from './chat-episode-embed.helpers.js';
import type { PreparedSearchChunk } from './search-chunker.js';
import {
  SearchChunkProjectionLagError,
  type SearchChunksRepository,
} from './search-chunks.repository.js';

/** Результат pre-flight проверки якорей эпизода в `search_documents` ДО расхода GPU (#1278). */
export type ChatEpisodePreflightResult =
  | { confidential: true }
  | {
      confidential: false;
      readyToEmbed: PreparedSearchChunk[];
      docReadySet: Set<string> | null;
      hasProjectionLag: boolean;
    };

/**
 * Отбирает неизменившиеся в свежем снимке чанки, чьи векторы уже посчитаны в `vectorCache`
 * и чьи якоря подтверждены в `search_documents` (Progressive Append-Only Commit, #1278).
 */
export function selectReusableChatChunks(
  batchToEmbed: readonly PreparedSearchChunk[],
  freshPrepared: readonly PreparedSearchChunk[],
  vectorCache: ReadonlyMap<string, number[]>,
  docReadySet: ReadonlySet<string> | null,
): PreparedSearchChunk[] {
  const batchKeyToSha = new Map(
    batchToEmbed.map((chunk) => [
      messageChunkKey(chunk.sourceId, chunk.chunkIndex),
      chunk.contentSha256,
    ]),
  );
  return freshPrepared.filter(
    (chunk) =>
      batchKeyToSha.get(messageChunkKey(chunk.sourceId, chunk.chunkIndex)) ===
        chunk.contentSha256 &&
      vectorCache.has(chunk.contentSha256) &&
      (docReadySet === null || docReadySet.has(chunk.sourceId)),
  );
}

/**
 * Pre-flight проверка `search_documents` ДО расхода GPU (#1278):
 * отделяет конфиденциальные (ADR-0050), готовые и ещё не доехавшие по outbox якоря.
 */
export async function preflightChatEpisodeDocs(
  chunksRepo: SearchChunksRepository,
  toEmbed: readonly PreparedSearchChunk[],
): Promise<ChatEpisodePreflightResult> {
  if (toEmbed.length === 0 || typeof chunksRepo.findDocIndexStatus !== 'function') {
    return {
      confidential: false,
      readyToEmbed: [...toEmbed],
      docReadySet: null,
      hasProjectionLag: false,
    };
  }
  // Проверяем `confidential` по всем сообщениям кластера (не только по якорному `sourceId`),
  // чтобы в микро-окне смены приватности текст не попал даже в `embedDocuments` (ADR-0050, #1278).
  const checkIds = toEmbed.flatMap((chunk) => [chunk.sourceId, ...(chunk.clusterMessageIds ?? [])]);
  const status = await chunksRepo.findDocIndexStatus('message', checkIds);
  if (status.confidential.size > 0) return { confidential: true };
  const readyToEmbed = toEmbed.filter((chunk) => status.ready.has(chunk.sourceId));
  if (readyToEmbed.length === 0) {
    throw new SearchChunkProjectionLagError(
      `Chat episode projection lag before GPU: ${toEmbed.length} anchor(s) missing in search_documents`,
    );
  }
  return {
    confidential: false,
    readyToEmbed,
    docReadySet: status.ready,
    hasProjectionLag: readyToEmbed.length < toEmbed.length,
  };
}
