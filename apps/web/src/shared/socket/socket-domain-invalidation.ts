import type { QueryClient } from '@tanstack/react-query';
import {
  CHAT_EVENTS,
  chatBacklinksChangedPayloadSchema,
  type RealtimeEnvelope,
} from '@nodus/contracts';

import { useAuthStore } from '../auth-store.js';
import { backlinksKeys } from '../chat/backlinks-api.js';
import { chatKeys } from '../chat/chat-keys.js';
import { useVoicePlayerStore } from '../chat/voice/voice-player-store.js';
import { pushAbsenceKeys } from './absences-invalidation.js';
import { pushCalendarKeys } from './calendar-invalidation.js';
import { pushCustomFieldKeys } from './custom-fields-invalidation.js';
import { pushDirectoryKeys } from './directory-invalidation.js';
import type { EchoAwareBatcher } from './echo-batcher.js';
import { pushHomeKeys } from './home-invalidation.js';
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
 * принудительно обновляет список бесед, а при исключении гасит голосовой плеер и
 * сбрасывает кэш беседы до перезапроса (#1172).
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
  batcher.push(chatKeys.conversations(), 'feed', { wide: true, force: true });
  if (conversationId) {
    const keys = [
      chatKeys.messages(conversationId),
      chatKeys.pins(conversationId),
      chatKeys.threadStates(conversationId),
      chatKeys.members(conversationId),
    ];
    if (removed) {
      useVoicePlayerStore.getState().stopIfConversation(conversationId);
      void queryClient.resetQueries({ queryKey: chatKeys.conversations() });
      for (const key of keys) void queryClient.resetQueries({ queryKey: key });
    }
    for (const key of keys) batcher.push(key, 'feed', { force: true });
  }
  return true;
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
  } else if (pushReportKeys(batcher, envelope.type, payload)) {
    return;
  } else if (pushResourceKeys(batcher, envelope.type, payload)) {
    return;
  } else {
    pushWorkflowKeys(batcher, queryClient, envelope.type, payload);
  }
}
