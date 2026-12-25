import type { QueryClient } from '@tanstack/react-query';
import {
  CHAT_EVENTS,
  NO_PROJECT_SPACE_ID,
  PORTAL_SETTINGS_EVENTS,
  chatBacklinksChangedPayloadSchema,
  type RealtimeEnvelope,
} from '@nodus/contracts';

import { useAuthStore } from '../auth-store.js';
import { backlinksKeys } from '../chat/backlinks-api.js';
import { chatKeys } from '../chat/chat-keys.js';
import {
  conversationMembershipKeys,
  forgetRemovedConversation,
} from '../chat/conversation-list-invalidation.js';
import { affectedProjectSpaceIds, cachedConversation } from '../chat/conversation-rows.js';
import { favoriteKeys } from '../chat/favorites-api.js';
import { useVoicePlayerStore } from '../chat/voice/voice-player-store.js';
import { fileServersQueryKey } from '../desktop/file-servers-store.js';
import { pushAbsenceKeys } from './absences-invalidation.js';
import { pushCalendarKeys } from './calendar-invalidation.js';
import { pushCrmKeys } from './crm-invalidation.js';
import { pushCustomFieldKeys } from './custom-fields-invalidation.js';
import { pushDirectoryKeys } from './directory-invalidation.js';
import type { EchoAwareBatcher } from './echo-batcher.js';
import { pushHomeKeys } from './home-invalidation.js';
import { pushKbKeys } from './kb-invalidation.js';

import { pushViewsKeys } from './views-invalidation.js';
import { pushLetterKeys } from './letter-invalidation.js';
import { pushNodeKindKeys } from './node-kinds-invalidation.js';
import { pushProjectKeys } from './project-invalidation.js';
import { pushRegistryKeys } from './registry-invalidation.js';
import { pushReportKeys } from './report-invalidation.js';
import { pushResourceKeys } from './resources-invalidation.js';
import { pushTaskKeys } from './task-invalidation.js';
import { pushWorkflowKeys } from './workflow-invalidation.js';

/**
 * Обрабатывает событие изменения членства/роли, адресованное текущему пользователю:
 * при исключении гасит голосовой плеер и точечно сбрасывает только эту беседу
 * (#1172, #1633), при смене роли — только инвалидирует её и списки. Остальные
 * беседы (открытый чат, окна и черновики поверх него) не трогаются.
 * Инвалидации идут через батчер (коалесинг + джиттер): дубль события от gateway
 * и события других участников не дают лишних волн рефетча.
 */
export function handleAboutMeMembership(
  queryClient: QueryClient,
  batcher: EchoAwareBatcher,
  payload: Record<string, unknown>,
  conversationId: string | null,
  removed: boolean,
): boolean {
  const userId = typeof payload.userId === 'string' ? payload.userId : null;
  if (userId === null || userId !== useAuthStore.getState().user?.id) return false;
  if (!conversationId) {
    batcher.push(chatKeys.conversations(), 'feed', { force: true });
    return true;
  }
  let spaceIds: string[];
  if (removed) {
    useVoicePlayerStore.getState().stopIfConversation(conversationId);
    spaceIds = forgetRemovedConversation(queryClient, conversationId);
  } else {
    const cached = cachedConversation(queryClient, conversationId);
    spaceIds = affectedProjectSpaceIds(queryClient, conversationId, cached);
    for (const key of conversationMembershipKeys(queryClient, conversationId)) {
      batcher.push(key, 'feed', { force: true });
    }
  }
  batcher.push(chatKeys.conversations(), 'feed', { force: true });
  for (const spaceId of spaceIds) {
    const keys = [
      chatKeys.projectSpaceSummary(spaceId),
      chatKeys.projectConversationsPrefix(spaceId),
      chatKeys.projectFeed(spaceId),
      ...(spaceId !== NO_PROJECT_SPACE_ID ? [chatKeys.projectNodesSummary(spaceId)] : []),
    ];
    for (const key of keys) batcher.push(key, 'list', { force: true });
  }
  return true;
}

/**
 * Обрабатывает полное удаление беседы владельцем или администратором (#1688, #1876):
 * гасит голосовой плеер, синхронно убирает беседу из локальных кэшей и
 * инвалидирует списки, сводку непрочитанных и «Избранное» (каскад закладок).
 */
export function handleConversationDeleted(
  queryClient: QueryClient,
  batcher: EchoAwareBatcher,
  conversationId: string | null,
): void {
  if (!conversationId) {
    batcher.push(chatKeys.conversations(), 'list', { force: true });
    return;
  }
  useVoicePlayerStore.getState().stopIfConversation(conversationId);
  const spaceIds = forgetRemovedConversation(queryClient, conversationId);
  // Ярус `list` (окно + джиттер 800 мс) защищает API от одновременного залпа до 200 клиентов.
  // `unreadSummary()` уже входит в `invalidateConversationLists` — второй push не нужен.
  batcher.push(chatKeys.conversations(), 'list', { force: true });
  batcher.push(favoriteKeys.all, 'list', { force: true });
  for (const spaceId of spaceIds) {
    const keys = [
      chatKeys.projectSpaceSummary(spaceId),
      chatKeys.projectConversationsPrefix(spaceId),
      chatKeys.projectFeed(spaceId),
      ...(spaceId !== NO_PROJECT_SPACE_ID ? [chatKeys.projectNodesSummary(spaceId)] : []),
    ];
    for (const key of keys) batcher.push(key, 'list', { force: true });
  }
}

/**
 * Маршрутизатор доменных WS-событий вне чата/уведомлений в соответствующие
 * модульные инвалидаторы (#311, #428, #431, #463, #636, #1097).
 * Вынесен из `socket-invalidation.ts` по правилу I5 (≤ 300 строк).
 */
export function dispatchDomainInvalidation(
  batcher: EchoAwareBatcher,
  queryClient: QueryClient,
  envelope: RealtimeEnvelope,
  payload: Record<string, unknown>,
): void {
  if (envelope.type === CHAT_EVENTS.BACKLINKS_CHANGED) {
    // Обратные ссылки сущностей обновились (#1395): инвалидируем кэш затронутых целей без F5.
    const parsed = chatBacklinksChangedPayloadSchema.safeParse(payload);
    if (parsed.success) {
      for (const target of parsed.data.targets) {
        batcher.push(backlinksKeys.target(target.entityKind, target.entityId), 'feed');
      }
    }
    return;
  }
  if (envelope.type === PORTAL_SETTINGS_EVENTS.FILE_SERVERS_UPDATED) {
    batcher.push(fileServersQueryKey, 'list');
    return;
  }
  if (pushCalendarKeys(batcher, envelope.type, payload, queryClient, envelope.actorId)) return;
  if (envelope.type.startsWith('task.')) {
    pushTaskKeys(batcher, queryClient, envelope.type, payload);
  } else if (pushLetterKeys(batcher, queryClient, envelope)) {
    return;
  } else if (pushCustomFieldKeys(batcher, queryClient, envelope.type, payload)) {
    return;
  } else if (pushNodeKindKeys(batcher, queryClient, envelope.type)) {
    return;
  } else if (pushProjectKeys(batcher, envelope.type, payload)) {
    return;
  } else if (pushCrmKeys(batcher, queryClient, envelope.type, payload)) {
    return;
  } else if (pushRegistryKeys(batcher, envelope.type, payload)) {
    return;
  } else if (pushAbsenceKeys(batcher, envelope.type, payload, queryClient)) {
    return;
  } else if (pushDirectoryKeys(batcher, envelope.type)) {
    return;
  } else if (pushHomeKeys(batcher, envelope.type)) {
    return;
  } else if (pushViewsKeys(batcher, envelope.type, envelope.payload)) {
    return;
  } else if (pushReportKeys(batcher, envelope.type, payload, queryClient)) {
    return;
  } else if (pushKbKeys(batcher, envelope.type, payload)) {
    return;
  } else if (pushResourceKeys(batcher, envelope.type, payload)) {
    return;
  } else {
    pushWorkflowKeys(batcher, queryClient, envelope.type, payload);
  }
}
