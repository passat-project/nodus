import type { InfiniteData, QueryClient } from '@tanstack/react-query';
import type {
  ChatMessageReadPayload,
  ChatUnreadSummary,
  ConversationListItem,
  Paginated,
  ReadConversationResult,
  UnreadBuckets,
} from '@nodus/contracts';

import { chatKeys } from './chat-keys.js';

/**
 * Подтверждение квитанции просмотров в кэше (#1127): число непрочитанного
 * пишет ТОЛЬКО сервер — клиент применяет остаток из ответа POST /read
 * (`unreadCount`: тот же предикат, что список бесед) и ничего не угадывает.
 *
 * Прежде клиент ставил слепой ноль на любую успешную квитанцию: «видел 4 из
 * 8» мигало нулём и возвращалось «4» после рефеча, а непрочитанные НИЖЕ
 * вьюпорта числились прочитанными до следующего опроса. Отказ квитанции
 * проглатывался — сообщение на экране, счётчик стоит.
 *
 * Три правила применения:
 * - отставшая квитанция (в кэше уже более поздняя отметка чтения) не применяется;
 * - копия строки, знающая сообщения новее квитанции (`lastSeq`), числом не
 *   правится — её число уже учитывает их;
 * - летящие перезапросы куста отменяются: они читали сервер ДО коммита
 *   квитанции и легли бы поверх числа отставшим значением. Отменённое
 *   переспрашивается — его могло нести чужое событие.
 */

type Cached =
  | Paginated<ConversationListItem>
  | InfiniteData<Paginated<ConversationListItem>>
  | ConversationListItem;

/** Строки любой формы кэша куста: список, бесконечные вкладки, одиночная строка. */
function itemsOf(data: Cached): ConversationListItem[] {
  if ('pages' in data) return data.pages.flatMap((page) => page.items);
  return 'items' in data ? data.items : [data];
}

function replaceItems(data: Cached, items: ConversationListItem[]): Cached {
  if ('pages' in data) {
    let offset = 0;
    return {
      ...data,
      pages: data.pages.map((page) => {
        const slice = items.slice(offset, offset + page.items.length);
        offset += page.items.length;
        return { ...page, items: slice };
      }),
    };
  }
  return 'items' in data ? { ...data, items } : (items[0] as Cached);
}

/** Число квитанции применимо: копия не опередила её ни отметкой чтения, ни сообщениями. */
function countsFor(row: ConversationListItem, receipt: ReadConversationResult): boolean {
  return (
    (row.myLastReadSeq ?? 0) <= receipt.upToSeq && (row.lastMessage?.seq ?? 0) <= receipt.lastSeq
  );
}

function withReceipt(
  row: ConversationListItem,
  receipt: ReadConversationResult,
): ConversationListItem {
  return {
    ...row,
    myLastReadSeq: Math.max(row.myLastReadSeq ?? 0, receipt.upToSeq),
    ...(countsFor(row, receipt)
      ? { unreadCount: receipt.unreadCount, unread: receipt.unread }
      : {}),
  };
}

/** Вычитает покомпонентную дельту бакетов непрочитанного, не опуская ниже нуля. */
function subtractBuckets(
  base: UnreadBuckets,
  before: UnreadBuckets,
  after: UnreadBuckets,
): UnreadBuckets {
  return {
    urgent: Math.max(0, base.urgent - (before.urgent - after.urgent)),
    important: Math.max(0, base.important - (before.important - after.important)),
    normal: Math.max(0, base.normal - (before.normal - after.normal)),
    quiet: Math.max(0, base.quiet - (before.quiet - after.quiet)),
  };
}

/** Сводка 4 вкладок и дедуплицированного `total` — точной разницей по бакетам (#456). */
function adjustSummary(
  queryClient: QueryClient,
  before: ConversationListItem,
  after: UnreadBuckets,
): void {
  if (before.snoozed) return;
  const prev = before.unread;
  const changed =
    prev.urgent !== after.urgent ||
    prev.important !== after.important ||
    prev.normal !== after.normal ||
    prev.quiet !== after.quiet;
  if (!changed) return;
  const isProjectManaged =
    before.type === 'project_chat' ||
    before.type === 'project_node' ||
    (before.type === 'project_channel' && before.project != null);
  const inChats = before.type !== 'task' && before.type !== 'letter' && !isProjectManaged;
  const inProjects = before.project != null;
  const inTasks = before.type === 'task';
  const inLetters = before.type === 'letter';

  queryClient.setQueryData<ChatUnreadSummary>(chatKeys.unreadSummary(), (old) => {
    if (!old) return old;
    return {
      chats: inChats ? subtractBuckets(old.chats, prev, after) : old.chats,
      projects: inProjects ? subtractBuckets(old.projects, prev, after) : old.projects,
      tasks: inTasks ? subtractBuckets(old.tasks, prev, after) : old.tasks,
      letters: inLetters ? subtractBuckets(old.letters, prev, after) : old.letters,
      total: subtractBuckets(old.total, prev, after),
    };
  });

  if (before.project) {
    void queryClient.invalidateQueries({ queryKey: [...chatKeys.all, 'projects'] });
    void queryClient.invalidateQueries({ queryKey: chatKeys.projectFeed(before.project.id) });
    void queryClient.invalidateQueries({
      queryKey: chatKeys.projectNodesSummary(before.project.id),
    });
  }
}

/**
 * Провести подтверждение квитанции по всем копиям строки в кэше куста бесед
 * (список, вкладки, поиск, одиночные строки) и по сводке непрочитанного.
 * Отменённые летящие перезапросы переспрашиваются в конце.
 */
export async function applyReadReceipt(
  queryClient: QueryClient,
  conversationId: string,
  receipt: ReadConversationResult,
): Promise<void> {
  const bush = chatKeys.conversations();
  const flying = queryClient.getQueryCache().findAll({ queryKey: bush, fetchStatus: 'fetching' });
  await Promise.all(
    flying.map((query) => queryClient.cancelQueries({ queryKey: query.queryKey, exact: true })),
  );

  const counted = queryClient
    .getQueriesData<Cached>({ queryKey: bush })
    .flatMap(([, data]) => (data ? itemsOf(data) : []))
    .find((row) => row.id === conversationId && countsFor(row, receipt));
  queryClient.setQueriesData<Cached>({ queryKey: bush }, (data) => {
    if (!data) return data;
    const items = itemsOf(data);
    if (!items.some((row) => row.id === conversationId)) return data;
    return replaceItems(
      data,
      items.map((row) => (row.id === conversationId ? withReceipt(row, receipt) : row)),
    );
  });
  if (counted) adjustSummary(queryClient, counted, receipt.unread);
  else void queryClient.invalidateQueries({ queryKey: chatKeys.unreadSummary() });

  if (flying.length > 0) {
    await Promise.all(
      flying.map((query) => queryClient.refetchQueries({ queryKey: query.queryKey, exact: true })),
    );
  }
}

/**
 * Прочтение на ДРУГОМ устройстве (#771): своё `chat.message_read` двигает
 * `myLastReadSeq` во всех копиях строки, а точный остаток сервера
 * (`unreadCount` события) применяет только к копии, которая не знает
 * сообщений новее квитанции, — более новое непрочитанное не гасим.
 * Сводка правится разницей, как у собственного POST /read (#1127).
 */
export function applyOwnReadEvent(
  queryClient: QueryClient,
  payload: Pick<
    ChatMessageReadPayload,
    'conversationId' | 'upToSeq' | 'unreadCount' | 'unread' | 'lastSeq'
  >,
): boolean {
  const { conversationId, upToSeq, unreadCount, unread, lastSeq } = payload;
  const bush = chatKeys.conversations();
  if (typeof upToSeq !== 'number') {
    void queryClient.invalidateQueries({ queryKey: bush });
    return true;
  }
  // Верхняя граница известных серверу сообщений на момент расчёта unreadCount:
  // при частичном прочтении (upToSeq < lastSeq) остаток валиден, пока кэш не
  // знает сообщений новее lastSeq.
  const knownSeq = lastSeq ?? upToSeq;
  // Квитанция с другого устройства обгоняет летящий список: ответ, начатый
  // до неё, вернул бы старый курсор/счётчик — отменяем и переспрашиваем.
  const flying = queryClient.getQueryCache().findAll({ queryKey: bush, fetchStatus: 'fetching' });
  if (flying.length > 0) {
    void Promise.all(
      flying.map((query) => queryClient.cancelQueries({ queryKey: query.queryKey, exact: true })),
    ).then(() =>
      Promise.all(
        flying.map((query) =>
          queryClient.refetchQueries({ queryKey: query.queryKey, exact: true }),
        ),
      ),
    );
  }
  const counted = queryClient
    .getQueriesData<Cached>({ queryKey: bush })
    .flatMap(([, data]) => (data ? itemsOf(data) : []))
    .find(
      (row) =>
        row.id === conversationId &&
        (row.myLastReadSeq ?? 0) <= upToSeq &&
        (row.lastMessage?.seq ?? 0) <= knownSeq,
    );

  queryClient.setQueriesData<Cached>({ queryKey: bush }, (data) => {
    if (!data) return data;
    const items = itemsOf(data);
    if (!items.some((row) => row.id === conversationId)) return data;
    return replaceItems(
      data,
      items.map((row) => {
        if (row.id !== conversationId) return row;
        const fresh =
          unreadCount !== undefined &&
          (row.myLastReadSeq ?? 0) <= upToSeq &&
          (row.lastMessage?.seq ?? 0) <= knownSeq;
        return {
          ...row,
          myLastReadSeq: Math.max(row.myLastReadSeq ?? 0, upToSeq),
          ...(fresh ? { unreadCount, ...(unread ? { unread } : {}) } : {}),
        };
      }),
    );
  });

  if (counted && unread !== undefined) adjustSummary(queryClient, counted, unread);
  else void queryClient.invalidateQueries({ queryKey: bush });
  return true;
}
