import type { MessageRow } from './message-row.js';

/**
 * Курсор чтения для квитанций «Просмотрено» (#971, #1516): у сообщения ленты —
 * курсор ЛЕНТЫ участника (`lastFeedReadSeq/At`), у ответа треда — курсор треда
 * (`thread_reads.lastReadSeq/At`). Один тип на обе области: квитанция
 * «видел это сообщение в его ленте», а не «заглядывал куда-то рядом».
 */
export interface ReadCursor {
  userId: string;
  lastReadSeq: bigint;
  lastReadAt: Date | null;
}

/** Виды системных сообщений/логов, для которых квитанции «Просмотрено» не ведутся (#1516). */
const SYSTEM_RECEIPT_KINDS = new Set([
  'system',
  'task_transition',
  'letter_transition',
  'task_action',
  'task_press',
  'step_message',
]);

function isReceiptIneligible(
  row: Pick<MessageRow, 'authorId'> & { deletedAt?: Date | null; kind?: string },
): boolean {
  if (row.deletedAt !== undefined && row.deletedAt !== null) return true;
  return row.kind !== undefined && SYSTEM_RECEIPT_KINDS.has(row.kind);
}

/**
 * Прочитанность сообщений (модель Битрикс24/Telegram, #102, #1516, #1569):
 * прочитавшим считается участник с lastReadSeq >= seq, прочитавший ПОСЛЕ правки
 * (editedAt; «повторный пуш прочитавшим», решение #41). readAt — момент
 * ПЕРВОГО прочитавшего своих сообщений (min; в direct он единственный; для
 * чужих всегда null — галочки только у автора); readBy — все прочитавшие на
 * момент выдачи по возрастанию времени (в direct — только для своих сообщений;
 * в групповых беседах/каналах/тредах — для любого живого несистемного
 * сообщения, исключая автора сообщения, включая самого зрителя). Для удалённых
 * и системных сообщений readAt=null, readBy=[].
 *
 * `options.soloConversation` задаётся маппером явно (true только для корневых
 * сообщений одиночной беседы «Избранное»): для ответов треда с пустым
 * `thread_reads` передаётся `false`, чтобы пустой тред не получал фантомный
 * `readAt = createdAt` (#1516).
 */
export function computeReadAt(
  row: Pick<MessageRow, 'authorId' | 'seq' | 'createdAt'> & {
    editNotifiedAt?: Date | null;
    deletedAt?: Date | null;
    kind?: string;
  },
  cursors: readonly ReadCursor[],
  viewerId: string,
  options?: { soloConversation?: boolean },
): string | null {
  if (row.authorId !== viewerId || isReceiptIneligible(row)) return null;
  const isSolo = options?.soloConversation ?? !cursors.some((c) => c.userId !== row.authorId);
  if (isSolo) {
    return row.createdAt.toISOString(); // «Избранное» (одиночная беседа)
  }
  let firstReaderAt: Date | null = null;
  for (const reader of readCursors(row, cursors)) {
    if (firstReaderAt === null || reader.lastReadAt < firstReaderAt) {
      firstReaderAt = reader.lastReadAt;
    }
  }
  return firstReaderAt?.toISOString() ?? null;
}

/** Проверяет, относится ли строка к одиночной беседе («Избранное», не тред). */
export function isSoloFeedMessage(
  row: Pick<MessageRow, 'authorId' | 'threadRootId'>,
  members: readonly Pick<ReadCursor, 'userId'>[],
): boolean {
  return row.threadRootId === null && !members.some((m) => m.userId !== row.authorId);
}

/** Строит список курсоров чтения ленты по списку участников беседы. */
export function feedReadCursors(
  members: readonly { userId: string; lastFeedReadSeq: bigint; lastFeedReadAt: Date | null }[],
): ReadCursor[] {
  return members.map((m) => ({
    userId: m.userId,
    lastReadSeq: m.lastFeedReadSeq,
    lastReadAt: m.lastFeedReadAt,
  }));
}

/** Вычисляет `readAt` свежеотправленного сообщения по курсорам ленты (без тредов). */
export function computeFreshReadAt(
  row: Pick<MessageRow, 'authorId' | 'seq' | 'createdAt' | 'threadRootId'> & {
    editNotifiedAt?: Date | null;
    deletedAt?: Date | null;
    kind?: string;
  },
  members: readonly { userId: string; lastFeedReadSeq: bigint; lastFeedReadAt: Date | null }[],
  viewerId: string,
): string | null {
  const cursors: ReadCursor[] = row.threadRootId !== null ? [] : feedReadCursors(members);
  return computeReadAt(row, cursors, viewerId, {
    soloConversation: isSoloFeedMessage(row, members),
  });
}

/** Быстрое детерминированное сравнение читателей по времени прочтения и userId (без ICU). */
function compareReadersAsc(
  a: { userId: string; lastReadAt: Date },
  b: { userId: string; lastReadAt: Date },
): number {
  const diff = a.lastReadAt.getTime() - b.lastReadAt.getTime();
  if (diff !== 0) return diff;
  return a.userId < b.userId ? -1 : a.userId > b.userId ? 1 : 0;
}

/** Предсортированный курсор чтения с гарантированным `lastReadAt !== null` (#1569). */
interface DatedReadCursor {
  userId: string;
  lastReadSeq: bigint;
  lastReadAt: Date;
}

/** Отфильтровывает непустые `lastReadAt` и один раз сортирует курсоры по возрастанию (#1569). */
function sortDatedCursors(cursors: readonly ReadCursor[]): DatedReadCursor[] {
  const dated: DatedReadCursor[] = [];
  for (const cursor of cursors) {
    if (cursor.lastReadAt !== null) {
      dated.push({
        userId: cursor.userId,
        lastReadSeq: cursor.lastReadSeq,
        lastReadAt: cursor.lastReadAt,
      });
    }
  }
  return dated.sort(compareReadersAsc);
}

/**
 * Прочитавшие сообщение (userId по возрастанию времени прочтения, #102, #1569).
 * - В личном чате (`includeNonAuthor` не задан / `false`) список видит только автор.
 * - В групповых беседах/каналах/тредах (`includeNonAuthor: true`) список видят все
 *   участники беседы для любого живого несистемного сообщения (все прочитавшие,
 *   кроме автора сообщения, включая самого зрителя — единые данные для всех).
 */
export function computeReadBy(
  row: Pick<MessageRow, 'authorId' | 'seq'> & {
    editNotifiedAt?: Date | null;
    deletedAt?: Date | null;
    kind?: string;
  },
  cursors: readonly ReadCursor[],
  viewerId: string,
  options?: { includeNonAuthor?: boolean; presorted?: boolean },
): { userId: string; lastReadAt: Date }[] {
  if (isReceiptIneligible(row)) return [];
  if (!options?.includeNonAuthor && row.authorId !== viewerId) return [];
  const readers = readCursors(row, cursors);
  return options?.presorted ? readers : readers.sort(compareReadersAsc);
}

/**
 * Разрешает типы бесед и вычисляет `readBy` для батча строк (#1569):
 * - При `skipReadBy: true` (например, `lastMessage` в списке бесед) отдаёт пустые
 *   списки без SQL и сортировок, не раздувая JSON ответа.
 * - Предсортировывает курсоры один раз на уникальный массив беседы/треда
 *   (`O(U log U + M × U)` вместо `O(M × U log U)` на странице из 100 сообщений).
 * - В не-`direct` беседах список виден всем участникам, в `direct` — только автору.
 */
export async function resolveReadByBatch<
  T extends Pick<MessageRow, 'conversationId' | 'authorId' | 'seq'> & {
    editNotifiedAt?: Date | null;
    deletedAt?: Date | null;
    kind?: string;
  },
>(
  rows: readonly T[],
  ctx: {
    viewerId: string;
    conversationType?: string;
    conversationTypesById?: ReadonlyMap<string, string>;
    skipReadBy?: boolean;
  },
  cursorsFor: (row: T) => readonly ReadCursor[],
  loadTypes?: (ids: readonly string[]) => Promise<Map<string, string>>,
): Promise<{ row: T; readers: { userId: string; lastReadAt: Date }[] }[]> {
  if (ctx.skipReadBy) {
    return rows.map((row) => ({ row, readers: [] }));
  }
  const types = new Map<string, string>(ctx.conversationTypesById ?? []);
  if (ctx.conversationType !== undefined) {
    for (const row of rows) {
      if (!types.has(row.conversationId)) types.set(row.conversationId, ctx.conversationType);
    }
  }
  const missing = [...new Set(rows.map((r) => r.conversationId).filter((id) => !types.has(id)))];
  if (missing.length > 0 && loadTypes) {
    for (const [id, type] of await loadTypes(missing)) types.set(id, type);
  }
  const sortedCache = new WeakMap<readonly ReadCursor[], DatedReadCursor[]>();
  return rows.map((row) => {
    const type = types.get(row.conversationId);
    const rawCursors = cursorsFor(row);
    let sorted = sortedCache.get(rawCursors);
    if (!sorted) {
      sorted = sortDatedCursors(rawCursors);
      sortedCache.set(rawCursors, sorted);
    }
    return {
      row,
      readers: computeReadBy(row, sorted, ctx.viewerId, {
        includeNonAuthor: type !== undefined && type !== 'direct',
        presorted: true,
      }),
    };
  });
}

/** Выбирает курсоры чтения для строки: тред — watermark треда (#971), лента — кэш беседы. */
export function resolveRowReadCursors<
  M extends { userId: string; lastFeedReadSeq: bigint; lastFeedReadAt: Date | null },
>(
  row: Pick<MessageRow, 'conversationId' | 'threadRootId'>,
  membersOf: (conversationId: string) => readonly M[],
  threadReaders: ReadonlyMap<string, readonly ReadCursor[]>,
  feedByConversation: Map<string, ReadCursor[]>,
): readonly ReadCursor[] {
  if (row.threadRootId !== null) return threadReaders.get(row.threadRootId) ?? [];
  const cached = feedByConversation.get(row.conversationId);
  if (cached) return cached;
  const cursors = feedReadCursors(membersOf(row.conversationId));
  feedByConversation.set(row.conversationId, cursors);
  return cursors;
}

function readCursors(
  row: Pick<MessageRow, 'authorId' | 'seq'> & { editNotifiedAt?: Date | null },
  cursors: readonly ReadCursor[],
): { userId: string; lastReadAt: Date }[] {
  const readers: { userId: string; lastReadAt: Date }[] = [];
  // Тихая правка (`editNotifiedAt == null`) не сбрасывает квитанции (#1624);
  // только осознанная правка с колокольчиком требует перечитывания после `editNotifiedAt`.
  const notifiedAt = row.editNotifiedAt ?? null;
  for (const other of cursors) {
    if (other.userId === row.authorId) continue;
    const readCurrent = other.lastReadSeq >= row.seq;
    const readAfterEdit =
      notifiedAt === null || (other.lastReadAt !== null && other.lastReadAt >= notifiedAt);
    if (readCurrent && readAfterEdit && other.lastReadAt !== null) {
      readers.push({ userId: other.userId, lastReadAt: other.lastReadAt });
    }
  }
  return readers;
}
