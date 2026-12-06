import { createHash } from 'node:crypto';

import {
  CHAT_EPISODE_SUB_BUCKET_MS,
  type ChatConversationMeta,
  type ChatEpisodeMessage,
  type ChatEpisodeReader,
  type ChatEpisodeScopeSnapshot,
} from '../../chat/chat-episode-reader.port.js';
import type { PreparedSearchChunk } from './search-chunker.js';
import type {
  SearchChunksRepository,
  SearchChunkSignature,
  SearchChunkUpsertItem,
} from './search-chunks.repository.js';
import type { ProcessSourceEmbedResult } from './search-embed.service.js';

/** Эпизод в буфере бэкфилла с флагом 10-мин подбакетов. */
export interface PendingBackfillEpisode {
  messages: ChatEpisodeMessage[];
  splitBySubBucket: boolean;
}

/** Итог коммита одной пачки эпизодов бэкфилла. */
export interface BackfillBatchResult {
  embedded: number;
  skipped: number;
  deleted: number;
  abortedByPrivacy: boolean;
  metaLabel?: string;
}

/** Максимум чанков на одну транзакцию `syncSourceChunks` (укладывается в 30-с таймаут HNSW). */
export const CHAT_SYNC_MAX_CHUNKS_PER_TX = 40;
/** Максимум удаляемых ID за одну транзакцию зачистки чанков (исключает долгий lock при массовом сбросе). */
export const CHAT_DELETE_MAX_IDS_PER_TX = 200;
/** Размер страницы курсорного обхода корней тредов беседы (I7). */
const THREAD_ROOTS_PAGE_SIZE = 500;

/** Составной ключ текстового чанка сообщения `(sourceId:chunkIndex)`. */
export function messageChunkKey(sourceId: string, chunkIndex: number): string {
  return `${sourceId}:${chunkIndex}`;
}

/** Сравнивает два массива UUID кластера на точное совпадение порядка и состава. */
function sameClusterIds(
  a: readonly string[] | undefined,
  b: readonly string[] | undefined,
): boolean {
  const left = a ?? [];
  const right = b ?? [];
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i++) {
    if (left[i] !== right[i]) return false;
  }
  return true;
}

/** Добавляет отпечаток одного сообщения в SHA-256 (включая `authorName` и `attachmentNames`, #1269). */
function updateMessageHash(hash: ReturnType<typeof createHash>, msg: ChatEpisodeMessage): void {
  hash
    .update(msg.id)
    .update(':')
    .update(String(msg.updatedAt.getTime()))
    .update(':')
    .update(msg.authorName)
    .update(':')
    .update(msg.primaryText)
    .update(':')
    .update(msg.attachmentNames.join(','))
    .update('\0');
}

/** Вычисляет контрольный SHA-256 отпечаток снимка скоупа для TOCTOU-проверки (вкл. все флаги фазы, #1269). */
export function scopeDigest(scope: ChatEpisodeScopeSnapshot): string {
  const hash = createHash('sha256');
  hash
    .update(scope.conversationLabel)
    .update(':')
    .update(scope.truncated ? '1' : '0')
    .update(scope.splitBySubBucket ? '1' : '0')
    .update(scope.isThreadHead ? '1' : '0')
    .update(':')
    .update(scope.subBucketBeforeMs !== undefined ? String(scope.subBucketBeforeMs) : '')
    .update(':')
    .update(scope.threadRootMessage ? 'R' : '-')
    .update('\0');
  if (scope.threadRootMessage) updateMessageHash(hash, scope.threadRootMessage);
  hash.update('\x1e');
  for (const msg of scope.messages) updateMessageHash(hash, msg);
  return hash.digest('hex');
}

/** Вычисляет контрольный отпечаток массива сообщений (для по-батчевой TOCTOU-проверки бэкфилла). */
export function messagesDigest(messages: readonly ChatEpisodeMessage[]): string {
  const hash = createHash('sha256');
  for (const msg of messages) updateMessageHash(hash, msg);
  return hash.digest('hex');
}

/** Вычисляет инкрементальный дифф между целевыми и существующими текстовыми чанками чата. */
export function diffChatChunks(
  prepared: readonly PreparedSearchChunk[],
  existing: readonly SearchChunkSignature[],
  activeModel: string,
  coveredGuard?: ReadonlySet<string>,
): { toEmbed: PreparedSearchChunk[]; deleteIds: string[]; skipped: number } {
  const existingByKey = new Map<string, SearchChunkSignature>();
  for (const row of existing) {
    if (!row.sourceId) continue;
    existingByKey.set(messageChunkKey(row.sourceId, row.chunkIndex), row);
  }

  const seenKeys = new Set<string>();
  const toEmbed: PreparedSearchChunk[] = [];
  let skipped = 0;

  for (const chunk of prepared) {
    const key = messageChunkKey(chunk.sourceId, chunk.chunkIndex);
    seenKeys.add(key);
    const prev = existingByKey.get(key);
    if (
      prev &&
      prev.contentSha256 === chunk.contentSha256 &&
      prev.embeddingModel === activeModel &&
      sameClusterIds(prev.clusterMessageIds, chunk.clusterMessageIds)
    ) {
      skipped += 1;
    } else {
      toEmbed.push(chunk);
    }
  }

  const deleteIds: string[] = [];
  for (const row of existing) {
    if (!row.sourceId || seenKeys.has(messageChunkKey(row.sourceId, row.chunkIndex))) continue;
    // Защита при усечённом марафоне: не удаляем актуальные чанки за границами окна, но
    // чанки устаревшей модели эмбеддингов (`row.embeddingModel !== activeModel`) удаляем всегда (#1269).
    if (
      coveredGuard &&
      row.embeddingModel === activeModel &&
      row.clusterMessageIds &&
      row.clusterMessageIds.some((id) => !coveredGuard.has(id))
    ) {
      continue;
    }
    deleteIds.push(row.id);
  }
  return { toEmbed, deleteIds, skipped };
}

/**
 * При переполнении `openEpisode` (> 600 сообщений/час) режет его по последней границе
 * 10-минутного UTC-подбакета, синхронизируя фазу с `trimLeadingByFixedBucket` и `fetchPivotWindowSelection`.
 */
export function splitOpenEpisodeOnOverflow(episode: ChatEpisodeMessage[]): {
  completed: ChatEpisodeMessage[];
  remainder: ChatEpisodeMessage[];
} {
  if (episode.length <= 1) return { completed: episode, remainder: [] };
  const lastBucket = Math.floor(
    episode[episode.length - 1]!.createdAt.getTime() / CHAT_EPISODE_SUB_BUCKET_MS,
  );
  for (let i = episode.length - 2; i >= 0; i--) {
    if (Math.floor(episode[i]!.createdAt.getTime() / CHAT_EPISODE_SUB_BUCKET_MS) !== lastBucket) {
      return { completed: episode.slice(0, i + 1), remainder: episode.slice(i + 1) };
    }
  }
  return { completed: episode, remainder: [] };
}

/** Собирает снимок одного эпизода основной ленты для `buildChatEpisodeChunks`. */
export function toMainEpisodeScope(
  conversationId: string,
  meta: ChatConversationMeta,
  messages: ChatEpisodeMessage[],
  splitBySubBucket = false,
): ChatEpisodeScopeSnapshot {
  return {
    conversationId,
    threadRootId: null,
    conversationType: meta.type,
    conversationLabel: meta.label,
    confidential: false,
    deleted: false,
    threadRootMessage: null,
    messages,
    coveredMessageIds: messages.map((m) => m.id),
    ...(splitBySubBucket ? { splitBySubBucket: true } : {}),
  };
}

/** Бросает ошибку отмены при `AbortSignal.aborted` (корректный graceful shutdown воркера). */
export function assertChatEmbedNotAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new Error('Chat episode embed aborted');
}

/** Отбирает уникальные по `contentSha256` чанки, отсутствующие в `vectorCache`. */
export function collectUncachedChunks(
  toEmbed: readonly PreparedSearchChunk[],
  vectorCache: ReadonlyMap<string, number[]>,
): PreparedSearchChunk[] {
  const uniqueBySha = new Map<string, PreparedSearchChunk>();
  for (const chunk of toEmbed) {
    if (!vectorCache.has(chunk.contentSha256) && !uniqueBySha.has(chunk.contentSha256)) {
      uniqueBySha.set(chunk.contentSha256, chunk);
    }
  }
  return [...uniqueBySha.values()];
}

/** Преобразует целевые чанки и кеш векторов в батч `SearchChunkUpsertItem`. */
export function toChunkUpsertItems(
  toEmbed: readonly PreparedSearchChunk[],
  activeModel: string,
  vectorCache: ReadonlyMap<string, number[]>,
): SearchChunkUpsertItem[] {
  return toEmbed.map((chunk) => ({
    ...chunk,
    embeddingModel: activeModel,
    embedding: vectorCache.get(chunk.contentSha256)!,
  }));
}

/**
 * Записывает чанки и удаления последовательными транзакциями:
 * - при компактном диффе (≤ 40 upserts и ≤ 200 deleteIds) — 1 атомарная транзакция;
 * - при крупном диффе — сначала все upserts пачками по 40 (чтобы обрыв не опустошил индекс),
 *   затем deleteIds пачками по 200 с проверкой `AbortSignal` (#1269).
 */
export async function syncChatChunksInBoundedTxs(
  chunksRepo: SearchChunksRepository,
  upserts: readonly SearchChunkUpsertItem[],
  deleteIds: readonly string[],
  signal?: AbortSignal,
): Promise<{ inserted: number; skippedConfidential: number; skippedStaleAttachments: number }> {
  if (upserts.length === 0 && deleteIds.length === 0) {
    return { inserted: 0, skippedConfidential: 0, skippedStaleAttachments: 0 };
  }
  if (
    upserts.length <= CHAT_SYNC_MAX_CHUNKS_PER_TX &&
    deleteIds.length <= CHAT_DELETE_MAX_IDS_PER_TX
  ) {
    assertChatEmbedNotAborted(signal);
    const res = await chunksRepo.syncSourceChunks(upserts, deleteIds);
    return {
      inserted: res?.inserted ?? upserts.length,
      skippedConfidential: res?.skippedConfidential ?? 0,
      skippedStaleAttachments: res?.skippedStaleAttachments ?? 0,
    };
  }
  let inserted = 0;
  for (let offset = 0; offset < upserts.length; offset += CHAT_SYNC_MAX_CHUNKS_PER_TX) {
    assertChatEmbedNotAborted(signal);
    const slice = upserts.slice(offset, offset + CHAT_SYNC_MAX_CHUNKS_PER_TX);
    const res = await chunksRepo.syncSourceChunks(slice, []);
    const skippedConf = res?.skippedConfidential ?? 0;
    const skippedStale = res?.skippedStaleAttachments ?? 0;
    if (skippedConf > 0 || skippedStale > 0) {
      // Прерываем запись оставшихся пачек при гонке ADR-0050 или расхождении вложений (#1269).
      return { inserted, skippedConfidential: skippedConf, skippedStaleAttachments: skippedStale };
    }
    inserted += res?.inserted ?? slice.length;
  }
  for (let offset = 0; offset < deleteIds.length; offset += CHAT_DELETE_MAX_IDS_PER_TX) {
    assertChatEmbedNotAborted(signal);
    await chunksRepo.syncSourceChunks(
      [],
      deleteIds.slice(offset, offset + CHAT_DELETE_MAX_IDS_PER_TX),
    );
  }
  return { inserted, skippedConfidential: 0, skippedStaleAttachments: 0 };
}

/**
 * Постраничный курсорный обход всех живых тредов беседы (I7) + зачистка мёртвых тредов в `search_chunks`.
 * Прерывается немедленно при `deleted`/`disabled` (ADR-0050 / отключение GPU).
 */
export async function backfillConversationThreads(
  deps: {
    chatReader: ChatEpisodeReader;
    chunksRepo: SearchChunksRepository;
    processThread: (
      conversationId: string,
      threadRootId: string,
      signal?: AbortSignal,
    ) => Promise<ProcessSourceEmbedResult>;
  },
  conversationId: string,
  signal?: AbortSignal,
): Promise<{
  embedded: number;
  skipped: number;
  deleted: number;
  abortedStatus: 'deleted' | 'disabled' | null;
}> {
  const processedRoots = new Set<string>();
  let embedded = 0;
  let skipped = 0;
  let deleted = 0;

  const visitRoot = async (threadRootId: string): Promise<'deleted' | 'disabled' | null> => {
    if (processedRoots.has(threadRootId)) return null;
    processedRoots.add(threadRootId);
    assertChatEmbedNotAborted(signal);
    const res = await deps.processThread(conversationId, threadRootId, signal);
    embedded += res.embedded;
    skipped += res.skipped;
    deleted += res.deleted;
    return res.status === 'deleted' || res.status === 'disabled' ? res.status : null;
  };

  let afterRootId: string | null = null;
  for (;;) {
    assertChatEmbedNotAborted(signal);
    const pageRoots = await deps.chatReader.listThreadRootIds(
      conversationId,
      afterRootId,
      THREAD_ROOTS_PAGE_SIZE,
    );
    if (pageRoots.length === 0) break;
    for (const threadRootId of pageRoots) {
      const abortedStatus = await visitRoot(threadRootId);
      if (abortedStatus) return { embedded, skipped, deleted, abortedStatus };
    }
    const lastRoot = pageRoots[pageRoots.length - 1]!;
    if (
      pageRoots.length < THREAD_ROOTS_PAGE_SIZE ||
      (afterRootId !== null && lastRoot <= afterRootId)
    ) {
      break;
    }
    afterRootId = lastRoot;
  }

  assertChatEmbedNotAborted(signal);
  const existingRoots =
    await deps.chunksRepo.findExistingThreadRootIdsByConversation(conversationId);
  for (const threadRootId of existingRoots) {
    const abortedStatus = await visitRoot(threadRootId);
    if (abortedStatus) return { embedded, skipped, deleted, abortedStatus };
  }
  return { embedded, skipped, deleted, abortedStatus: null };
}
