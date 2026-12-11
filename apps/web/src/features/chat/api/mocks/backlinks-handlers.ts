import { http, HttpResponse } from 'msw';
import {
  ENTITY_MENTION_LIMITS,
  ErrorCode,
  backlinksCountQuerySchema,
  extractEntityMentions,
  listBacklinksQuerySchema,
  stripRichTextToPlain,
  type ConversationListItem,
  type EntityBacklinkItem,
  type EntityMentionKind,
} from '@nodus/contracts';

import { demoConversations, demoMessages } from '../../../../shared/mocks/data/chat.js';
import { demoLetters } from '../../../../shared/mocks/data/letters.js';
import { canSeeLetter } from '../../../../shared/mocks/data/letters-model.js';
import { findDemoNodeRow } from '../../../../shared/mocks/data/project-nodes.js';
import { canSeeProject } from '../../../../shared/mocks/data/project-views.js';
import { findDemoProjectRow } from '../../../../shared/mocks/data/projects.js';
import { demoTasks } from '../../../../shared/mocks/data/tasks.js';
import { getMockActor, type MockActor } from '../../../../shared/mocks/mock-actor.js';

/** Замок 1 в моках: проверяет, что целевая сущность существует и видна текущему актёру. */
function isTargetVisible(kind: EntityMentionKind, id: string, actor: MockActor): boolean {
  switch (kind) {
    case 'task':
      return demoTasks.some((t) => t.id === id);
    case 'letter': {
      const letter = demoLetters.find((l) => l.id === id);
      return Boolean(letter && canSeeLetter(letter, actor));
    }
    case 'project': {
      const project = findDemoProjectRow(id);
      return Boolean(project && canSeeProject(project, actor));
    }
    case 'project_node': {
      const node = findDemoNodeRow(id);
      if (!node) return false;
      const project = findDemoProjectRow(node.projectId);
      return Boolean(project && canSeeProject(project, actor));
    }
  }
}

/** Замок 2 в моках: исходная беседа доступна текущему актёру (личные/закрытые — только участнику). */
function isConversationVisible(conversation: ConversationListItem, actor: MockActor): boolean {
  if (conversation.readOnly) return false;
  if (conversation.type === 'direct') {
    return conversation.membersPreview.some((m) => m.id === actor.id);
  }
  if (conversation.project) {
    const project = findDemoProjectRow(conversation.project.id);
    if (project && !canSeeProject(project, actor)) return false;
  }
  return true;
}

/** Подпись исходной беседы для карточки обратной ссылки. */
function mockConversationTitle(conversation: ConversationListItem, actorId: string): string {
  if (conversation.type === 'direct') {
    const peer = conversation.membersPreview.find((m) => m.id !== actorId);
    return peer?.displayName ?? 'Заметки';
  }
  if (conversation.type === 'project_channel') return 'Канал';
  if (conversation.type === 'project_chat') return 'Общий чат';
  if (conversation.type === 'project_node') return conversation.node?.name ?? 'Папка';
  if (conversation.type === 'task')
    return conversation.task?.title ?? conversation.title ?? 'Задача';
  if (conversation.type === 'letter') {
    return conversation.letter?.subject ?? conversation.title ?? 'Письмо';
  }
  return conversation.title ?? 'Чат';
}

/** Собирает видимые обратные ссылки цели из живого `demoMessages` (автоматический паритет с send/edit/delete). */
export function collectMockBacklinks(
  entityKind: EntityMentionKind,
  entityId: string,
  actor: MockActor,
): EntityBacklinkItem[] {
  const convById = new Map(demoConversations.map((c) => [c.id, c]));
  const items: EntityBacklinkItem[] = [];

  for (const message of demoMessages) {
    if (message.deletedAt !== null) continue;
    const conv = convById.get(message.conversationId);
    if (!conv || !isConversationVisible(conv, actor)) continue;
    const mentions = extractEntityMentions(message.text);
    const matched = mentions.some(
      (m) => m.entityKind === entityKind && m.entityId === entityId.toLowerCase(),
    );
    if (!matched) continue;
    const plain = stripRichTextToPlain(message.text);
    const snippet =
      plain.length > ENTITY_MENTION_LIMITS.snippetLength
        ? `${plain.slice(0, ENTITY_MENTION_LIMITS.snippetLength - 1)}…`
        : plain;
    items.push({
      id: message.id,
      messageId: message.id,
      conversationId: conv.id,
      conversationType: conv.type,
      conversationTitle: mockConversationTitle(conv, actor.id),
      projectName: conv.project?.name ?? null,
      threadRootId: message.threadRootId,
      author: message.author,
      snippet,
      source: 'manual',
      createdAt: message.createdAt,
    });
  }

  items.sort(
    (a, b) => b.createdAt.localeCompare(a.createdAt) || b.messageId.localeCompare(a.messageId),
  );
  return items;
}

/** MSW-хендлеры обратных ссылок (`GET /api/v1/chat/backlinks/count` и `/backlinks`, #1395). */
export const backlinksHandlers = [
  http.get('/api/v1/chat/backlinks/count', ({ request }) => {
    const url = new URL(request.url);
    const parsed = backlinksCountQuerySchema.safeParse({
      entityKind: url.searchParams.get('entityKind') ?? '',
      entityId: url.searchParams.get('entityId') ?? '',
    });
    if (!parsed.success) {
      return HttpResponse.json(
        { code: ErrorCode.VALIDATION_FAILED, message: 'Validation failed' },
        { status: 400 },
      );
    }
    const actor = getMockActor();
    if (!isTargetVisible(parsed.data.entityKind, parsed.data.entityId, actor)) {
      return HttpResponse.json(
        { code: ErrorCode.NOT_FOUND, message: 'Not found' },
        { status: 404 },
      );
    }
    const items = collectMockBacklinks(parsed.data.entityKind, parsed.data.entityId, actor);
    return HttpResponse.json({ count: items.length });
  }),

  http.get('/api/v1/chat/backlinks', ({ request }) => {
    const url = new URL(request.url);
    const parsed = listBacklinksQuerySchema.safeParse({
      entityKind: url.searchParams.get('entityKind') ?? '',
      entityId: url.searchParams.get('entityId') ?? '',
      cursor: url.searchParams.get('cursor') ?? undefined,
      limit: url.searchParams.get('limit') ?? undefined,
    });
    if (!parsed.success) {
      return HttpResponse.json(
        { code: ErrorCode.VALIDATION_FAILED, message: 'Validation failed' },
        { status: 400 },
      );
    }
    const actor = getMockActor();
    if (!isTargetVisible(parsed.data.entityKind, parsed.data.entityId, actor)) {
      return HttpResponse.json(
        { code: ErrorCode.NOT_FOUND, message: 'Not found' },
        { status: 404 },
      );
    }
    const all = collectMockBacklinks(parsed.data.entityKind, parsed.data.entityId, actor);
    const offset = parsed.data.cursor ? Number(parsed.data.cursor) || 0 : 0;
    const page = all.slice(offset, offset + parsed.data.limit);
    const nextOffset = offset + parsed.data.limit;
    return HttpResponse.json({
      items: page,
      nextCursor: nextOffset < all.length ? String(nextOffset) : null,
    });
  }),
];
