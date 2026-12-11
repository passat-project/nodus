import {
  EMPTY_UNREAD_BUCKETS,
  type FeedPreviewMessage,
  type ProjectFeedCard,
  type ProjectFeedCardKind,
  type ProjectMessengerPreview,
  type ProjectNodeChatRef,
  type UserRef,
} from '@nodus/contracts';

import type { LetterFeedMeta } from '../../correspondence/ports/letter-chat-reader.port.js';
import type { TaskFeedMeta } from '../../tasks/ports/task-chat-reader.port.js';
import type { FeedPreviewSqlRow, ProjectFeedCandidateRow } from './project-feed.repository.js';
import type { ProjectLastPreviewRow } from './project-space.repository.js';

/** Справочники для сборки карточек «Ленты» проекта без N+1. */
export interface FeedCardMetadataMaps {
  taskMeta: Map<string, TaskFeedMeta>;
  letterMeta: Map<string, LetterFeedMeta>;
  nodeRefs: Map<string, ProjectNodeChatRef>;
  userRefs: Map<string, UserRef>;
}

/** Собирает одну карточку `ProjectFeedCard` из сырой строки SQL и справочников. */
export function buildProjectFeedCard(
  c: ProjectFeedCandidateRow,
  previews: readonly FeedPreviewSqlRow[],
  authorIds: readonly string[],
  maps: FeedCardMetadataMaps,
): ProjectFeedCard {
  const fallbackUser = (id: string): UserRef =>
    maps.userRefs.get(id) ?? { id, displayName: 'Сотрудник', avatarUrl: null };
  const previewMessages: FeedPreviewMessage[] = previews.map((m) => ({
    id: m.id,
    seq: m.seq,
    author: fallbackUser(m.authorId),
    text: m.text,
    createdAt: m.createdAt.toISOString(),
    hasAttachments: m.hasAttachments,
    attachmentKind: m.attachmentKind,
    urgent: m.urgent || undefined,
    isPoll: m.kind === 'poll' || undefined,
  }));
  const participants = authorIds.slice(0, 3).map(fallbackUser);

  let title = 'Общий чат';
  let entityId: string | null = null;
  let entityNumber: string | null = null;
  let entityStatus: string | null = null;
  let entityClosed = c.entityClosed;
  let nodeKind: ProjectFeedCard['nodeKind'] = null;
  let canJoin = false;

  if (c.kind === 'channel_post') {
    title = 'Канал';
  } else if (c.kind === 'task' && c.taskId) {
    const meta = maps.taskMeta.get(c.taskId);
    title = meta?.title ?? 'Задача';
    entityId = c.taskId;
    entityNumber = meta ? `№ ${meta.number}` : null;
    entityStatus = meta?.statusName ?? null;
    entityClosed = meta?.closed ?? c.entityClosed;
    canJoin = !c.isMember && !entityClosed && meta !== undefined && !meta.confidential;
  } else if (c.kind === 'letter' && c.letterId) {
    const meta = maps.letterMeta.get(c.letterId);
    title = meta?.subject || meta?.regNumber || 'Письмо';
    entityId = c.letterId;
    entityNumber = meta?.regNumber ?? null;
    entityStatus = meta?.statusName ?? null;
    entityClosed = meta?.closed ?? c.entityClosed;
    canJoin =
      !c.isMember && !entityClosed && meta !== undefined && !meta.confidential && meta.registered;
  } else if (c.kind === 'project_node' && c.nodeId) {
    const node = maps.nodeRefs.get(c.nodeId);
    title = node?.name ?? 'Папка';
    entityId = c.nodeId;
    entityNumber = node?.code ?? null;
    if (node?.kindIcon && node.kindColor && node.kindName) {
      nodeKind = { icon: node.kindIcon, color: node.kindColor, name: node.kindName };
    }
  }

  const totalForHidden = c.kind === 'channel_post' ? c.totalRepliesCount + 1 : c.totalRepliesCount;
  const hiddenCount = Math.max(0, totalForHidden - previewMessages.length);

  return {
    id: c.id,
    kind: c.kind,
    conversationId: c.conversationId,
    rootMessageId: c.rootMessageId,
    rootSeq: c.rootSeq,
    title,
    entityId,
    entityNumber,
    entityStatus,
    entityClosed,
    nodeKind,
    at: c.at.toISOString(),
    previewMessages,
    hiddenCount,
    totalRepliesCount: c.totalRepliesCount,
    participants,
    isMember: c.isMember,
    following: c.following,
    canJoin,
    unread: c.isMember ? c.unread : { ...EMPTY_UNREAD_BUCKETS },
  };
}

/** Собирает превью последней активности строки проекта во вкладке «Проекты». */
export function buildProjectListPreview(
  r: ProjectLastPreviewRow,
  maps: {
    userMap: Map<string, string>;
    taskMap: Map<string, string>;
    letterMap: Map<string, string>;
    nodeMap: Map<string, string>;
  },
): ProjectMessengerPreview {
  const branchKind: ProjectFeedCardKind =
    r.conversationType === 'project_channel'
      ? 'channel_post'
      : (r.conversationType as ProjectFeedCardKind);
  const branchTitle =
    branchKind === 'channel_post'
      ? 'Канал'
      : branchKind === 'project_chat'
        ? 'Общий чат'
        : branchKind === 'task'
          ? ((r.taskId ? maps.taskMap.get(r.taskId) : undefined) ?? 'Задача')
          : branchKind === 'letter'
            ? ((r.letterId ? maps.letterMap.get(r.letterId) : undefined) ?? 'Письмо')
            : ((r.nodeId ? maps.nodeMap.get(r.nodeId) : undefined) ?? 'Папка');
  const text =
    r.text.trim().length > 0
      ? r.text
      : r.kind === 'poll'
        ? 'Опрос'
        : r.hasAttachments
          ? 'Вложение'
          : '';
  return {
    branchKind,
    branchTitle,
    authorName: maps.userMap.get(r.authorId) ?? 'Сотрудник',
    text,
  };
}
