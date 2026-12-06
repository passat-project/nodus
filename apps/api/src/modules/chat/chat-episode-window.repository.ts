import type { PrismaService } from '../../core/database/prisma.service.js';
import { fetchIndexableRange } from './chat-episode-indexable.repository.js';
import {
  collectPivotCluster,
  EPISODE_MESSAGE_SELECT,
  isIndexableRawMessage,
  trimLeadingByFixedBucket,
  trimLeadingPartialEpisode,
  type RawEpisodeMessage,
} from './chat-episode-reader.helpers.js';
import {
  CHAT_EPISODE_BUCKET_MS,
  CHAT_EPISODE_SUB_BUCKET_MS,
  isChatEpisodeBoundary,
} from './chat-episode-reader.port.js';

/** Базовый размер окна хвоста беседы при debounced-пересборке. */
const TAIL_WINDOW_FETCH_LIMIT = 120;
/** Защитный потолок догрузки часового марафона без разрыва (600 индексируемых сообщений в пределах 1 UTC-часа). */
export const MAX_MARATHON_WINDOW_FETCH = 600;
/** Запас по времени от правого края окна, в пределах которого догружаем отброшенный эпизод целиком (#1269). */
const TAIL_RECENT_LOOKBACK_MS = 30 * 60_000;
/** Аварийный 1-минутный UTC-подбакет при экстремальном бот-флуде > 600 сообщений за 10 минут (#1269). */
const PIVOT_FINE_BUCKET_MS = 60_000;
/** Половина центрированного окна вокруг `pivot.seq` при бот-флуде > 600 сообщений за 10 минут. */
const PIVOT_FINE_HALF_LIMIT = 300;

/** Отобранный срез строк ленты/треда с покрытыми ID и флагами усечения/подбакетов. */
export interface MainWindowSelection {
  rows: RawEpisodeMessage[];
  coveredMessageIds: string[];
  truncated: boolean;
  splitBySubBucket?: boolean;
  subBucketBeforeMs?: number;
  isThreadHead?: boolean;
}

/** Сортирует строки сообщений в каноническом порядке `(seq ASC, id ASC)` после индексного чтения по `created_at`. */
function sortRawBySeqAsc(rows: readonly RawEpisodeMessage[]): RawEpisodeMessage[] {
  return [...rows].sort((a, b) =>
    a.seq < b.seq ? -1 : a.seq > b.seq ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
  );
}

/** Проверяет, попал ли отброшенный левый префикс в недавнее окно (`≤ 30 мин`), чтобы не потерять свежие сообщения на границе часа (#1269). */
export function isRecentBoundaryDrop(
  indexable: readonly RawEpisodeMessage[],
  trimmedRows: readonly RawEpisodeMessage[],
): boolean {
  const droppedCount = indexable.length - trimmedRows.length;
  if (droppedCount <= 0 || indexable.length === 0) return false;
  const droppedLast = indexable[droppedCount - 1]!;
  const newest = indexable[indexable.length - 1]!;
  return newest.createdAt.getTime() - droppedLast.createdAt.getTime() <= TAIL_RECENT_LOOKBACK_MS;
}

/**
 * Догружает свежий отброшенный эпизод предыдущего UTC-часа, когда хвост упёрся в потолок 600
 * (напр., 560+60 на смене часа или переход из ультра-марафона > 600 в новый час, #1269).
 */
export async function mergeRecentDroppedEpisode(
  prisma: PrismaService,
  conversationId: string,
  indexable: readonly RawEpisodeMessage[],
  trimmedRows: readonly RawEpisodeMessage[],
  gapMs: number,
  threadRootId: string | null = null,
): Promise<MainWindowSelection> {
  const droppedCount = indexable.length - trimmedRows.length;
  const droppedLast = droppedCount > 0 ? indexable[droppedCount - 1] : null;
  if (!droppedLast || trimmedRows.length === 0) {
    return {
      rows: [...trimmedRows],
      coveredMessageIds: trimmedRows.map((r) => r.id),
      truncated: threadRootId !== null,
    };
  }
  const droppedSel = await fetchPivotWindowSelection(
    prisma,
    conversationId,
    droppedLast.id,
    gapMs,
    threadRootId,
  );
  const byId = new Map<string, RawEpisodeMessage>();
  for (const row of droppedSel.rows) byId.set(row.id, row);
  for (const row of trimmedRows) byId.set(row.id, row);
  const merged = sortRawBySeqAsc([...byId.values()]);
  return {
    rows: merged,
    coveredMessageIds: merged.map((r) => r.id),
    truncated: Boolean(droppedSel.splitBySubBucket) || threadRootId !== null,
    ...(droppedSel.splitBySubBucket
      ? { subBucketBeforeMs: trimmedRows[0]!.createdAt.getTime() }
      : {}),
  };
}

/** Загружает хвост основной ленты строго по индексируемым сообщениям с догрузкой марафона и свежих границ часа (#1269). */
export async function fetchTailWindowSelection(
  prisma: PrismaService,
  conversationId: string,
  gapMs: number,
): Promise<MainWindowSelection> {
  const baseWhere = { conversationId, threadRootId: null, deletedAt: null, obliterated: false };
  let take = TAIL_WINDOW_FETCH_LIMIT;
  for (;;) {
    const fetched = await fetchIndexableRange(prisma, baseWhere, 'desc', take);
    const indexable = [...fetched.indexable].reverse();
    if (!fetched.hasMore) {
      return { rows: indexable, coveredMessageIds: indexable.map((r) => r.id), truncated: false };
    }
    const priorRow = fetched.boundaryRow;
    const safePrior =
      priorRow &&
      indexable.length > 0 &&
      priorRow.createdAt.getTime() <= indexable[0]!.createdAt.getTime()
        ? priorRow
        : null;
    const trimmed = trimLeadingPartialEpisode(indexable, gapMs, safePrior);
    if (trimmed.foundBoundary) {
      if (!isRecentBoundaryDrop(indexable, trimmed.rows)) {
        return {
          rows: trimmed.rows,
          coveredMessageIds: trimmed.rows.map((r) => r.id),
          truncated: false,
        };
      }
      if (take >= MAX_MARATHON_WINDOW_FETCH) {
        return mergeRecentDroppedEpisode(prisma, conversationId, indexable, trimmed.rows, gapMs);
      }
    } else if (take >= MAX_MARATHON_WINDOW_FETCH) {
      // Ультра-марафон > 600 индексируемых сообщений/час: фиксируем левый край по 10-мин UTC-подбакету.
      const stabilized = trimLeadingByFixedBucket(trimmed.rows);
      return {
        rows: stabilized,
        coveredMessageIds: stabilized.map((r) => r.id),
        truncated: true,
        splitBySubBucket: true,
      };
    }
    take = Math.min(MAX_MARATHON_WINDOW_FETCH, take * 3);
  }
}

/** Разбивает хронологический срез на `leftDesc`/`rightAsc` вокруг `pivot.seq` и собирает кластер. */
function buildClusterFromChrono(
  rows: readonly RawEpisodeMessage[],
  pivot: { seq: bigint; createdAt: Date },
  gapMs: number,
  bucketMs?: number,
): RawEpisodeMessage[] {
  const leftDesc: RawEpisodeMessage[] = [];
  const rightAsc: RawEpisodeMessage[] = [];
  for (const row of sortRawBySeqAsc(rows)) {
    if (!isIndexableRawMessage(row)) continue;
    if (row.seq <= pivot.seq) leftDesc.push(row);
    else rightAsc.push(row);
  }
  leftDesc.reverse();
  return collectPivotCluster(leftDesc, rightAsc, pivot.createdAt, gapMs, bucketMs);
}

/**
 * Загружает замкнутый временной кластер вокруг отредактированного/удалённого `pivotMessageId`
 * (поддерживает как основную ленту `threadRootId = null`, так и старые ответы в длинном треде > 400, #1269).
 * Использует `ORDER BY created_at ASC, seq ASC LIMIT 601` для мгновенного Index Scan по `messages_conv_main_created_idx`,
 * а при переполнении raw-строк (стикеры или 2 эпизода в часе) считает порог 600 строго по индексируемым сообщениям.
 */
export async function fetchPivotWindowSelection(
  prisma: PrismaService,
  conversationId: string,
  pivotMessageId: string,
  gapMs: number,
  threadRootId: string | null = null,
): Promise<MainWindowSelection> {
  const pivot = await prisma.message.findUnique({
    where: { id: pivotMessageId },
    select: { conversationId: true, threadRootId: true, seq: true, createdAt: true },
  });
  if (!pivot || pivot.conversationId !== conversationId || pivot.threadRootId !== threadRootId) {
    if (threadRootId !== null) {
      return { rows: [], coveredMessageIds: [pivotMessageId], truncated: true };
    }
    const tail = await fetchTailWindowSelection(prisma, conversationId, gapMs);
    return {
      ...tail,
      coveredMessageIds: [...new Set([pivotMessageId, ...tail.coveredMessageIds])],
    };
  }

  const baseWhere = { conversationId, threadRootId, deletedAt: null, obliterated: false };
  const hourStartMs =
    Math.floor(pivot.createdAt.getTime() / CHAT_EPISODE_BUCKET_MS) * CHAT_EPISODE_BUCKET_MS;
  const hourRange = {
    gte: new Date(hourStartMs),
    lt: new Date(hourStartMs + CHAT_EPISODE_BUCKET_MS),
  };
  const hourRows = await prisma.message.findMany({
    where: { ...baseWhere, createdAt: hourRange },
    orderBy: [{ createdAt: 'asc' }, { seq: 'asc' }],
    take: MAX_MARATHON_WINDOW_FETCH + 1,
    select: EPISODE_MESSAGE_SELECT,
  });

  if (hourRows.length <= MAX_MARATHON_WINDOW_FETCH) {
    const clusterRows = buildClusterFromChrono(hourRows, pivot, gapMs);
    return {
      rows: clusterRows,
      coveredMessageIds: [...new Set([pivotMessageId, ...clusterRows.map((row) => row.id)])],
      truncated: threadRootId !== null,
    };
  }

  // В UTC-часе > 600 сырых строк (напр., 500 текстов + 150 стикеров или два обычных эпизода):
  // набираем строго до 600 ИНДЕКСИРУЕМЫХ строк в обе стороны — единый порог с `runConversationBackfill` (#1269).
  const [sideLeft, sideRight] = await Promise.all([
    fetchIndexableRange(
      prisma,
      { ...baseWhere, createdAt: hourRange },
      'desc',
      MAX_MARATHON_WINDOW_FETCH,
      { initialSeqFilter: { lte: pivot.seq } },
    ),
    fetchIndexableRange(
      prisma,
      { ...baseWhere, createdAt: hourRange },
      'asc',
      MAX_MARATHON_WINDOW_FETCH,
      { initialSeqFilter: { gt: pivot.seq } },
    ),
  ]);
  const closedLeft =
    !sideLeft.hasMore ||
    sideLeft.indexable.some((r, idx) =>
      isChatEpisodeBoundary(
        r.createdAt,
        idx === 0 ? pivot.createdAt : sideLeft.indexable[idx - 1]!.createdAt,
        gapMs,
      ),
    ) ||
    (sideLeft.boundaryRow !== null &&
      sideLeft.indexable.length > 0 &&
      isChatEpisodeBoundary(
        sideLeft.boundaryRow.createdAt,
        sideLeft.indexable[sideLeft.indexable.length - 1]!.createdAt,
        gapMs,
      ));
  const closedRight =
    !sideRight.hasMore ||
    sideRight.indexable.some((r, idx) =>
      isChatEpisodeBoundary(
        idx === 0 ? pivot.createdAt : sideRight.indexable[idx - 1]!.createdAt,
        r.createdAt,
        gapMs,
      ),
    ) ||
    (sideRight.boundaryRow !== null &&
      sideRight.indexable.length > 0 &&
      isChatEpisodeBoundary(
        sideRight.indexable[sideRight.indexable.length - 1]!.createdAt,
        sideRight.boundaryRow.createdAt,
        gapMs,
      ));
  if (closedLeft && closedRight) {
    const closedRows = collectPivotCluster(
      sideLeft.indexable,
      sideRight.indexable,
      pivot.createdAt,
      gapMs,
    );
    if (closedRows.length <= MAX_MARATHON_WINDOW_FETCH) {
      return {
        rows: closedRows,
        coveredMessageIds: [...new Set([pivotMessageId, ...closedRows.map((row) => row.id)])],
        truncated: threadRootId !== null,
      };
    }
  }

  // Реальный непрерывный ультра-марафон (> 600 индексируемых без пауз): 10-мин UTC-подбакет.
  const subStartMs =
    Math.floor(pivot.createdAt.getTime() / CHAT_EPISODE_SUB_BUCKET_MS) * CHAT_EPISODE_SUB_BUCKET_MS;
  const subRange = {
    gte: new Date(subStartMs),
    lt: new Date(subStartMs + CHAT_EPISODE_SUB_BUCKET_MS),
  };
  const subFetched = await fetchIndexableRange(
    prisma,
    { ...baseWhere, createdAt: subRange },
    'asc',
    MAX_MARATHON_WINDOW_FETCH,
  );

  let bucketRows = subFetched.indexable;
  if (subFetched.hasMore) {
    // Экстремальный бот-флуд (> 600 за 10 мин): центрированное окно `±300` вокруг `pivot.seq` внутри 1-мин подбакета.
    const fineStartMs =
      Math.floor(pivot.createdAt.getTime() / PIVOT_FINE_BUCKET_MS) * PIVOT_FINE_BUCKET_MS;
    const fineRange = {
      gte: new Date(fineStartMs),
      lt: new Date(fineStartMs + PIVOT_FINE_BUCKET_MS),
    };
    const [fineLeft, fineRight] = await Promise.all([
      prisma.message.findMany({
        where: { ...baseWhere, createdAt: fineRange, seq: { lte: pivot.seq } },
        orderBy: [{ seq: 'desc' }, { id: 'desc' }],
        take: PIVOT_FINE_HALF_LIMIT,
        select: EPISODE_MESSAGE_SELECT,
      }),
      prisma.message.findMany({
        where: { ...baseWhere, createdAt: fineRange, seq: { gt: pivot.seq } },
        orderBy: [{ seq: 'asc' }, { id: 'asc' }],
        take: PIVOT_FINE_HALF_LIMIT,
        select: EPISODE_MESSAGE_SELECT,
      }),
    ]);
    bucketRows = [...fineLeft.reverse(), ...fineRight];
  }

  const clusterRows = buildClusterFromChrono(bucketRows, pivot, gapMs, CHAT_EPISODE_SUB_BUCKET_MS);
  return {
    rows: clusterRows,
    coveredMessageIds: [...new Set([pivotMessageId, ...clusterRows.map((row) => row.id)])],
    truncated: true,
    splitBySubBucket: true,
  };
}
