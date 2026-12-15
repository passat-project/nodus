// I5-обоснование: мок-набор БЕСЕД чата (данные, не god-object) — одна
// ответственность «демо-беседы»; сообщения — chat-messages.ts, письма —
// chat-letters.ts, закрепы-демо — внизу файла.
import type { ChatMessage, ConversationListItem, MessagePin } from '@nodus/contracts';

import { letterMessages, rawLetterConversations } from './chat-letters.js';
import { channelMessages } from './chat-messages.js';
import {
  projectSpaceMessages,
  rawProjectSpaceConversations,
  type RawDemoConversation,
} from './chat-project-space.js';
import { voiceDemoMessages } from './chat-voice-messages.js';
import { isoAgo } from './dates.js';
import { demoTaskMessages, projectRefs, tid } from './tasks.js';
import { userIds, userRef } from './users.js';

// Реэкспорт cid для потребителей (projects.ts, letters.ts) — исторически
// импортируется отсюда; определение — в chat-ids.ts (против цикла импортов).
export { cid } from './chat-ids.js';
import { cid, mid } from './chat-ids.js';

/** Канал проекта создаётся АВТОМАТИЧЕСКИ при создании проекта (вердикт
 *  владельца 2026-09-10): канал есть у каждого проекта демо-набора.
 *  Чаты задач (type=task) — обсуждения конкретных задач для вкладки
 *  «Чаты задач» мессенджера (вердикт владельца 2026-09-10, раунд 2). */
/** Флаги состояния беседы (закреплена/звук/«посмотреть позже») добавляются
 *  map-ом: демо-литералы чистые, моки-обработчики ПКМ-меню правят флаги
 *  inplace (контекстное меню беседы, реф Битрикс24, вердикт 14.09.2026). */
const rawConversations: RawDemoConversation[] = [
  {
    id: cid(1),
    type: 'project_channel',
    title: 'Новости компании',
    avatarUrl: null,
    project: null,
    task: null,
    letter: null,
    membersPreview: [
      userRef(userIds.klimovich),
      userRef(userIds.shaiderova),
      userRef(userIds.vinnichek),
    ],
    lastMessage: null,
    unreadCount: 2,
  },
  {
    id: cid(2),
    type: 'project_channel',
    title: projectRefs.p3.name,
    avatarUrl: null,
    project: projectRefs.p3,
    task: null,
    letter: null,
    membersPreview: [userRef(userIds.klevantovich), userRef(userIds.klimovich)],
    lastMessage: null,
    unreadCount: 0,
    entityClosed: true,
  },
  {
    id: cid(6),
    type: 'project_channel',
    title: projectRefs.p1.name,
    avatarUrl: null,
    project: projectRefs.p1,
    task: null,
    letter: null,
    membersPreview: [userRef(userIds.klimovich), userRef(userIds.shaiderova)],
    lastMessage: null,
    unreadCount: 1,
  },
  {
    id: cid(7),
    type: 'project_channel',
    title: projectRefs.p2.name,
    avatarUrl: null,
    project: projectRefs.p2,
    task: null,
    letter: null,
    membersPreview: [userRef(userIds.akulich), userRef(userIds.klimovich)],
    lastMessage: null,
    unreadCount: 0,
  },
  {
    id: cid(8),
    type: 'project_channel',
    title: projectRefs.p4.name,
    avatarUrl: null,
    project: projectRefs.p4,
    task: null,
    letter: null,
    membersPreview: [userRef(userIds.vinnichek), userRef(userIds.klimovich)],
    lastMessage: null,
    unreadCount: 3,
  },
  {
    id: cid(3),
    type: 'group',
    title: 'BIM-команда',
    avatarUrl: null,
    project: null,
    task: null,
    letter: null,
    membersPreview: [userRef(userIds.klevantovich), userRef(userIds.akulich)],
    lastMessage: null,
    unreadCount: 0,
  },
  {
    id: cid(4),
    type: 'direct',
    title: null,
    avatarUrl: null,
    project: null,
    task: null,
    letter: null,
    membersPreview: [userRef(userIds.vinnichek)],
    lastMessage: null,
    unreadCount: 1,
    unread: { urgent: 0, important: 1, normal: 0, quiet: 0 },
  },
  {
    id: cid(5),
    type: 'direct',
    title: null,
    avatarUrl: null,
    project: null,
    task: null,
    letter: null,
    membersPreview: [userRef(userIds.polomar)],
    lastMessage: null,
    unreadCount: 0,
  },
  {
    // «Заметки» — диалог с собой (модель Битрикс24): живёт в списке бесед
    // мессенджера и в экспресс-ленте правой полосы ПОСТОЯННО (вердикт
    // владельца 15.09.2026: «заметки пропали даже в мессенджере»).
    id: cid(11),
    type: 'direct',
    title: null,
    avatarUrl: null,
    project: null,
    task: null,
    letter: null,
    membersPreview: [userRef(userIds.klimovich)],
    lastMessage: null,
    unreadCount: 0,
  },
  {
    id: cid(9),
    type: 'task',
    title: null,
    avatarUrl: null,
    project: projectRefs.p4,
    task: {
      id: tid(5),
      number: 105,
      title: 'Подготовить ответ заказчику по замечаниям',
      type: {
        id: '00000000-0000-4000-8000-000000001001',
        code: 'assignment',
        category: 'task',
        name: 'Поручение',
        icon: 'square-check',
        color: 'info',
      },
    },
    letter: null,
    membersPreview: [userRef(userIds.klimovich), userRef(userIds.vinnichek)],
    lastMessage: null,
    unreadCount: 1,
    unread: { urgent: 0, important: 0, normal: 1, quiet: 0 },
  },
  {
    id: cid(10),
    type: 'task',
    title: null,
    avatarUrl: null,
    project: projectRefs.p4,
    task: {
      id: tid(2),
      number: 102,
      title: 'Разработать модель 3D по облаку точек',
      type: {
        id: '00000000-0000-4000-8000-000000001002',
        code: 'design',
        category: 'task',
        name: 'Проектирование',
        icon: 'drafting-compass',
        color: 'orange',
      },
    },
    letter: null,
    membersPreview: [userRef(userIds.klimovich), userRef(userIds.matorin)],
    lastMessage: null,
    unreadCount: 0,
  },
];

/** Беседы писем (chat-letters.ts) доливаются в общий список: флаги состояния
 *  (ПКМ-меню) у них те же, lastMessage считается общим циклом ниже. */
export const demoConversations: ConversationListItem[] = [
  ...rawConversations,
  ...rawLetterConversations,
  ...rawProjectSpaceConversations,
].map((c) => ({
  ...c,
  unread: c.unread ?? {
    urgent: 0,
    important: c.type === 'direct' ? c.unreadCount : 0,
    normal: c.type === 'direct' ? 0 : c.unreadCount,
    quiet: 0,
  },
  // Роль текущего пользователя в демо-беседах: мок-юзер — участник
  // (create-ответ в chat-handlers отдаёт owner); матрица — серверные дефолты.
  myRole: 'member' as const,
  permissions: {
    changeInfo: 'admin',
    addMembers: 'member',
    removeMembers: 'admin',
    post: 'member',
    manageSettings: 'owner',
  },
  pinned: false,
  muted: false,
  snoozed: false,
  // Черновик — состояние пользователя (контракт #91): серверный мок пуст,
  // живой черновик — в клиентском сторе, синхронизация PUT-ом с debounce.
  draft: null,
  visibility:
    c.type === 'project_channel'
      ? c.project
        ? 'closed'
        : 'open'
      : c.type === 'group' || c.type === 'project_chat' || c.type === 'project_node'
        ? 'closed'
        : null,
  description: null,
  // Всего участников, считая мок-юзера: превью его не содержит (кроме
  // «Заметок», где он и есть единственный участник).
  membersCount: c.membersPreview.some((m) => m.id === userIds.klimovich)
    ? c.membersPreview.length
    : c.membersPreview.length + 1,
  systemKey: c.id === cid(1) ? ('company_news' as const) : (c.systemKey ?? null),
  // Watermark текущего пользователя (раунд 3, якорь «первое непрочитанное»):
  // считается ПОСЛЕ сборки сообщений (цикл под demoMessages).
  myLastReadSeq: 0,
  // Активность сортировки (#215): null → фолбэк на lastMessage.createdAt;
  // звёзды мока поднимают «Избранное» явной правкой поля (favorite-handlers).
  lastActivityAt: null,
}));

// Демо-состояния контекстного меню: канал закреплён, группа без звука.
const pinnedDemo = demoConversations.find((c) => c.id === cid(1));
if (pinnedDemo) pinnedDemo.pinned = true;
const mutedDemo = demoConversations.find((c) => c.id === cid(3));
if (mutedDemo) mutedDemo.muted = true;

/** Единый стор ленты: сообщения каналов/личных/задач + чаты писем
 *  (chat-letters.ts) —ConversationPane и мессенджер читают один массив. */
export const demoMessages: ChatMessage[] = [
  ...channelMessages,
  ...voiceDemoMessages,
  ...letterMessages,
  ...projectSpaceMessages,
  // Обсуждение задачи 102 — сообщения её беседы (чат задачи = беседа, #252).
  ...demoTaskMessages.map((m) => ({ ...m, conversationId: cid(10) })),
];

for (const conversation of demoConversations) {
  const last = [...demoMessages]
    .reverse()
    .find((m) => m.conversationId === conversation.id && m.threadRootId === null);
  conversation.lastMessage = last ?? null;
}

// Watermark демо-пользователя: ровно unreadCount чужих корневых сообщений
// остаются выше watermark (первое непрочитанное = якорь открытия беседы).
for (const conversation of demoConversations) {
  const rootsByOthers = demoMessages
    .filter(
      (m) =>
        m.conversationId === conversation.id &&
        m.threadRootId === null &&
        !m.deletedAt &&
        m.author.id !== userIds.klimovich,
    )
    .sort((a, b) => a.seq - b.seq);
  const unread = rootsByOthers.slice(Math.max(0, rootsByOthers.length - conversation.unreadCount));
  const watermark = unread.length > 0 ? unread[0]!.seq - 1 : Number.MAX_SAFE_INTEGER;
  conversation.myLastReadSeq = Math.max(0, watermark);
}

/** Закрепы сообщений (демо A3). Снапшот — ССЫЛКА на объект сообщения в
 *  demoMessages: правка/удаление закреплённого реактивно видны в пин-баре
 *  (канон Telegram: бар строится от айтема). Порядок: свежий закреп первым. */
function pinOf(messageId: string, pinnedBy: string, pinnedAt: string): MessagePin | null {
  const message = demoMessages.find((m) => m.id === messageId);
  return message ? { message, pinnedBy: userRef(pinnedBy), pinnedAt } : null;
}

export const demoPins: MessagePin[] = (
  [
    pinOf(mid(1), userIds.klimovich, isoAgo(0, 9, 50)),
    pinOf(mid(2), userIds.shaiderova, isoAgo(1, 14, 0)),
    pinOf(mid(5), userIds.vinnichek, isoAgo(0, 12, 0)),
  ] as (MessagePin | null)[]
).filter((p): p is MessagePin => p !== null);
