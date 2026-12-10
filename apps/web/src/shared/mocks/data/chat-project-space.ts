import type { ChatMessage, ConversationListItem, UnreadBuckets } from '@nodus/contracts';

import { cid, mid } from './chat-ids.js';
import { isoAgo } from './dates.js';
import { nodeIds } from './project-node-ids.js';
import { projectRefs, tid } from './task-item-factory.js';
import { userIds, userRef } from './users.js';

/**
 * Демо-данные пространства проекта в мессенджере (#456):
 * - `project_chat` для проектов p1, p2 (тема без папок), p3 (завершён), p4 (главный договор);
 * - живые папки `project_node` в p4 (`b1kr` — с `@упоминанием` и `following=true`;
 *   `b1ar` — живая переписка с `following=false` без счётчика; остальные папки пустые);
 * - чужая неконфиденциальная задача проекта p4 (`readOnly=true, canJoin=true`);
 * - завершённая задача (скрыта по умолчанию, доступна поиском и кнопкой «Завершённые»).
 */

export type RawDemoConversation = Omit<
  ConversationListItem,
  | 'pinned'
  | 'muted'
  | 'snoozed'
  | 'draft'
  | 'visibility'
  | 'description'
  | 'myRole'
  | 'permissions'
  | 'myLastReadSeq'
  | 'membersCount'
  | 'lastActivityAt'
  | 'unread'
> & {
  unread?: UnreadBuckets;
};

/** Вспомогательный конструктор демо-сообщения пространства проекта. */
function makeMessage(
  n: number,
  conversationNumber: number,
  author: string,
  text: string,
  createdAt: string,
  extra?: Partial<ChatMessage>,
): ChatMessage {
  return {
    id: mid(n),
    conversationId: cid(conversationNumber),
    seq: n,
    clientMessageId: `demo-project-space-${n}`,
    author: userRef(author),
    text,
    replyToId: null,
    reply: null,
    deletedAt: null,
    pinned: false,
    forwardedFrom: null,
    threadRootId: null,
    threadRepliesCount: 0,
    reactions: [],
    attachments: [],
    editedAt: null,
    readAt: author === userIds.klimovich ? createdAt : null,
    readBy: [],
    urgent: false,
    mentionedUserIds: [],
    linkPreview: null,
    createdAt,
    ...extra,
  };
}

/** Демо-беседы `project_chat`, `project_node`, чужой `readOnly` задачи и завершённой задачи. */
export const rawProjectSpaceConversations: RawDemoConversation[] = [
  {
    id: cid(201),
    type: 'project_chat',
    title: `Чат: ${projectRefs.p4.name}`,
    avatarUrl: null,
    project: projectRefs.p4,
    task: null,
    letter: null,
    membersPreview: [
      userRef(userIds.vinnichek),
      userRef(userIds.klevantovich),
      userRef(userIds.matorin),
      userRef(userIds.klimovich),
    ],
    lastMessage: null,
    unreadCount: 2,
    unread: { important: 0, normal: 2, quiet: 0 },
  },
  {
    id: cid(202),
    type: 'project_chat',
    title: `Чат: ${projectRefs.p1.name}`,
    avatarUrl: null,
    project: projectRefs.p1,
    task: null,
    letter: null,
    membersPreview: [userRef(userIds.klimovich), userRef(userIds.shaiderova)],
    lastMessage: null,
    unreadCount: 1,
    unread: { important: 0, normal: 1, quiet: 0 },
  },
  {
    id: cid(203),
    type: 'project_chat',
    title: `Чат: ${projectRefs.p2.name}`,
    avatarUrl: null,
    project: projectRefs.p2,
    task: null,
    letter: null,
    membersPreview: [userRef(userIds.akulich), userRef(userIds.klimovich)],
    lastMessage: null,
    unreadCount: 0,
    unread: { important: 0, normal: 0, quiet: 0 },
  },
  {
    id: cid(204),
    type: 'project_chat',
    title: `Чат: ${projectRefs.p3.name}`,
    avatarUrl: null,
    project: projectRefs.p3,
    task: null,
    letter: null,
    membersPreview: [userRef(userIds.klevantovich), userRef(userIds.klimovich)],
    lastMessage: null,
    unreadCount: 0,
    unread: { important: 0, normal: 0, quiet: 0 },
    entityClosed: true,
  },
  {
    // Папка КР Здания 1 в p4: активное отслеживание (`following=true`) + 1 важное @упоминание.
    id: cid(210),
    type: 'project_node',
    title: 'Конструктивные решения',
    avatarUrl: null,
    project: projectRefs.p4,
    node: {
      id: nodeIds.b1kr,
      projectId: projectRefs.p4.id,
      name: 'Конструктивные решения',
      code: 'КР',
      kindIcon: 'listTree',
      kindColor: 'pink',
      kindName: 'Раздел',
    },
    task: null,
    letter: null,
    membersPreview: [
      userRef(userIds.vinnichek),
      userRef(userIds.matorin),
      userRef(userIds.klimovich),
    ],
    lastMessage: null,
    unreadCount: 2,
    unread: { important: 1, normal: 1, quiet: 0 },
    following: true,
  },
  {
    // Папка АР Здания 1 в p4: живая переписка, пользователь не следит (`following=false`, счётчик 0).
    id: cid(211),
    type: 'project_node',
    title: 'Архитектурные решения',
    avatarUrl: null,
    project: projectRefs.p4,
    node: {
      id: nodeIds.b1ar,
      projectId: projectRefs.p4.id,
      name: 'Архитектурные решения',
      code: 'АР',
      kindIcon: 'listTree',
      kindColor: 'pink',
      kindName: 'Раздел',
    },
    task: null,
    letter: null,
    membersPreview: [userRef(userIds.shaiderova), userRef(userIds.klevantovich)],
    lastMessage: null,
    unreadCount: 0,
    unread: { important: 0, normal: 0, quiet: 0 },
    following: false,
  },
  {
    // Чужая неконфиденциальная задача проекта p4 (`readOnly=true, canJoin=true`):
    // видна в «Ленте» тихо без счётчика, в панели «Обсуждение» кнопка «Присоединиться».
    id: cid(220),
    type: 'task',
    title: null,
    avatarUrl: null,
    readOnly: true,
    canJoin: true,
    project: projectRefs.p4,
    task: {
      id: tid(12),
      number: 112,
      title: 'Проверить узлы примыкания витражей к перекрытию',
    },
    letter: null,
    membersPreview: [userRef(userIds.vinnichek), userRef(userIds.shaiderova)],
    lastMessage: null,
    unreadCount: 0,
    unread: { important: 0, normal: 0, quiet: 0 },
  },
  {
    // Завершённая задача с 0 непрочитанных: скрыта в «Задачах» по умолчанию, видна в «Завершённые».
    id: cid(221),
    type: 'task',
    title: null,
    avatarUrl: null,
    project: projectRefs.p1,
    task: {
      id: tid(4),
      number: 104,
      title: 'Выгрузить сводный реестр замечаний экспертизы',
    },
    letter: null,
    membersPreview: [userRef(userIds.klimovich), userRef(userIds.akulich)],
    lastMessage: null,
    unreadCount: 0,
    unread: { important: 0, normal: 0, quiet: 0 },
    entityClosed: true,
  },
];

/** Демо-сообщения для `project_chat`, `project_node`, чужой `readOnly` задачи и завершённой задачи. */
export const projectSpaceMessages: ChatMessage[] = [
  // Общий чат проекта p4 (cid 201)
  makeMessage(
    501,
    201,
    userIds.klevantovich,
    'Коллеги, заказчик подтвердил график выдачи комплектов КЖ-01 и КЖ-02 на пятницу.',
    isoAgo(0, 9, 45),
  ),
  makeMessage(
    502,
    201,
    userIds.vinnichek,
    'Принял. Давайте до 16:00 сверим пересечения по осям 4–8 с ИОС.',
    isoAgo(0, 11, 20),
  ),
  makeMessage(
    503,
    201,
    userIds.matorin,
    'Модель КР обновлена в общей папке, замечания по анкеровке сняты.',
    isoAgo(0, 14, 10),
  ),

  // Общий чат проекта p1 (cid 202)
  makeMessage(
    510,
    202,
    userIds.shaiderova,
    'Выложила обновлённую матрицу доступа для CDE — посмотрите перед планёркой.',
    isoAgo(1, 15, 20),
  ),

  // Общий чат темы p2 (cid 203 — без папок)
  makeMessage(
    515,
    203,
    userIds.akulich,
    'Собрал тестовый билд плагина SmartCon 0.8, экспорт геометрии ускорился вдвое.',
    isoAgo(2, 16, 0),
  ),

  // Общий чат завершённого проекта p3 (cid 204)
  makeMessage(
    518,
    204,
    userIds.klevantovich,
    'Обучение всех групп по Revit завершено, шаблоны переданы в базу знаний.',
    isoAgo(12, 17, 30),
  ),

  // Папка КР (cid 210 — 3 сообщения: 1 скрыто + 2 в превью, 1 с @упоминанием Климовича)
  makeMessage(
    520,
    210,
    userIds.matorin,
    'Загрузил расчётную схему плит перекрытия отм. +6.400.',
    isoAgo(1, 13, 0),
  ),
  makeMessage(
    521,
    210,
    userIds.vinnichek,
    'По узлу КЖ-14 есть перерасход арматуры на 6 %, стоит пересмотреть шаг хомутов.',
    isoAgo(0, 10, 15),
  ),
  makeMessage(
    522,
    210,
    userIds.matorin,
    '@[Климович](user:' +
      userIds.klimovich +
      ') посмотрите, пожалуйста, обновлённый узел КЖ-14 перед выдачей.',
    isoAgo(0, 12, 50),
    { mentionedUserIds: [userIds.klimovich] },
  ),

  // Папка АР (cid 211 — following=false)
  makeMessage(
    530,
    211,
    userIds.shaiderova,
    'По фасадам корпуса согласовали цвет сэндвич-панелей RAL 7035.',
    isoAgo(1, 11, 10),
  ),
  makeMessage(
    531,
    211,
    userIds.klevantovich,
    'Отлично, передаю спецификацию в сметный отдел.',
    isoAgo(0, 16, 40),
  ),

  // Чужая readOnly задача проекта p4 (cid 220)
  makeMessage(
    540,
    220,
    userIds.vinnichek,
    'Нужно проверить теплотехнический расчёт узла примыкания витражей на отм. +3.200.',
    isoAgo(0, 10, 30),
  ),
  makeMessage(
    541,
    220,
    userIds.shaiderova,
    'Поставила расчёт в работу, завтра к обеду прикреплю разрез с узлом.',
    isoAgo(0, 13, 15),
  ),

  // Завершённая задача (cid 221)
  makeMessage(
    550,
    221,
    userIds.akulich,
    'Реестр выгружен и подписан, задачу можно закрывать.',
    isoAgo(5, 16, 15),
  ),
];
