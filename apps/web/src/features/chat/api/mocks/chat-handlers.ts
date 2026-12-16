import {
  EMPTY_UNREAD_BUCKETS,
  ErrorCode,
  addUnreadBuckets,
  hasActionableUnread,
  saveConversationDraftBodySchema,
  totalUnreadBuckets,
  type ConversationListItem,
  type UnreadBuckets,
} from '@nodus/contracts';

import { http, HttpResponse } from 'msw';

import { demoConversations } from '../../../../shared/mocks/data/chat.js';
import { demoTasks } from '../../../../shared/mocks/data/tasks.js';
import { demoUserListItems, userRef } from '../../../../shared/mocks/data/users.js';
import { getMockActor } from '../../../../shared/mocks/mock-actor.js';
import { backlinksHandlers } from './backlinks-handlers.js';
import { chatMessageHandlers } from './chat-message-handlers.js';
import { chatMutationHandlers } from './chat-mutation-handlers.js';
import { pollMockHandlers } from './poll-mock-handlers.js';
import { conversationMutationHandlers } from './conversation-mutation-handlers.js';
import { classifyConversationSearchMatch } from './conversation-search-mock.js';
import { favoriteHandlers } from './favorite-handlers.js';
import { letterConversationHandlers } from './letter-conversation-handlers.js';
import { projectConversationHandlers } from './project-conversation-handlers.js';
import { projectSpaceHandlers } from './project-space-handlers.js';
import { vaultHandlers } from './vault-handlers.js';
import { stickerHandlers } from './sticker-handlers.js';
import { hiddenConversations } from './chat-mock-state.js';

/** Мок-хендлеры списка, поиска, создания, черновиков и флагов бесед. */
const conversationHandlers = [
  // Политика важных (#177): счётчик попапа молнии. Мок отдаёт полный лимит
  // (NOTIFY_URGENT_DAILY_LIMIT дефолт) — исчерпание демонстрирует живой стек.
  http.get('/api/v1/chat/urgent/policy', () =>
    HttpResponse.json({ remaining: 3, limit: 3, resetAt: null, groupMax: 20 }),
  ),
  /** Вкладки мессенджера (#252, #456): scope=chats (личные, группы и
   *  непроектные каналы), tasks, letters, direct, all. Завершённые сущности
   *  автоскрываются при 0 непрочитанных, если не включён includeClosed/поиск. */
  http.get('/api/v1/chat/conversations', ({ request }) => {
    const params = new URL(request.url).searchParams;
    const scope = params.get('scope') ?? 'all';
    const search = params.get('search') ?? '';
    const includeClosed = params.get('includeClosed') === 'true';
    const unreadOnly = params.get('unreadOnly') === 'true';
    const trimmedSearch = search.trim();
    const viewerId = getMockActor().id;
    const isTask = (c: ConversationListItem) => c.type === 'task';
    const isLetter = (c: ConversationListItem) => c.type === 'letter';
    const isDirect = (c: ConversationListItem) => c.type === 'direct';
    const isProjectManaged = (c: ConversationListItem) =>
      c.type === 'project_chat' ||
      c.type === 'project_node' ||
      (c.type === 'project_channel' && c.project !== null);
    const matched: ConversationListItem[] = [];
    for (const c of demoConversations) {
      if (c.readOnly) continue;
      if (trimmedSearch === '' && hiddenConversations.has(c.id)) continue;
      const inScope =
        scope === 'all' ||
        (scope === 'tasks'
          ? isTask(c)
          : scope === 'letters'
            ? isLetter(c)
            : scope === 'direct'
              ? isDirect(c)
              : !isTask(c) && !isLetter(c) && !isProjectManaged(c));
      if (!inScope) continue;
      if (
        trimmedSearch === '' &&
        !includeClosed &&
        (scope === 'tasks' || scope === 'letters') &&
        c.entityClosed &&
        !hasActionableUnread(c.unread)
      ) {
        continue;
      }
      if (unreadOnly && (c.snoozed || totalUnreadBuckets(c.unread) === 0)) continue;
      const match =
        trimmedSearch === '' ? null : classifyConversationSearchMatch(c, trimmedSearch, viewerId);
      if (trimmedSearch !== '' && match === null) continue;
      const item: ConversationListItem = {
        ...c,
        ...(hiddenConversations.has(c.id) ? { hidden: true } : {}),
        ...(match ? { searchMatch: match } : {}),
      };
      matched.push(item);
    }
    if (trimmedSearch !== '') {
      matched.sort((a, b) => {
        const ra = a.searchMatch === 'member' ? 1 : 0;
        const rb = b.searchMatch === 'member' ? 1 : 0;
        return ra - rb;
      });
    }
    return HttpResponse.json({
      items: matched,
      nextCursor: null,
    });
  }),

  /** Сводка непрочитанных по 2 рабочим потокам (`chats`, `projects`) и `total` без пересечений (#1510). */
  http.get('/api/v1/chat/conversations/unread-summary', () => {
    const visible = demoConversations.filter(
      (c) => !c.readOnly && !hiddenConversations.has(c.id) && !c.snoozed,
    );
    const sum = (items: ConversationListItem[]): UnreadBuckets =>
      items.reduce((acc, c) => addUnreadBuckets(acc, c.unread), { ...EMPTY_UNREAD_BUCKETS });
    const isProjectStream = (c: ConversationListItem) =>
      c.type === 'task' ||
      c.type === 'letter' ||
      c.type === 'project_chat' ||
      c.type === 'project_node' ||
      (c.type === 'project_channel' && c.project !== null);
    const chats = sum(visible.filter((c) => !isProjectStream(c)));
    const projects = sum(visible.filter((c) => isProjectStream(c)));
    const total = addUnreadBuckets(chats, projects);
    return HttpResponse.json({ chats, projects, total });
  }),

  /** Чат задачи (#252): find-or-create беседы `type='task'` по задаче;
   *  состав — постановщик, ответственный и участники задачи. */
  http.get('/api/v1/chat/conversations/by-task/:taskId', ({ params }) => {
    const taskId = String(params.taskId);
    const existing = demoConversations.find((c) => c.type === 'task' && c.task?.id === taskId);
    if (existing) return HttpResponse.json(existing);
    const task = demoTasks.find((t) => t.id === taskId);
    if (!task)
      return HttpResponse.json(
        { code: ErrorCode.NOT_FOUND, message: 'Task not found' },
        { status: 404 },
      );
    const members = [task.creator, task.assignee, ...task.participants].filter(
      (m, i, all): m is NonNullable<typeof m> =>
        m !== null && all.findIndex((x) => x?.id === m.id) === i,
    );
    const conversation: ConversationListItem = {
      id: crypto.randomUUID(),
      type: 'task',
      title: null,
      avatarUrl: null,
      myRole: 'member',
      permissions: {
        changeInfo: 'admin',
        addMembers: 'member',
        removeMembers: 'admin',
        post: 'member',
        manageSettings: 'owner',
      },
      draft: null,
      visibility: null,
      description: null,
      systemKey: null,
      project: task.project,
      task: { id: task.id, number: task.number, title: task.title },
      letter: null,
      membersPreview: members,
      membersCount: members.length,
      lastMessage: null,
      lastActivityAt: null,
      unreadCount: 0,
      unread: { ...EMPTY_UNREAD_BUCKETS },
      myLastReadSeq: 0,
      pinned: false,
      muted: false,
      snoozed: false,
    };
    demoConversations.push(conversation);
    return HttpResponse.json(conversation);
  }),

  /** Личный диалог с сотрудником (карточка сотрудника — чат всегда справа):
   * find-or-create по участнику (идемпотентно); диалог с собой — «заметки
   * для себя» (модель «Избранного» мессенджеров). */
  http.post('/api/v1/chat/conversations/direct/:userId', ({ params }) => {
    const userId = String(params.userId);
    const actorId = getMockActor().id;
    const existing = demoConversations.find(
      (c) =>
        c.type === 'direct' &&
        (userId === actorId
          ? c.membersPreview.length === 1 && c.membersPreview[0]?.id === actorId
          : c.membersPreview.some((m) => m.id === userId)),
    );
    if (existing) return HttpResponse.json(existing);
    const person = demoUserListItems.find((u) => u.id === userId);
    if (!person)
      return HttpResponse.json(
        { code: ErrorCode.NOT_FOUND, message: 'User not found' },
        { status: 404 },
      );
    const conversation: ConversationListItem = {
      id: crypto.randomUUID(),
      type: 'direct',
      title: null,
      avatarUrl: null,
      myRole: 'member',
      permissions: {
        changeInfo: 'admin',
        addMembers: 'member',
        removeMembers: 'admin',
        post: 'member',
        manageSettings: 'owner',
      },
      draft: null,
      visibility: null,
      description: null,
      systemKey: null,
      project: null,
      task: null,
      letter: null,
      membersPreview: [userRef(person.id)],
      membersCount: person.id === actorId ? 1 : 2,
      lastMessage: null,
      lastActivityAt: null,
      unreadCount: 0,
      unread: { ...EMPTY_UNREAD_BUCKETS },
      myLastReadSeq: 0,
      pinned: false,
      muted: false,
      snoozed: false,
    };
    demoConversations.push(conversation);
    return HttpResponse.json(conversation, { status: 201 });
  }),

  /** Черновик пользователя (контракт #91): клиент шлёт PUT с debounce 1000 мс
   *  после паузы набора + flush при переключении беседы и скрытии вкладки;
   *  пустой текст = очистка. revision растёт монотонно (last-write-wins). */
  http.put('/api/v1/chat/conversations/:id/draft', async ({ params, request }) => {
    const parsed = saveConversationDraftBodySchema.safeParse(await request.json());
    if (!parsed.success)
      return HttpResponse.json(
        { code: ErrorCode.VALIDATION_FAILED, message: 'Invalid body' },
        { status: 422 },
      );
    const conversation = demoConversations.find((c) => c.id === params.id);
    if (!conversation)
      return HttpResponse.json(
        { code: ErrorCode.NOT_FOUND, message: 'Conversation not found' },
        { status: 404 },
      );
    conversation.draft = parsed.data.text
      ? {
          text: parsed.data.text,
          revision: (conversation.draft?.revision ?? 0) + 1,
          updatedAt: new Date().toISOString(),
        }
      : null;
    return HttpResponse.json(conversation.draft);
  }),
];

/** Единый агрегат мок-хендлеров чата: беседы (`chat-handlers.ts`),
 *  лента/отправка/просмотры/треды (`chat-message-handlers.ts`) и мутации
 *  сообщений линии A (`chat-mutation-handlers.ts`). Порядок важен: более
 *  специфичные маршруты (`:id/pins`, `:id/forward`) MSW матчит по шаблону,
 *  конфликтов с `:id/messages` нет. */
export const chatHandlers = [
  // Буквальные by-letter/by-project — до параметрических маршрутов бесед
  // (gotcha msw-query).
  ...letterConversationHandlers,
  ...projectConversationHandlers,
  ...conversationHandlers,
  ...projectSpaceHandlers,
  ...chatMessageHandlers,
  ...conversationMutationHandlers,
  ...chatMutationHandlers,
  ...pollMockHandlers,
  ...stickerHandlers,
  ...favoriteHandlers,
  ...vaultHandlers,
  ...backlinksHandlers,
];
