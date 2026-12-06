import type { PrismaService } from '../../core/database/prisma.service.js';
import {
  fetchIndexableRange,
  findPriorIndexableMessage,
} from './chat-episode-indexable.repository.js';
import {
  trimLeadingByFixedBucket,
  trimLeadingPartialEpisode,
  type RawEpisodeMessage,
} from './chat-episode-reader.helpers.js';
import {
  CHAT_EPISODE_DEFAULT_GAP_MS,
  CHAT_EPISODE_SUB_BUCKET_MS,
  isChatEpisodeBoundary,
} from './chat-episode-reader.port.js';
import {
  fetchPivotWindowSelection,
  isRecentBoundaryDrop,
  MAX_MARATHON_WINDOW_FETCH,
  mergeRecentDroppedEpisode,
  type MainWindowSelection,
} from './chat-episode-window.repository.js';

/** Потолок последних индексируемых ответов треда при сборке векторных чанков (берём свежий хвост). */
const THREAD_REPLIES_FETCH_LIMIT = 400;

/**
 * Загружает самый первый эпизод длинного треда (> 400 индексируемых ответов) при правке/удалении корня,
 * чтобы пересобрать 0-й чанк с `rootSnippet` без потери живых ответов первого окна (#1269).
 * Считает порог ультра-марафона (600) строго по индексируемым ответам (1 стикер не ломает режим 10-мин подбакета).
 */
async function fetchThreadHeadSelection(
  prisma: PrismaService,
  conversationId: string,
  threadRootId: string,
  gapMs: number,
): Promise<MainWindowSelection> {
  const baseWhere = { conversationId, threadRootId, deletedAt: null, obliterated: false };
  const fetched = await fetchIndexableRange(prisma, baseWhere, 'asc', MAX_MARATHON_WINDOW_FETCH);
  const indexable = fetched.indexable;
  if (indexable.length === 0) {
    return { rows: [], coveredMessageIds: [threadRootId], truncated: true, isThreadHead: true };
  }
  const firstEpisode: RawEpisodeMessage[] = [indexable[0]!];
  for (let i = 1; i < indexable.length; i++) {
    if (isChatEpisodeBoundary(indexable[i - 1]!.createdAt, indexable[i]!.createdAt, gapMs)) break;
    firstEpisode.push(indexable[i]!);
  }
  // Ультра-марафон: в 1-м эпизоде ≥ 600 индексируемых ответов и за ними (601-е) без паузы/смены часа продолжается поток.
  const continuesPastCap =
    fetched.hasMore &&
    firstEpisode.length === indexable.length &&
    (!fetched.boundaryRow ||
      !isChatEpisodeBoundary(
        indexable[indexable.length - 1]!.createdAt,
        fetched.boundaryRow.createdAt,
        gapMs,
      ));
  if (continuesPastCap) {
    const firstSubBucket = Math.floor(
      indexable[0]!.createdAt.getTime() / CHAT_EPISODE_SUB_BUCKET_MS,
    );
    const subOnly = indexable.filter(
      (r) => Math.floor(r.createdAt.getTime() / CHAT_EPISODE_SUB_BUCKET_MS) === firstSubBucket,
    );
    return {
      rows: subOnly,
      coveredMessageIds: [...new Set([threadRootId, ...subOnly.map((r) => r.id)])],
      truncated: true,
      splitBySubBucket: true,
      isThreadHead: true,
    };
  }
  return {
    rows: firstEpisode,
    coveredMessageIds: [...new Set([threadRootId, ...firstEpisode.map((r) => r.id)])],
    truncated: true,
    isThreadHead: true,
  };
}

/** Результат выборки ответов треда с указанием, нужно ли прикреплять контекст корня (`attachRoot`). */
export interface ThreadScopeSelection extends MainWindowSelection {
  attachRoot: boolean;
}

/**
 * Загружает срез ответов треда для векторной индексации строго по индексируемым ответам (#1269):
 * - обычный тред (≤ 400/600 индексируемых ответов) — целиком с `attachRoot = true`;
 * - длинный тред при правке/удалении корня — его 0-й эпизод (`isThreadHead = true`);
 * - длинный тред при правке/удалении любого ответа (`pivotMessageId`) — локальное UTC-окно `fetchPivotWindowSelection`;
 * - длинный тред на обычном хвосте — расширяет до 600, догружает отброшенный свежий час и проверяет `isHead`.
 */
export async function fetchThreadScopeSelection(
  prisma: PrismaService,
  conversationId: string,
  threadRootId: string,
  opts?: { pivotMessageId?: string },
): Promise<ThreadScopeSelection> {
  const baseWhere = { conversationId, threadRootId, deletedAt: null, obliterated: false };
  let take = THREAD_REPLIES_FETCH_LIMIT;
  let fetched = await fetchIndexableRange(prisma, baseWhere, 'desc', take);

  if (fetched.hasMore && opts?.pivotMessageId) {
    if (opts.pivotMessageId === threadRootId) {
      const head = await fetchThreadHeadSelection(
        prisma,
        conversationId,
        threadRootId,
        CHAT_EPISODE_DEFAULT_GAP_MS,
      );
      return { ...head, attachRoot: true };
    }
    const pivotSel = await fetchPivotWindowSelection(
      prisma,
      conversationId,
      opts.pivotMessageId,
      CHAT_EPISODE_DEFAULT_GAP_MS,
      threadRootId,
    );
    const isHead =
      pivotSel.rows.length > 0 &&
      (await findPriorIndexableMessage(
        prisma,
        conversationId,
        threadRootId,
        pivotSel.rows[0]!.seq,
      )) === null;
    return {
      ...pivotSel,
      truncated: true,
      ...(isHead ? { isThreadHead: true } : {}),
      attachRoot: isHead,
    };
  }

  for (;;) {
    const indexable = [...fetched.indexable].reverse();
    if (!fetched.hasMore || indexable.length === 0) {
      return {
        rows: indexable,
        coveredMessageIds: [...new Set([threadRootId, ...indexable.map((r) => r.id)])],
        truncated: fetched.hasMore,
        attachRoot: !fetched.hasMore,
      };
    }
    const priorOld = fetched.boundaryRow;
    const safePriorOld =
      priorOld && priorOld.createdAt.getTime() <= indexable[0]!.createdAt.getTime()
        ? priorOld
        : null;
    const trimmed = trimLeadingPartialEpisode(indexable, CHAT_EPISODE_DEFAULT_GAP_MS, safePriorOld);
    if (trimmed.foundBoundary) {
      if (!isRecentBoundaryDrop(indexable, trimmed.rows)) {
        const isHead =
          trimmed.rows.length > 0 &&
          (await findPriorIndexableMessage(
            prisma,
            conversationId,
            threadRootId,
            trimmed.rows[0]!.seq,
          )) === null;
        return {
          rows: trimmed.rows,
          coveredMessageIds: [...new Set([threadRootId, ...trimmed.rows.map((r) => r.id)])],
          truncated: true,
          ...(isHead ? { isThreadHead: true } : {}),
          attachRoot: isHead,
        };
      }
      if (take >= MAX_MARATHON_WINDOW_FETCH) {
        const merged = await mergeRecentDroppedEpisode(
          prisma,
          conversationId,
          indexable,
          trimmed.rows,
          CHAT_EPISODE_DEFAULT_GAP_MS,
          threadRootId,
        );
        // Проверяем, не захватил ли `mergeRecentDroppedEpisode` самый 1-й эпизод треда (сохраняет `rootSnippet`, #1269).
        const isHead =
          merged.rows.length > 0 &&
          (await findPriorIndexableMessage(
            prisma,
            conversationId,
            threadRootId,
            merged.rows[0]!.seq,
          )) === null;
        return {
          ...merged,
          coveredMessageIds: [...new Set([threadRootId, ...merged.coveredMessageIds])],
          ...(isHead ? { isThreadHead: true } : {}),
          attachRoot: isHead,
        };
      }
    } else if (take >= MAX_MARATHON_WINDOW_FETCH) {
      const stabilized = trimLeadingByFixedBucket(trimmed.rows);
      return {
        rows: stabilized,
        coveredMessageIds: [...new Set([threadRootId, ...stabilized.map((r) => r.id)])],
        truncated: true,
        splitBySubBucket: true,
        attachRoot: false,
      };
    }
    take = MAX_MARATHON_WINDOW_FETCH;
    fetched = await fetchIndexableRange(prisma, baseWhere, 'desc', take);
  }
}
