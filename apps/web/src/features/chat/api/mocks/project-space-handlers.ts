import {
  EMPTY_UNREAD_BUCKETS,
  ErrorCode,
  NO_PROJECT_SPACE_ID,
  addUnreadBuckets,
  hasActionableUnread,
  patchProjectMessengerBodySchema,
  totalUnreadBuckets,
  type ConversationListItem,
} from '@nodus/contracts';
import { http, HttpResponse } from 'msw';

import { demoConversations } from '../../../../shared/mocks/data/chat.js';
import {
  canSeeProject,
  demoProjectRoster,
  isDemoProjectParticipant,
  projectRefOf,
} from '../../../../shared/mocks/data/project-views.js';
import { demoProjectRows, findDemoProjectRow } from '../../../../shared/mocks/data/projects.js';
import { userRef } from '../../../../shared/mocks/data/users.js';
import { getMockActor } from '../../../../shared/mocks/mock-actor.js';
import { projectNodeMockHandlers } from './project-node-mock-handlers.js';
import {
  buildMockProjectFeed,
  buildMockProjectMessengerItem,
  buildMockProjectNodesSummary,
  hasProjectUnread,
} from './project-space-mock-feed.js';

const PROJECT_CHAT_PERMISSIONS = {
  changeInfo: 'admin' as const,
  addMembers: 'member' as const,
  removeMembers: 'admin' as const,
  post: 'member' as const,
  manageSettings: 'owner' as const,
};

/** Проверяет доступ актора к пространству проекта (не-участнику — 404 без оракула). */
function checkProjectAccess(projectId: string) {
  const row = findDemoProjectRow(projectId);
  const actor = getMockActor();
  if (!row || !canSeeProject(row, actor) || !isDemoProjectParticipant(projectId, actor)) {
    return null;
  }
  return { row, actor };
}

/** Find-or-create беседы `project_chat` в мок-мире (Срез 1 и вкладка «Общий чат»). */
function ensureProjectChat(projectId: string, actorId: string): ConversationListItem | null {
  const row = findDemoProjectRow(projectId);
  const roster = demoProjectRoster(projectId);
  if (!row || !roster) return null;
  const memberIds = [...new Set([roster.managerId, ...roster.memberIds])];
  const members = memberIds.map(userRef);
  const existing = demoConversations.find(
    (c) => c.type === 'project_chat' && c.project?.id === projectId,
  );
  if (existing) {
    existing.title = `Чат: ${row.name}`;
    existing.project = projectRefOf(row);
    existing.membersPreview = members;
    existing.membersCount = members.length;
    existing.myRole = actorId === roster.managerId ? 'owner' : 'member';
    return existing;
  }
  const created: ConversationListItem = {
    id: crypto.randomUUID(),
    type: 'project_chat',
    title: `Чат: ${row.name}`,
    avatarUrl: null,
    myRole: actorId === roster.managerId ? 'owner' : 'member',
    permissions: PROJECT_CHAT_PERMISSIONS,
    draft: null,
    visibility: 'closed',
    description: null,
    project: projectRefOf(row),
    task: null,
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
    entityClosed: row.status !== 'active' || row.archivedAt !== null,
  };
  demoConversations.push(created);
  return created;
}

/**
 * MSW-хендлеры пространства проекта в мессенджере (#456):
 * «Общий чат», список проектов, общая «Лента», сводка папок и одиночное чтение беседы.
 */
export const projectSpaceHandlers = [
  ...projectNodeMockHandlers,

  /** Find-or-create общего чата проекта (`project_chat`). */
  http.get('/api/v1/chat/conversations/by-project/:projectId/chat', ({ params }) => {
    const access = checkProjectAccess(String(params.projectId));
    if (!access) {
      return HttpResponse.json(
        { code: ErrorCode.NOT_FOUND, message: 'Conversation not found' },
        { status: 404 },
      );
    }
    const conversation = ensureProjectChat(access.row.id, access.actor.id);
    if (!conversation) {
      return HttpResponse.json(
        { code: ErrorCode.NOT_FOUND, message: 'Conversation not found' },
        { status: 404 },
      );
    }
    return HttpResponse.json(conversation);
  }),

  /** Список проектов-участий для вкладки «Проекты». */
  http.get('/api/v1/chat/projects', ({ request }) => {
    const url = new URL(request.url);
    const search = (url.searchParams.get('search') ?? '').trim().toLowerCase();
    const includeClosed = url.searchParams.get('includeClosed') === 'true';
    const actor = getMockActor();

    const items = demoProjectRows
      .filter((row) => canSeeProject(row, actor) && isDemoProjectParticipant(row.id, actor))
      .map((row) => buildMockProjectMessengerItem(row.id, actor.id))
      .filter((item): item is NonNullable<typeof item> => item !== null)
      .filter((item) => {
        if (search) return `${item.name} ${item.code ?? ''}`.toLowerCase().includes(search);
        return includeClosed || !item.closed || hasProjectUnread(item);
      })
      .sort((a, b) => {
        if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
        const ta = a.lastActivityAt ?? '';
        const tb = b.lastActivityAt ?? '';
        return ta !== tb ? tb.localeCompare(ta) : a.id.localeCompare(b.id);
      });

    return HttpResponse.json({ items, nextCursor: null });
  }),

  /** Закрепить / заглушить проект целиком (синхронизирует `project_chat` и `project_channel`). */
  http.patch('/api/v1/chat/projects/:projectId', async ({ params, request }) => {
    const access = checkProjectAccess(String(params.projectId));
    if (!access) {
      return HttpResponse.json(
        { code: ErrorCode.NOT_FOUND, message: 'Project not found' },
        { status: 404 },
      );
    }
    const parsed = patchProjectMessengerBodySchema.safeParse(
      await request.json().catch(() => null),
    );
    if (!parsed.success) {
      return HttpResponse.json(
        { code: ErrorCode.VALIDATION_FAILED, message: 'Invalid body' },
        { status: 422 },
      );
    }
    const chat = ensureProjectChat(access.row.id, access.actor.id);
    const channel = demoConversations.find(
      (c) => c.type === 'project_channel' && c.project?.id === access.row.id,
    );
    for (const target of [chat, channel]) {
      if (!target) continue;
      if (parsed.data.pinned !== undefined) target.pinned = parsed.data.pinned;
      if (parsed.data.muted !== undefined) target.muted = parsed.data.muted;
    }
    return HttpResponse.json({
      pinned: chat?.pinned ?? channel?.pinned ?? false,
      muted: chat?.muted ?? channel?.muted ?? false,
    });
  }),

  /** Общая «Лента» проекта (`ASC`, свежее внизу). */
  http.get('/api/v1/chat/projects/:projectId/feed', ({ params }) => {
    const access = checkProjectAccess(String(params.projectId));
    if (!access) {
      return HttpResponse.json(
        { code: ErrorCode.NOT_FOUND, message: 'Project not found' },
        { status: 404 },
      );
    }
    return HttpResponse.json({
      items: buildMockProjectFeed(access.row.id, access.actor.id),
      nextCursor: null,
    });
  }),

  /** Карта живых папок проекта (для дерева на вкладке «Папки»). */
  http.get('/api/v1/chat/projects/:projectId/nodes-summary', ({ params }) => {
    const access = checkProjectAccess(String(params.projectId));
    if (!access) {
      return HttpResponse.json(
        { code: ErrorCode.NOT_FOUND, message: 'Project not found' },
        { status: 404 },
      );
    }
    return HttpResponse.json({ items: buildMockProjectNodesSummary(access.row.id) });
  }),

  /** Сводка непрочитанных вкладок «Задачи»/«Письма» и участников для `ProjectSpace` (#1510). */
  http.get('/api/v1/chat/projects/:projectId/space-summary', ({ params }) => {
    const projectId = String(params.projectId);
    const isVirtual = projectId === NO_PROJECT_SPACE_ID;
    if (!isVirtual && !checkProjectAccess(projectId)) {
      return HttpResponse.json(
        { code: ErrorCode.NOT_FOUND, message: 'Project not found' },
        { status: 404 },
      );
    }
    const matching = demoConversations.filter((c) => {
      if (c.readOnly || c.snoozed) return false;
      if (c.type !== 'task' && c.type !== 'letter') return false;
      return isVirtual ? c.project === null : c.project?.id === projectId;
    });
    const tasksUnread = matching
      .filter((c) => c.type === 'task')
      .reduce((acc, c) => addUnreadBuckets(acc, c.unread), { ...EMPTY_UNREAD_BUCKETS });
    const lettersUnread = matching
      .filter((c) => c.type === 'letter')
      .reduce((acc, c) => addUnreadBuckets(acc, c.unread), { ...EMPTY_UNREAD_BUCKETS });
    const roster = isVirtual ? null : demoProjectRoster(projectId);
    const membersCount = roster ? new Set([roster.managerId, ...roster.memberIds]).size : 0;
    return HttpResponse.json({
      tasksUnread,
      lettersUnread,
      hasLetters: matching.some((c) => c.type === 'letter'),
      membersCount,
      pinned: false,
      muted: false,
    });
  }),

  /** Список задач/писем внутри проекта либо «Без проекта» (#1510). */
  http.get('/api/v1/chat/projects/:projectId/conversations', ({ params, request }) => {
    const projectId = String(params.projectId);
    const isVirtual = projectId === NO_PROJECT_SPACE_ID;
    if (!isVirtual && !checkProjectAccess(projectId)) {
      return HttpResponse.json(
        { code: ErrorCode.NOT_FOUND, message: 'Project not found' },
        { status: 404 },
      );
    }
    const url = new URL(request.url);
    const kind = url.searchParams.get('kind') === 'letter' ? 'letter' : 'task';
    const includeClosed = url.searchParams.get('includeClosed') === 'true';
    const unreadOnly = url.searchParams.get('unreadOnly') === 'true';
    const items = demoConversations.filter((c) => {
      if (c.readOnly || c.type !== kind) return false;
      if (isVirtual ? c.project !== null : c.project?.id !== projectId) return false;
      if (!includeClosed && c.entityClosed && !hasActionableUnread(c.unread)) return false;
      if (unreadOnly && (c.snoozed || totalUnreadBuckets(c.unread) === 0)) return false;
      return true;
    });
    return HttpResponse.json({ items, nextCursor: null });
  }),

  /** Счётчики агрегированной витрины проекта (#1510). */
  http.get('/api/v1/chat/projects/:projectId/attachments/counts', ({ params }) => {
    if (!checkProjectAccess(String(params.projectId))) {
      return HttpResponse.json(
        { code: ErrorCode.NOT_FOUND, message: 'Project not found' },
        { status: 404 },
      );
    }
    return HttpResponse.json({ image: 0, video: 0, audio: 0, document: 0, link: 0 });
  }),

  /** Агрегированная витрина вложений проекта (#1510). */
  http.get('/api/v1/chat/projects/:projectId/attachments', ({ params }) => {
    if (!checkProjectAccess(String(params.projectId))) {
      return HttpResponse.json(
        { code: ErrorCode.NOT_FOUND, message: 'Project not found' },
        { status: 404 },
      );
    }
    return HttpResponse.json({ items: [], nextCursor: null });
  }),

  /** Одиночная беседа по id (панель `ОБСУЖДЕНИЕ`, вкл. `readOnly`; после буквальных маршрутов). */
  http.get('/api/v1/chat/conversations/:id', ({ params }) => {
    const conv = demoConversations.find((c) => c.id === String(params.id));
    if (!conv) {
      return HttpResponse.json(
        { code: ErrorCode.NOT_FOUND, message: 'Conversation not found' },
        { status: 404 },
      );
    }
    return HttpResponse.json(conv);
  }),
];
