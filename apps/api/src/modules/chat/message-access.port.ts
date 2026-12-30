import type { UnreadBuckets } from '@nodus/contracts';

import type { TransactionClient } from '../../core/database/transaction-runner.js';

/**
 * Read-порт доступа к сообщению (ADR-0012, #37): модуль задач проверяет,
 * что актор видит сообщение, из которого создаёт задачу («В задачу») или
 * которое закрепляет в результате, и берёт снимок для цепочки
 * происхождения — не трогая таблицы чата (I3/I6). null — сообщения нет,
 * оно удалено или актор не участник беседы (без различия — нет оракула).
 * #380: снимок несёт число вложений (файлы итога — вложения чата задачи),
 * батч-чтения принимают клиент транзакции вызывающего (gotcha realtime:
 * чтение мимо tx-клиента занимает второе соединение пула).
 */
export const CHAT_MESSAGE_ACCESS = Symbol('CHAT_MESSAGE_ACCESS');

export interface ChatMessageSnapshot {
  messageId: string;
  conversationId: string;
  conversationTitle: string | null;
  /** Начало текста (до 160 символов) для узла цепочки. */
  excerpt: string;
  /** Живых вложений-файлов/изображений (стикеры не считаются, #380). */
  attachmentCount: number;
  /** id живых вложений — проверка выбранных файлов итога (#965). */
  attachmentIds: string[];
}

export interface ChatMessageAccess {
  snapshot(messageId: string, userId: string): Promise<ChatMessageSnapshot | null>;
  /** Обсуждение задачи (#252): задача беседы `type='task'` и число живых
   *  сообщений ленты (денорм `commentsCount`); null — беседа не задачи. */
  taskDiscussion(conversationId: string): Promise<{ taskId: string; count: number } | null>;
  /** Живые сообщения беседы ЗАДАЧИ по id (#380): один SQL с проверкой
   *  членства — чужая беседа/не участник/удалённое молча выпадают. */
  taskMessages(
    taskId: string,
    messageIds: readonly string[],
    userId: string,
    tx?: TransactionClient,
  ): Promise<ChatMessageSnapshot[]>;
  /** Число живых вложений у сообщений (#380): факт задачи, а не зрителя —
   *  членство не проверяется (нужно движку для гейта `result_files`). */
  countAttachments(messageIds: readonly string[], tx?: TransactionClient): Promise<number>;
  /** Живые вложения результата внутри беседы задачи (#965): выбор по
   *  файлам действует внутри сообщения; сообщение без выбранных вложений
   *  отдаёт все свои файлы. Гейт `result_files` не доверяет снимку. */
  countResultAttachments(
    taskId: string,
    messageIds: readonly string[],
    attachmentIds: readonly string[],
    tx?: TransactionClient,
  ): Promise<number>;
  /** Батч-подсчёт непрочитанных пользователем сообщений в чатах задач (#2028):
   *  учитываются живые `text`/`poll` сообщения ленты (`seq > last_feed_read_seq`) и
   *  наблюдаемых тредов (`seq > thread_participants.last_read_seq`), кроме собственных
   *  и системных строк; отметка «Посмотреть позже» (`snoozed`) счётчик не подавляет (#1960). */
  taskUnreadCounts?(
    taskIds: readonly string[],
    userId: string,
    tx?: TransactionClient,
  ): Promise<Map<string, number>>;
  /** Батч-подсчёт непрочитанных сообщений чатов задач по 4 уровням важности (`UNREAD_BUCKETS_LATERAL`, #2068). */
  taskUnreadBuckets?(
    taskIds: readonly string[],
    userId: string,
    tx?: TransactionClient,
  ): Promise<Map<string, UnreadBuckets>>;
  /** Идентификаторы незакрытых задач, в чатах которых у пользователя есть
   *  хотя бы одно непрочитанное обычное сообщение (`text`/`poll`, не своё, #2028). */
  unreadTaskIds?(userId: string, tx?: TransactionClient): Promise<string[]>;
}
