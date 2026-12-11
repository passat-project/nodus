import {
  EMPTY_UNREAD_BUCKETS,
  ErrorCode,
  followConversationBodySchema,
  sendMessageBodySchema,
  type ChatMessage,
  type ConversationListItem,
} from '@nodus/contracts';
import { http, HttpResponse } from 'msw';

import { demoConversations, demoMessages } from '../../../../shared/mocks/data/chat.js';
import {
  canSeeProject,
  demoProjectRoster,
  isDemoProjectParticipant,
  projectRefOf,
} from '../../../../shared/mocks/data/project-views.js';
import { findDemoProjectRow } from '../../../../shared/mocks/data/projects.js';
import { userRef } from '../../../../shared/mocks/data/users.js';
import { actorUserRef, getMockActor } from '../../../../shared/mocks/mock-actor.js';
import { mockMentionTargets, nextMessageSeq } from './chat-mock-state.js';
import { buildNodeChatRef } from './project-space-mock-feed.js';

const PROJECT_NODE_PERMISSIONS = {
  changeInfo: 'admin' as const,
  addMembers: 'member' as const,
  removeMembers: 'admin' as const,
  post: 'member' as const,
  manageSettings: 'owner' as const,
};

/** Проверяет доступ актора к проекту (не-участнику — 404 без оракула). */
function checkProjectAccess(projectId: string) {
  const row = findDemoProjectRow(projectId);
  const actor = getMockActor();
  if (!row || !canSeeProject(row, actor) || !isDemoProjectParticipant(projectId, actor)) {
    return null;
  }
  return { row, actor };
}

/**
 * MSW-хендлеры ленивых чатов папок (`project_node`), подписки «Следить» и
 * присоединения к `readOnly` обсуждениям (#456). Вынесены из `project-space-handlers.ts` (I5).
 */
export const projectNodeMockHandlers = [
  /** Ленивое чтение беседы папки: без сообщений возвращает `{ conversation: null, node }`. */
  http.get('/api/v1/chat/conversations/by-project/:projectId/nodes/:nodeId', ({ params }) => {
    const projectId = String(params.projectId);
    const nodeId = String(params.nodeId);
    const access = checkProjectAccess(projectId);
    if (!access) {
      return HttpResponse.json(
        { code: ErrorCode.NOT_FOUND, message: 'Conversation not found' },
        { status: 404 },
      );
    }
    const node = buildNodeChatRef(projectId, nodeId);
    if (!node) {
      return HttpResponse.json(
        { code: ErrorCode.NOT_FOUND, message: 'Node not found' },
        { status: 404 },
      );
    }
    const conversation =
      demoConversations.find(
        (c) => c.type === 'project_node' && c.project?.id === projectId && c.node?.id === nodeId,
      ) ?? null;
    return HttpResponse.json({ conversation, node });
  }),

  /** Ленивое создание `project_node` при отправке первого сообщения в пустую папку. */
  http.post(
    '/api/v1/chat/conversations/by-project/:projectId/nodes/:nodeId/messages',
    async ({ params, request }) => {
      const projectId = String(params.projectId);
      const nodeId = String(params.nodeId);
      const access = checkProjectAccess(projectId);
      if (!access) {
        return HttpResponse.json(
          { code: ErrorCode.NOT_FOUND, message: 'Conversation not found' },
          { status: 404 },
        );
      }
      const node = buildNodeChatRef(projectId, nodeId);
      if (!node) {
        return HttpResponse.json(
          { code: ErrorCode.NOT_FOUND, message: 'Node not found' },
          { status: 404 },
        );
      }
      const parsed = sendMessageBodySchema.safeParse(await request.json().catch(() => null));
      if (!parsed.success) {
        return HttpResponse.json(
          { code: ErrorCode.VALIDATION_FAILED, message: 'Invalid body' },
          { status: 422 },
        );
      }
      const roster = demoProjectRoster(projectId);
      const memberIds = roster
        ? [...new Set([roster.managerId, ...roster.memberIds])]
        : [access.actor.id];
      const members = memberIds.map(userRef);

      let conversation: ConversationListItem | undefined = demoConversations.find(
        (c) => c.type === 'project_node' && c.project?.id === projectId && c.node?.id === nodeId,
      );
      if (!conversation) {
        conversation = {
          id: crypto.randomUUID(),
          type: 'project_node',
          title: node.name,
          avatarUrl: null,
          myRole: access.actor.id === roster?.managerId ? 'owner' : 'member',
          permissions: PROJECT_NODE_PERMISSIONS,
          draft: null,
          visibility: 'closed',
          description: null,
          project: projectRefOf(access.row),
          node,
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
          following: true,
        };
        demoConversations.push(conversation);
      } else {
        conversation.following = true;
      }

      const now = new Date().toISOString();
      const seq = nextMessageSeq(conversation.id);
      const message: ChatMessage = {
        id: crypto.randomUUID(),
        conversationId: conversation.id,
        seq,
        clientMessageId: request.headers.get('Idempotency-Key') ?? crypto.randomUUID(),
        author: actorUserRef(),
        text: parsed.data.text,
        textFormat: parsed.data.textFormat ?? 'markdown',
        replyToId: null,
        reply: null,
        threadRootId: null,
        threadRepliesCount: 0,
        reactions: [],
        attachments: [],
        editedAt: null,
        deletedAt: null,
        pinned: false,
        forwardedFrom: null,
        readAt: null,
        readBy: [],
        urgent: parsed.data.urgent ?? false,
        mentionedUserIds: mockMentionTargets(parsed.data.text, access.actor.id, (id) =>
          memberIds.includes(id),
        ),
        linkPreview: null,
        createdAt: now,
      };
      demoMessages.push(message);
      conversation.lastMessage = message;
      conversation.lastActivityAt = now;
      conversation.myLastReadSeq = seq;
      return HttpResponse.json({ conversation, message, replayed: false }, { status: 201 });
    },
  ),

  /** Подписка «Следить» на папку проекта (`project_node`). */
  http.post('/api/v1/chat/conversations/:id/follow', async ({ params, request }) => {
    const conv = demoConversations.find((c) => c.id === String(params.id));
    if (!conv) {
      return HttpResponse.json(
        { code: ErrorCode.NOT_FOUND, message: 'Conversation not found' },
        { status: 404 },
      );
    }
    if (conv.type !== 'project_node') {
      return HttpResponse.json(
        { code: ErrorCode.VALIDATION_FAILED, message: 'Only folder chats support follow' },
        { status: 400 },
      );
    }
    const parsed = followConversationBodySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return HttpResponse.json(
        { code: ErrorCode.VALIDATION_FAILED, message: 'Invalid body' },
        { status: 422 },
      );
    }
    conv.following = parsed.data.following;
    if (!parsed.data.following) {
      conv.unread = { ...EMPTY_UNREAD_BUCKETS };
      conv.unreadCount = 0;
    }
    return HttpResponse.json({ following: conv.following });
  }),

  /** Присоединение к чужому неконфиденциальному обсуждению задачи/письма из «Ленты». */
  http.post('/api/v1/chat/conversations/:id/join', ({ params }) => {
    const conv = demoConversations.find((c) => c.id === String(params.id));
    if (!conv) {
      return HttpResponse.json(
        { code: ErrorCode.NOT_FOUND, message: 'Conversation not found' },
        { status: 404 },
      );
    }
    if (conv.readOnly && !conv.canJoin) {
      return HttpResponse.json(
        { code: ErrorCode.FORBIDDEN, message: 'Cannot join conversation' },
        { status: 403 },
      );
    }
    const me = actorUserRef();
    conv.readOnly = false;
    conv.canJoin = false;
    conv.muted = false;
    if (!conv.membersPreview.some((u) => u.id === me.id)) {
      conv.membersPreview = [...conv.membersPreview, me];
      conv.membersCount = conv.membersPreview.length;
    }
    return HttpResponse.json(conv);
  }),
];
