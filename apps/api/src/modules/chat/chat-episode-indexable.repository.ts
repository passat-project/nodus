import type { Prisma } from '../../generated/prisma/client.js';
import type { PrismaService } from '../../core/database/prisma.service.js';
import {
  EPISODE_MESSAGE_SELECT,
  isIndexableRawMessage,
  type RawEpisodeMessage,
} from './chat-episode-reader.helpers.js';

/** Размер пачки при поиске ближайшего более раннего индексируемого сообщения. */
const PRIOR_INDEXABLE_BATCH = 20;
/** Защитный потолок сырых строк на одно окно (защита от 10 000+ стикеров подряд, #1269). */
const DEFAULT_MAX_RAW_SCAN = 2_400;

/**
 * Ищет ближайшее живое ИНДЕКСИРУЕМОЕ сообщение строго раньше `beforeSeq` (игнорируя стикеры и
 * нерасшифрованные голосовые). Возвращает `null`, если более ранних индексируемых сообщений нет (#1269).
 */
export async function findPriorIndexableMessage(
  prisma: PrismaService,
  conversationId: string,
  threadRootId: string | null,
  beforeSeq: bigint,
): Promise<RawEpisodeMessage | null> {
  let cursorSeq = beforeSeq;
  let scanned = 0;
  for (;;) {
    const batch: RawEpisodeMessage[] = await prisma.message.findMany({
      where: {
        conversationId,
        threadRootId,
        deletedAt: null,
        obliterated: false,
        seq: { lt: cursorSeq },
      },
      orderBy: [{ seq: 'desc' }, { id: 'desc' }],
      take: PRIOR_INDEXABLE_BATCH,
      select: EPISODE_MESSAGE_SELECT,
    });
    if (batch.length === 0) return null;
    const found = batch.find(isIndexableRawMessage);
    if (found) return found;
    scanned += batch.length;
    if (batch.length < PRIOR_INDEXABLE_BATCH || scanned >= DEFAULT_MAX_RAW_SCAN) return null;
    cursorSeq = batch[batch.length - 1]!.seq;
  }
}

/** Результат выборки ровно до `targetIndexable` индексируемых сообщений (независимо от стикеров, #1269). */
export interface IndexableWindowResult {
  /** Найденные индексируемые строки в порядке `direction` (`desc` или `asc`), длиной `≤ targetIndexable`. */
  indexable: RawEpisodeMessage[];
  /** `true`, если за границей `targetIndexable` остались ещё индексируемые строки (или упёрлись в `maxRaw`). */
  hasMore: boolean;
  /** Первая индексируемая строка строго за пределом `targetIndexable` (для проверки `isChatEpisodeBoundary`). */
  boundaryRow: RawEpisodeMessage | null;
}

/**
 * Итеративно собирает до `targetIndexable` индексируемых сообщений в заданном `baseWhere`
 * и направлении (`asc` или `desc`), чтобы порог 600 сообщений/час везде считался строго
 * по индексируемым сообщениям — синхронно с `runConversationBackfill` (#1269).
 *
 * В обычном чате без стикеров выполняется за ровно **1** SQL-запрос (`take = targetIndexable + 1`).
 */
export async function fetchIndexableRange(
  prisma: PrismaService,
  baseWhere: Prisma.MessageWhereInput,
  direction: 'asc' | 'desc',
  targetIndexable: number,
  opts?: { initialSeqFilter?: Prisma.BigIntFilter; maxRaw?: number },
): Promise<IndexableWindowResult> {
  const maxRaw = Math.max(targetIndexable + 1, opts?.maxRaw ?? DEFAULT_MAX_RAW_SCAN);
  const collected: RawEpisodeMessage[] = [];
  let cursorSeq: bigint | null = null;
  let totalRaw = 0;

  for (;;) {
    const remainingNeeded = targetIndexable + 1 - collected.length;
    // На повторной итерации (серия стикеров на границе окна) добираем пачкой ≥ 64, исключая `LIMIT 1` цикл (#1269).
    const minBatch = cursorSeq !== null ? Math.max(remainingNeeded, 64) : remainingNeeded;
    const batchTake = Math.min(minBatch, maxRaw - totalRaw);
    if (batchTake <= 0) {
      return {
        indexable: collected.slice(0, targetIndexable),
        hasMore: true,
        boundaryRow: collected[targetIndexable] ?? null,
      };
    }

    let seqFilter: Prisma.BigIntFilter | undefined = opts?.initialSeqFilter;
    if (cursorSeq !== null) {
      seqFilter =
        direction === 'desc'
          ? { ...(opts?.initialSeqFilter ?? {}), lt: cursorSeq }
          : { ...(opts?.initialSeqFilter ?? {}), gt: cursorSeq };
    }

    const batch: RawEpisodeMessage[] = await prisma.message.findMany({
      where: seqFilter ? { ...baseWhere, seq: seqFilter } : baseWhere,
      orderBy: [{ seq: direction }, { id: direction }],
      take: batchTake,
      select: EPISODE_MESSAGE_SELECT,
    });
    totalRaw += batch.length;

    for (const row of batch) {
      if (isIndexableRawMessage(row)) {
        collected.push(row);
        if (collected.length > targetIndexable) {
          return {
            indexable: collected.slice(0, targetIndexable),
            hasMore: true,
            boundaryRow: collected[targetIndexable]!,
          };
        }
      }
    }

    if (batch.length < batchTake) {
      return { indexable: collected, hasMore: false, boundaryRow: null };
    }
    cursorSeq = batch[batch.length - 1]!.seq;
  }
}
