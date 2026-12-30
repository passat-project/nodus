/**
 * API-слой чата в shared (два потребителя — мессенджер и вкладка «Чат»
 * панели проекта; I6: фичи друг друга не импортируют). Ключи — единая
 * фабрика: инвалидации пересекают границы потребителей.
 *
 * Куст `conversations()` (#1051) — два класса ключей. СПИСКИ (сам список,
 * вкладки `scoped`, пикеры `search`, сводка непрочитанных) обновляются
 * событием любой беседы (`conversation-list-invalidation.ts`). ОДИНОЧНЫЕ
 * СТРОКИ (`direct`, `byTask`, `byLetter`, `byProject`, `conversationLookup`)
 * — только событием своей беседы (`conversation-rows.ts`): это find-or-create
 * с транзакцией на чтение, и прежде каждое чужое сообщение перечитывало их все.
 */
export const chatKeys = {
  all: ['chat'] as const,
  conversations: () => [...chatKeys.all, 'conversations'] as const,
  messages: (id: string) => [...chatKeys.all, 'messages', id] as const,
  thread: (id: string, rootId: string) =>
    [...chatKeys.all, 'messages', id, 'thread', rootId] as const,
  /** Закрепы беседы (A3): лента закрепов снапшотами. */
  pins: (id: string) => [...chatKeys.all, 'pins', id] as const,
  /** Состояния трэдов для текущего пользователя (раунд 3: точка «есть новые»
   *  на посте, кнопка «Следить»); под префиксом messages(id) НЕ живёт —
   *  инвалидация ленты его не трогает. */
  threadStates: (id: string) => [...chatKeys.all, 'threadStates', id] as const,
  /** Список обсуждений канала для панели «Обсуждения» (#1955): scope = mine | all. */
  channelThreads: (id: string, scope?: 'mine' | 'all') =>
    scope
      ? ([...chatKeys.all, 'channelThreads', id, scope] as const)
      : ([...chatKeys.all, 'channelThreads', id] as const),
  /** Личка с пользователем (открыть/создать direct по сотруднику). */
  direct: (userId: string) => [...chatKeys.conversations(), 'direct', userId] as const,
  /** Беседа задачи (#252): find-or-create по задаче для карточки — значок
   *  непрочитанного на вкладке чата. */
  byTask: (taskId: string) => [...chatKeys.conversations(), 'task', taskId] as const,
  byLetter: (letterId: string) => [...chatKeys.conversations(), 'letter', letterId] as const,
  /** Канал проекта (#52): find-or-create по проекту; не участнику — 404. */
  byProject: (projectId: string) => [...chatKeys.conversations(), 'project', projectId] as const,
  /** Общий чат проекта (#456): find-or-create `project_chat` по проекту. */
  byProjectChat: (projectId: string) =>
    [...chatKeys.conversations(), 'project-chat', projectId] as const,
  /** Ленивая беседа папки проекта (#456): `{ conversation | null, node }`. */
  byProjectNode: (projectId: string, nodeId: string) =>
    [...chatKeys.conversations(), 'project-node', projectId, nodeId] as const,
  /** Одиночная беседа по id (панель `ОБСУЖДЕНИЕ` в «Ленте», вкл. `readOnly`, #456). */
  conversation: (id: string) => [...chatKeys.conversations(), 'item', id] as const,
  /** Префикс списков проектов вкладки «Проекты» (не задевает `space-summary`/`feed`/`conversations` других проектов). */
  projectsLists: () => [...chatKeys.all, 'projects', 'list'] as const,
  /** Список проектов-участий и «Без проекта» вкладки «Проекты» (#456, #1510). */
  projects: (search?: string, includeClosed?: boolean, unreadOnly?: boolean) =>
    search || includeClosed || unreadOnly
      ? ([
          ...chatKeys.all,
          'projects',
          'list',
          {
            ...(search ? { search } : {}),
            ...(includeClosed ? { includeClosed: true } : {}),
            ...(unreadOnly ? { unreadOnly: true } : {}),
          },
        ] as const)
      : ([...chatKeys.all, 'projects', 'list'] as const),
  /** Сводка непрочитанных вкладок «Задачи»/«Письма» и состояния пространства (#1510). */
  projectSpaceSummary: (projectId: string) =>
    [...chatKeys.all, 'projects', projectId, 'space-summary'] as const,
  /** Префикс списков задач и писем внутри конкретного проекта (#1510). */
  projectConversationsPrefix: (projectId: string) =>
    [...chatKeys.all, 'projects', projectId, 'conversations'] as const,
  /** Список задач или писем внутри проекта либо «Без проекта» (#1510). */
  projectConversations: (
    projectId: string,
    kind: 'task' | 'letter',
    search?: string,
    includeClosed?: boolean,
    unreadOnly?: boolean,
  ) =>
    [
      ...chatKeys.all,
      'projects',
      projectId,
      'conversations',
      kind,
      {
        ...(search ? { search } : {}),
        ...(includeClosed ? { includeClosed: true } : {}),
        ...(unreadOnly ? { unreadOnly: true } : {}),
      },
    ] as const,
  /** Общая «Лента» проекта (`ASC`, курсор назад, #456). */
  projectFeed: (projectId: string) => [...chatKeys.all, 'projects', projectId, 'feed'] as const,
  /** Сводка живых папок проекта для дерева вкладки «Папки» (#456). */
  projectNodesSummary: (projectId: string) =>
    [...chatKeys.all, 'projects', projectId, 'nodes-summary'] as const,
  /** Вкладка мессенджера (#252, #456, #1510): серверный фильтр типа, поиск, завершённые и непрочитанные. */
  scoped: (
    scope: ConversationScope,
    search?: string,
    includeClosed?: boolean,
    unreadOnly?: boolean,
  ) =>
    search || includeClosed || unreadOnly
      ? ([
          ...chatKeys.conversations(),
          'scope',
          scope,
          {
            ...(search ? { search } : {}),
            ...(includeClosed ? { includeClosed: true } : {}),
            ...(unreadOnly ? { unreadOnly: true } : {}),
          },
        ] as const)
      : ([...chatKeys.conversations(), 'scope', scope] as const),
  /** Поиск бесед для пикеров (пересылка, #956): один запрос, без пагинации. */
  search: (q: string) => [...chatKeys.conversations(), 'search', q] as const,
  /** Сводка непрочитанных по вкладкам (#409): точная сумма по всем беседам;
   *  обновляется вместе со списком. */
  unreadSummary: () => [...chatKeys.conversations(), 'unread-summary'] as const,
  /** Участники беседы (#186): панель с ролями; search — часть ключа. */
  members: (id: string) => [...chatKeys.all, 'members', id] as const,
  /** Очередь непрочитанных упоминаний и непросмотренных реакций беседы (#1845). */
  unreadAnchors: (id: string) => [...chatKeys.all, 'unreadAnchors', id] as const,
  /** Политика важных (#177): счётчик дневного лимита попапа молнии. */
  urgentPolicy: () => [...chatKeys.all, 'urgentPolicy'] as const,
  /** Deep-link на беседу за пределами первой страницы (#225): поиск по
   *  страницам списка; найденная строка дописывается в первую страницу. */
  conversationLookup: (id: string) => [...chatKeys.conversations(), 'lookup', id] as const,
  /** Сообщения по id (окно перехода, #380): файлы/сообщения итога вне
   *  загруженной ленты. Снимок по id — WS-события его не сбрасывают. */
  lookup: (id: string, ids: readonly string[]) =>
    [...chatKeys.all, 'lookup', id, [...ids].sort().join(',')] as const,
};

export type ConversationScope = 'chats' | 'tasks' | 'letters' | 'all';
