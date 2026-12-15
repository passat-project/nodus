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
  row: Pick<MessageRow, 'authorId' | 'seq' | 'editedAt' | 'createdAt'> & {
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
  row: Pick<MessageRow, 'authorId' | 'seq' | 'editedAt' | 'createdAt' | 'threadRootId'> & {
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

/**
 * Прочитавшие сообщение (userId по возрастанию времени прочтения, #102, #1569).
 * - В личном чате (`includeNonAuthor` не задан / `false`) список видит только автор.
 * - В групповых беседах/каналах/тредах (`includeNonAuthor: true`) список видят все
 *   участники беседы для любого живого несистемного сообщения (все прочитавшие,
 *   кроме автора сообщения, включая самого зрителя — единые данные для всех).
 */
export function computeReadBy(
  row: Pick<MessageRow, 'authorId' | 'seq' | 'editedAt'> & {
    deletedAt?: Date | null;
    kind?: string;
  },
  cursors: readonly ReadCursor[],
  viewerId: string,
  options?: { includeNonAuthor?: boolean },
): { userId: string; lastReadAt: Date }[] {
  if (isReceiptIneligible(row)) return [];
  if (!options?.includeNonAuthor && row.authorId !== viewerId) return [];
  return readCursors(row, cursors).sort(
    (a, b) => a.lastReadAt.getTime() - b.lastReadAt.getTime() || a.userId.localeCompare(b.userId),
  );
}

/**
 * Разрешает типы бесед и вычисляет `readBy` для батча строк (#1569):
 * использует уже переданные в контексте типы (0 лишних SQL), а отсутствующие
 * добирает одним батч-запросом. В не-`direct` беседах список виден всем участникам.
 */
export async function resolveReadByBatch<
  T extends Pick<MessageRow, 'conversationId' | 'authorId' | 'seq' | 'editedAt'> & {
    deletedAt?: Date | null;
    kind?: string;
  },
>(
  rows: readonly T[],
  ctx: {
    viewerId: string;
    conversationType?: string;
    conversationTypesById?: ReadonlyMap<string, string>;
  },
  cursorsFor: (row: T) => readonly ReadCursor[],
  loadTypes?: (ids: readonly string[]) => Promise<Map<string, string>>,
): Promise<{ row: T; readers: { userId: string; lastReadAt: Date }[] }[]> {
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
  return rows.map((row) => {
    const type = types.get(row.conversationId);
    return {
      row,
      readers: computeReadBy(row, cursorsFor(row), ctx.viewerId, {
        includeNonAuthor: type !== undefined && type !== 'direct',
      }),
    };
  });
}

function readCursors(
  row: Pick<MessageRow, 'authorId' | 'seq' | 'editedAt'>,
  cursors: readonly ReadCursor[],
): { userId: string; lastReadAt: Date }[] {
  const readers: { userId: string; lastReadAt: Date }[] = [];
  for (const other of cursors) {
    if (other.userId === row.authorId) continue;
    const readCurrent = other.lastReadSeq >= row.seq;
    const readAfterEdit =
      row.editedAt === null || (other.lastReadAt !== null && other.lastReadAt >= row.editedAt);
    if (readCurrent && readAfterEdit && other.lastReadAt !== null) {
      readers.push({ userId: other.userId, lastReadAt: other.lastReadAt });
    }
  }
  return readers;
}
