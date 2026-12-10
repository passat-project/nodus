import {
  EMPTY_UNREAD_BUCKETS,
  addUnreadBuckets,
  totalUnreadBuckets,
  type ChatMessage,
  type ConversationListItem,
  type FeedPreviewMessage,
  type ProjectFeedCard,
  type ProjectMessengerItem,
  type ProjectNodeChatRef,
  type ProjectNodeSummaryItem,
  type UnreadBuckets,
  type UserRef,
} from '@nodus/contracts';

import { demoConversations, demoMessages } from '../../../../shared/mocks/data/chat.js';
import {
  demoNodeKinds,
  findDemoNodeRow,
  nodesOfProject,
} from '../../../../shared/mocks/data/project-nodes.js';
import { findDemoProjectRow } from '../../../../shared/mocks/data/projects.js';
import { demoTasks } from '../../../../shared/mocks/data/tasks.js';
import { hiddenConversations, threadWatchers } from './chat-mock-state.js';

/** Системные виды сообщений, которые не образуют карточку в «Ленте» и идут в `quiet`. */
const SYSTEM_MESSAGE_KINDS = new Set([
  'task_transition',
  'task_action',
  'task_press',
  'letter_transition',
  'step_message',
]);

/** Проверяет, является ли сообщение живым пользовательским (`text`/`poll`, не удалено). */
export function isLiveUserMessage(message: ChatMessage): boolean {
  if (message.deletedAt) return false;
  return !message.kind || !SYSTEM_MESSAGE_KINDS.has(message.kind);
}

/**
 * Расчёт `UnreadBuckets` беседы в мок-мире (паритет `UNREAD_BUCKETS_LATERAL`, Р4):
 * считает только живые чужие сообщения выше `readSeq` с учётом `muted`, `following`,
 * `snoozed`, `urgent`, `@упоминаний`, ответов и наблюдаемых тредов Канала.
 */
export function computeMockConversationUnread(
  conversation: ConversationListItem,
  meId: string,
  readSeq: number,
): UnreadBuckets {
  if (conversation.readOnly || conversation.snoozed) return { ...EMPTY_UNREAD_BUCKETS };
  const following = conversation.following ?? true;
  const isChannel = conversation.type === 'project_channel';
  let urgent = 0;
  let important = 0;
  let normal = 0;
  let quiet = 0;

  for (const m of demoMessages) {
    if (m.conversationId !== conversation.id || m.deletedAt || m.author.id === meId) continue;
    if (m.seq <= readSeq) continue;
    const isThreadReply = m.threadRootId !== null;
    if (isChannel && isThreadReply) {
      const watchedUpTo = threadWatchers.get(m.threadRootId!)?.get(meId);
      if (watchedUpTo === undefined || m.seq <= watchedUpTo) continue;
    }

    if (m.urgent) {
      urgent += 1;
      continue;
    }
    const isMentioned = m.mentionedUserIds.includes(meId);
    const isDirect = conversation.type === 'direct';
    const isReplyToMe = m.reply?.author?.id === meId;
    const isImportant =
      !conversation.muted &&
      (isDirect || isMentioned || isReplyToMe || (isChannel && isThreadReply));

    if (isImportant) {
      important += 1;
      continue;
    }
    if (!following) continue;
    const isSystem = m.kind !== undefined && SYSTEM_MESSAGE_KINDS.has(m.kind);
    if (!conversation.muted && !isSystem) {
      normal += 1;
    } else {
      quiet += 1;
    }
  }
  return { urgent, important, normal, quiet };
}

/** Собирает `ProjectNodeChatRef` из строки демо-дерева структуры. */
export function buildNodeChatRef(projectId: string, nodeId: string): ProjectNodeChatRef | null {
  const row = findDemoNodeRow(nodeId);
  if (!row || row.projectId !== projectId) return null;
  const kind = demoNodeKinds.find((k) => k.id === row.kindId);
  return {
    id: row.id,
    projectId: row.projectId,
    name: row.name,
    code: row.code,
    kindIcon: kind?.icon ?? null,
    kindColor: kind?.color ?? null,
    kindName: kind?.name ?? null,
  };
}

/** Проверяет, есть ли живые сообщения в беседе папки `project_node` (для 409 при удалении). */
export function hasLiveNodeChatMessages(nodeId: string): boolean {
  const conv = demoConversations.find((c) => c.type === 'project_node' && c.node?.id === nodeId);
  if (!conv) return false;
  return demoMessages.some((m) => m.conversationId === conv.id && !m.deletedAt);
}

/** Преобразует `ChatMessage` в компактное превью для карточки «Ленты» проекта. */
function toFeedPreview(message: ChatMessage): FeedPreviewMessage {
  return {
    id: message.id,
    seq: message.seq,
    author: message.author,
    text: message.text,
    createdAt: message.createdAt,
    hasAttachments: message.attachments.length > 0,
    attachmentKind: message.attachments[0]?.kind ?? null,
    urgent: message.urgent || undefined,
    isPoll: message.poll ? true : undefined,
  };
}

/** Собирает до 3 уникальных авторов последних живых сообщений (свежие первыми). */
function pickParticipants(messages: ChatMessage[]): UserRef[] {
  const seen = new Set<string>();
  const result: UserRef[] = [];
  for (let i = messages.length - 1; i >= 0 && result.length < 3; i -= 1) {
    const author = messages[i]!.author;
    if (seen.has(author.id)) continue;
    seen.add(author.id);
    result.push(author);
  }
  return result;
}

/** Собирает общую «Ленту» проекта (`ASC`, свежее внизу, 1 ветка = 1 карточка). */
export function buildMockProjectFeed(projectId: string, meId: string): ProjectFeedCard[] {
  const cards: ProjectFeedCard[] = [];
  const projectConvs = demoConversations.filter((c) => c.project?.id === projectId);

  for (const conv of projectConvs) {
    const liveAll = demoMessages
      .filter((m) => m.conversationId === conv.id && isLiveUserMessage(m))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.seq - b.seq);
    if (liveAll.length === 0) continue;

    if (conv.type === 'project_channel') {
      const roots = liveAll.filter((m) => m.threadRootId === null);
      for (const root of roots) {
        const replies = liveAll.filter((m) => m.threadRootId === root.id);
        const lastReply = replies.at(-1);
        const preview = lastReply ? [root, lastReply] : [root];
        const at = lastReply ? lastReply.createdAt : root.createdAt;
        const rootUnread = root.seq > conv.myLastReadSeq && root.author.id !== meId;
        const watchedUpTo = threadWatchers.get(root.id)?.get(meId);
        const unreadReplies =
          watchedUpTo !== undefined
            ? replies.filter((r) => r.seq > watchedUpTo && r.author.id !== meId).length
            : 0;
        const unread: UnreadBuckets = conv.snoozed
          ? { ...EMPTY_UNREAD_BUCKETS }
          : {
              urgent: rootUnread && root.urgent ? 1 : 0,
              important:
                (!conv.muted && rootUnread && !root.urgent && root.mentionedUserIds.includes(meId)
                  ? 1
                  : 0) + (!conv.muted ? unreadReplies : 0),
              normal:
                !conv.muted && rootUnread && !root.urgent && !root.mentionedUserIds.includes(meId)
                  ? 1
                  : 0,
              quiet: conv.muted && ((rootUnread && !root.urgent) || unreadReplies > 0) ? 1 : 0,
            };
        cards.push({
          id: root.id,
          kind: 'channel_post',
          conversationId: conv.id,
          rootMessageId: root.id,
          rootSeq: root.seq,
          title: conv.title ?? 'Канал проекта',
          at,
          previewMessages: preview.map(toFeedPreview),
          hiddenCount: Math.max(0, 1 + replies.length - preview.length),
          totalRepliesCount: replies.length,
          participants: pickParticipants([root, ...replies]),
          isMember: true,
          following: true,
          canJoin: false,
          unread,
        });
      }
      continue;
    }

    const roots = liveAll.filter((m) => m.threadRootId === null);
    const source = roots.length > 0 ? roots : liveAll;
    const preview = source.slice(-2);
    const last = liveAll.at(-1)!;
    const isMember = !conv.readOnly;
    const following = conv.following ?? true;

    let title = conv.title ?? 'Обсуждение';
    let entityId: string | null = null;
    let entityNumber: string | null = null;
    let entityStatus: string | null = null;
    let nodeKind: ProjectFeedCard['nodeKind'] = null;

    if (conv.type === 'task' && conv.task) {
      title = conv.task.title;
      entityId = conv.task.id;
      entityNumber = `№ ${conv.task.number}`;
      const task = demoTasks.find((t) => t.id === conv.task!.id);
      entityStatus = task?.stage.name ?? null;
    } else if (conv.type === 'letter' && conv.letter) {
      title = conv.letter.subject ?? 'Письмо без темы';
      entityId = conv.letter.id;
      entityNumber = conv.letter.regNumber ?? null;
    } else if (conv.type === 'project_node' && conv.node) {
      title = conv.node.name;
      entityId = conv.node.id;
      entityNumber = conv.node.code ?? null;
      if (conv.node.kindIcon && conv.node.kindColor && conv.node.kindName) {
        nodeKind = {
          icon: conv.node.kindIcon,
          color: conv.node.kindColor,
          name: conv.node.kindName,
        };
      }
    } else if (conv.type === 'project_chat') {
      title = 'Общий чат';
    }

    const kind: ProjectFeedCard['kind'] =
      conv.type === 'project_chat' ||
      conv.type === 'project_node' ||
      conv.type === 'task' ||
      conv.type === 'letter'
        ? conv.type
        : 'project_chat';

    cards.push({
      id: conv.id,
      kind,
      conversationId: conv.id,
      title,
      entityId,
      entityNumber,
      entityStatus,
      entityClosed: conv.entityClosed,
      nodeKind,
      at: last.createdAt,
      previewMessages: preview.map(toFeedPreview),
      hiddenCount: Math.max(0, liveAll.length - preview.length),
      totalRepliesCount: liveAll.length,
      participants: pickParticipants(liveAll),
      isMember,
      following,
      canJoin: Boolean(conv.readOnly && conv.canJoin),
      unread: isMember && following ? conv.unread : { ...EMPTY_UNREAD_BUCKETS },
    });
  }

  return cards.sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
}

/** Собирает строку проекта для вкладки «Проекты» (`GET /chat/projects`). */
export function buildMockProjectMessengerItem(
  projectId: string,
  meId: string,
): ProjectMessengerItem | null {
  const row = findDemoProjectRow(projectId);
  if (!row) return null;
  const projectConvs = demoConversations.filter((c) => c.project?.id === projectId);
  const memberConvs = projectConvs.filter(
    (c) => !c.readOnly && !c.snoozed && !hiddenConversations.has(c.id),
  );
  const unread = memberConvs.reduce((acc, c) => addUnreadBuckets(acc, c.unread), {
    ...EMPTY_UNREAD_BUCKETS,
  });
  const feed = buildMockProjectFeed(projectId, meId);
  const latestCard = feed.at(-1) ?? null;
  const latestMsg = latestCard?.previewMessages.at(-1) ?? null;
  const channelOrChat =
    projectConvs.find((c) => c.type === 'project_chat') ??
    projectConvs.find((c) => c.type === 'project_channel');

  return {
    id: row.id,
    name: row.name,
    code: row.code,
    color: row.color,
    closed: row.status !== 'active' || row.archivedAt !== null,
    hasFolders: nodesOfProject(row.id).length > 0,
    pinned: channelOrChat?.pinned ?? false,
    muted: channelOrChat?.muted ?? false,
    unread,
    lastActivityAt: latestCard?.at ?? null,
    lastPreview:
      latestCard && latestMsg
        ? {
            branchKind: latestCard.kind,
            branchTitle: latestCard.title,
            authorName: latestMsg.author.displayName,
            text: latestMsg.text,
          }
        : null,
  };
}

/** Собирает сводку живых папок проекта (`GET /chat/projects/:projectId/nodes-summary`). */
export function buildMockProjectNodesSummary(projectId: string): ProjectNodeSummaryItem[] {
  const result: ProjectNodeSummaryItem[] = [];
  for (const conv of demoConversations) {
    if (conv.type !== 'project_node' || conv.project?.id !== projectId || !conv.node) continue;
    const live = demoMessages
      .filter((m) => m.conversationId === conv.id && !m.deletedAt)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    if (live.length === 0) continue;
    result.push({
      nodeId: conv.node.id,
      conversationId: conv.id,
      unread: conv.following ? conv.unread : { ...EMPTY_UNREAD_BUCKETS },
      lastActivityAt: live.at(-1)?.createdAt ?? null,
      messageCount: live.length,
      following: conv.following ?? false,
    });
  }
  return result;
}

/** Суммарное количество непрочитанных по проекту для автоскрытия завершённых. */
export function hasProjectUnread(item: ProjectMessengerItem): boolean {
  return totalUnreadBuckets(item.unread) > 0;
}
