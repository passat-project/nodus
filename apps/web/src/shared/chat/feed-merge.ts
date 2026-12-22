import type { ChatMessage, Paginated } from '@nodus/contracts';

/**
 * Мердж серверной страницы ленты/треда в кэш (#243 + #307). Кэш сообщений —
 * ПЛОСКИЙ Paginated (форма не меняется: его читают ws-apply, оптимистичные
 * отправки, реакции, прочтения); поверх nextCursor живёт маркер истории
 * oldestLoadedSeq — seq самого старого сообщения догруженной истории.
 *
 * Правила (#243, «шквальная отправка» + e2e «удаление хвоста»):
 * - серверный снимок — истина для СВОЕГО диапазона seq (новейшее окно):
 *   подтверждённая запись, отсутствующая в снимке внутри окна, НЕ
 *   возвращается призраком (удалена/ушла из окна);
 * - летящие темпы (seq=0) переносятся в хвост — снимок о них не знает;
 * - подтверждённое ПОСЛЕ отправки запроса и новее снимка (#1087: своё
 *   сообщение подтвердилось, пока летел рефеч, — гонка одновременных
 *   ответов в обсуждении) тоже переносится: снимок старше записи. Бывшее в
 *   кэше до запроса и пропавшее из снимка — уходит, как прежде (удаление
 *   хвоста). Без `knownBefore` правило не действует.
 *
 * Правила (#307, автопрогрузка истории):
 * - догруженная история (seq ∈ [oldestLoadedSeq, границы окна) СТАРШЕ
 *   свежего окна и в снимок не попадает просто потому, что окно новее —
 *   она ПЕРЕЖИВАЕТ рефеч (иначе первый же поллинг-рефеч стирал историю);
 * - маркер oldestLoadedSeq существует ⟺ в кэше есть история: без бэкфилла
 *   мердж ведёт себя ровно как прежний mergePendingIntoPage.
 * - nextCursor — граница «самое старое загруженное»: при выжившей истории
 *   держим прежний (окно могло уехать вперёд, но история в кэше по-прежнему
 *   доходит до старой границы), без истории — берём у снимка.
 */

/** Кэш страницы сообщений: Paginated + маркер догруженной истории (#307). */
export type HistoryPage = Paginated<ChatMessage> & {
  /** seq самого старого сообщения догруженной истории; нет бэкфилла — нет поля. */
  oldestLoadedSeq?: number;
};

/**
 * Граница «свежего окна» снимка — seq самого старого сообщения страницы.
 * В треде первым идёт КОРЕНЬ, его seq старше всех ответов (#1089), поэтому
 * границей истории там служит самый старый ОТВЕТ: иначе догруженные ответы
 * (seq > seq корня) не проходят проверку `seq < serverOldest` и стираются
 * каждым рефечем окна. Если ответов в снимке нет — граница по первому
 * сообщению (удалённые ответы историю не воскрешают).
 */
function snapshotOldest(items: readonly ChatMessage[], threadRootId?: string | null): number {
  if (!threadRootId) {
    return items.length > 0 ? (items[0]?.seq as number) : Number.POSITIVE_INFINITY;
  }
  let oldest = Number.POSITIVE_INFINITY;
  for (const item of items) {
    if (item.id !== threadRootId && item.seq > 0 && item.seq < oldest) oldest = item.seq;
  }
  return oldest !== Number.POSITIVE_INFINITY
    ? oldest
    : items.length > 0
      ? (items[0]?.seq as number)
      : Number.POSITIVE_INFINITY;
}

export function mergeHistoryPage(
  prev: HistoryPage | undefined,
  server: Paginated<ChatMessage>,
  knownBefore?: ReadonlySet<string>,
  options?: { threadRootId?: string | null },
): HistoryPage {
  if (!prev || prev.items.length === 0) return server;
  const threadRootId = options?.threadRootId ?? null;
  const serverIds = new Set(server.items.map((m) => m.id));
  const serverNonRootCount = threadRootId
    ? server.items.filter((m) => m.id !== threadRootId).length
    : server.items.length;
  const serverOldest = snapshotOldest(server.items, threadRootId);
  const marker = prev.oldestLoadedSeq;

  // Проверяем стыковку догруженной истории со свежим окном (#1711):
  // если за время офлайна/бурста пришло больше окна сообщений и пересечения
  // нет, оторванный кусок истории не склеиваем (иначе образуется неустранимая
  // «дыра» seq, которую нельзя догрузить пагинацией вверх).
  let historyConnected = false;
  if (marker !== undefined && serverNonRootCount > 0) {
    if (threadRootId) {
      historyConnected =
        server.nextCursor === null ||
        prev.items.some((m) => m.id !== threadRootId && m.seq > 0 && serverIds.has(m.id));
    } else {
      let prevMaxSeq = 0;
      let hasOverlap = false;
      for (const item of prev.items) {
        if (item.seq <= 0) continue;
        if (item.seq > prevMaxSeq) prevMaxSeq = item.seq;
        if (serverIds.has(item.id)) hasOverlap = true;
      }
      historyConnected = server.nextCursor === null || hasOverlap || prevMaxSeq >= serverOldest - 1;
    }
  }

  const history: ChatMessage[] = [];
  if (historyConnected && marker !== undefined) {
    for (const item of prev.items) {
      // История — только между маркером бэкфилла и границей свежего окна.
      // Корень треда живёт в снимке первым блоком, в историю не попадает.
      if (item.id === threadRootId) continue;
      if (item.seq >= marker && item.seq < serverOldest) {
        history.push(item);
      }
    }
  }
  const serverAuthorKeys = new Set(server.items.map((m) => `${m.author.id}|${m.clientMessageId}`));
  const carry = prev.items.filter(
    (m) =>
      m.seq === 0 &&
      !serverIds.has(m.id) &&
      !serverAuthorKeys.has(`${m.author.id}|${m.clientMessageId}`),
  );
  const serverNewest = server.items.reduce((max, m) => Math.max(max, m.seq), 0);
  const fresh = knownBefore
    ? prev.items
        .filter((m) => m.seq > serverNewest && !serverIds.has(m.id) && !knownBefore.has(m.id))
        .sort((a, b) => a.seq - b.seq)
    : [];
  // Тред: корень — первый блок окна (seq меньше ответов), поэтому он идёт
  // перед историей; иначе плоский кэш перестаёт быть возрастающим по seq и
  // Shift-выделение/копирование через диапазон индексов ломаются (#1089).
  const root = threadRootId ? server.items.find((m) => m.id === threadRootId) : undefined;
  const items = root
    ? [root, ...history, ...server.items.filter((m) => m.id !== root.id), ...fresh, ...carry]
    : [...history, ...server.items, ...fresh, ...carry];
  const hasHistory = history.length > 0;
  return {
    items,
    nextCursor: hasHistory ? prev.nextCursor : server.nextCursor,
    ...(hasHistory ? { oldestLoadedSeq: marker } : {}),
  };
}

/** id подтверждённых сообщений кэша — снимок на момент отправки рефеча
 *  (#1087): по нему мердж отличает «подтвердилось во время запроса» от
 *  «удалено на сервере». */
export function confirmedIds(page: HistoryPage | undefined): ReadonlySet<string> {
  return new Set((page?.items ?? []).filter((m) => m.seq > 0).map((m) => m.id));
}
