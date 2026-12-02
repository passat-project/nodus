import type { ConversationListItem } from '@nodus/contracts';
import {
  conversationUpdateBodySchema,
  createConversationBodySchema,
  ErrorCode,
  saveConversationDraftBodySchema,
} from '@nodus/contracts';

import { http, HttpResponse } from 'msw';

import { demoConversations } from '../../../../shared/mocks/data/chat.js';
import { demoTasks } from '../../../../shared/mocks/data/tasks.js';
import { demoUserListItems, userRef } from '../../../../shared/mocks/data/users.js';
import { actorUserRef, getMockActor } from '../../../../shared/mocks/mock-actor.js';
import { chatMessageHandlers } from './chat-message-handlers.js';
import { chatMutationHandlers } from './chat-mutation-handlers.js';
import { conversationMutationHandlers } from './conversation-mutation-handlers.js';
import { classifyConversationSearchMatch } from './conversation-search-mock.js';
import { favoriteHandlers } from './favorite-handlers.js';
import { letterConversationHandlers } from './letter-conversation-handlers.js';
import { projectConversationHandlers } from './project-conversation-handlers.js';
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
  /** Вкладки мессенджера (#252): scope=chats — люди и каналы, entities —
   *  чаты задач и писем, direct — только личные, без параметра — всё
   *  (пикеры, гейт ленты). Поиск (#956) — серверный: подстрока по названию,
   *  участникам, названию/номеру задачи или письма (паритет с API). */
  http.get('/api/v1/chat/conversations', ({ request }) => {
    const params = new URL(request.url).searchParams;
    const scope = params.get('scope') ?? 'all';
    const search = params.get('search') ?? '';
    const trimmedSearch = search.trim();
    const viewerId = getMockActor().id;
    const entity = (c: ConversationListItem) => c.type === 'task' || c.type === 'letter';
    const direct = (c: ConversationListItem) => c.type === 'direct';
    // Скрытые — только в поиске, с флагом (паритет с сервером, #1092).
    // В поиске (#1196) каждой строке выставляется `searchMatch` ('direct' выше 'member').
    const matched: ConversationListItem[] = [];
    for (const c of demoConversations) {
      if (trimmedSearch === '' && hiddenConversations.has(c.id)) continue;
      const inScope =
        scope === 'all' ||
        (scope === 'entities' ? entity(c) : scope === 'direct' ? direct(c) : !entity(c));
      if (!inScope) continue;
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

  /** Сводка непрочитанных по вкладкам (#409): та же семантика, что у
   *  серверного unread-summary — сумма unreadCount по всем видимым беседам,
   *  скрытые и «посмотреть позже» не входят. */
  http.get('/api/v1/chat/conversations/unread-summary', () => {
    const visible = demoConversations.filter((c) => !hiddenConversations.has(c.id) && !c.snoozed);
    const entity = (c: ConversationListItem) => c.type === 'task' || c.type === 'letter';
    const sum = (items: ConversationListItem[]) =>
      items.reduce((total, c) => total + c.unreadCount, 0);
    const chats = sum(visible.filter((c) => !entity(c)));
    const entities = sum(visible.filter(entity));
    return HttpResponse.json({ chats, entities, total: chats + entities });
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
      project: task.project,
      task: { id: task.id, number: task.number, title: task.title },
      letter: null,
      membersPreview: members,
      membersCount: members.length,
      lastMessage: null,
      lastActivityAt: null,
      unreadCount: 0,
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
      project: null,
      task: null,
      letter: null,
      membersPreview: [userRef(person.id)],
      membersCount: person.id === actorId ? 1 : 2,
      lastMessage: null,
      lastActivityAt: null,
      unreadCount: 0,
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

  /** Создание группового чата/канала (#91, реф окна Bitrix24): владелец —
   *  первый участник, матрица прав — дефолты сервера, аватарка — цветная
   *  заглушка из инициалов до старта MinIO (#57, право загрузки changeInfo). */
  http.post('/api/v1/chat/conversations', async ({ request }) => {
    const parsed = createConversationBodySchema.safeParse(await request.json());
    if (!parsed.success)
      return HttpResponse.json(
        { code: ErrorCode.VALIDATION_FAILED, message: 'Invalid body' },
        { status: 422 },
      );
    const members = (parsed.data.memberIds ?? [])
      .filter((id) => demoUserListItems.some((u) => u.id === id))
      .map((id) => userRef(id));
    const conversation: ConversationListItem = {
      id: crypto.randomUUID(),
      type: parsed.data.type,
      title: parsed.data.title,
      avatarUrl: null,
      myRole: 'owner',
      permissions: {
        changeInfo: 'admin',
        addMembers: 'member',
        removeMembers: 'admin',
        post: 'member',
        manageSettings: 'owner',
      },
      draft: null,
      visibility: parsed.data.visibility ?? 'closed',
      description: parsed.data.description ?? null,
      project: null,
      task: null,
      letter: null,
      membersPreview: [actorUserRef(), ...members],
      membersCount: 1 + members.length,
      lastMessage: null,
      lastActivityAt: null,
      unreadCount: 0,
      myLastReadSeq: 0,
      pinned: false,
      muted: false,
      snoozed: false,
    };
    demoConversations.unshift(conversation);
    return HttpResponse.json(conversation, { status: 201 });
  }),

  /** Контекстное меню беседы (ПКМ, реф Битрикс24, вердикт 14.09.2026):
   *  закрепить / звук / «посмотреть позже» / скрыть из списка. */
  http.patch('/api/v1/chat/conversations/:id', async ({ params, request }) => {
    const parsed = conversationUpdateBodySchema.safeParse(await request.json());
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
    const { hidden, ...flags } = parsed.data;
    Object.assign(conversation, flags);
    if (hidden !== undefined) {
      if (hidden) hiddenConversations.add(conversation.id);
      else hiddenConversations.delete(conversation.id);
    }
    return HttpResponse.json(conversation);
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
  ...chatMessageHandlers,
  ...conversationMutationHandlers,
  ...chatMutationHandlers,
  ...stickerHandlers,
  ...favoriteHandlers,
  ...vaultHandlers,
];
