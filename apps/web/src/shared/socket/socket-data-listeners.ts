import type { QueryClient } from '@tanstack/react-query';
import type { Socket } from 'socket.io-client';
import {
  CHAT_EVENTS,
  REALTIME_EVENTS,
  presenceStatusSchema,
  realtimeEnvelopeSchema,
  type PresenceStatus,
  type RealtimeEnvelope,
} from '@nodus/contracts';

import { absencesKeys } from '../absences/absences-keys.js';
import { kbKeys } from '../api/kb-keys.js';
import { projectsKeys } from '../api/projects-list.js';
import { reportKeys } from '../api/reports-keys.js';
import { rolesKeys } from '../api/roles.js';
import { tasksKeys } from '../api/tasks-keys.js';
import { calendarKeys } from '../calendar/calendar-keys.js';
import { chatKeys } from '../chat/chat-keys.js';
import { invalidateConversationLists } from '../chat/conversation-list-invalidation.js';
import { counterpartiesKeys } from '../counterparties/keys.js';
import { notifyDesktopMessage } from '../desktop/desktop-notify.js';
import { fileServersQueryKey } from '../desktop/file-servers-store.js';
import { usePresenceStore, type PresenceSnapshotItem } from './presence-store.js';
import { dispatchNotification, isFirstDelivery } from './socket-dispatch-helpers.js';
import { DOMAIN_EVENTS } from './socket-domain-events.js';
import type { RealtimeInvalidator } from './socket-invalidation.js';
import { notifySocketReconnect } from './socket-reconnect.js';
import { getJoinedConversations } from './socket-rooms.js';
import { useTypingStore } from './typing-store.js';
import { wsDebugLog } from './ws-debug.js';

/**
 * Регистрирует обработчики доменных событий, набора текста и статусов присутствия
 * на экземпляре WS-клиента до установления соединения.
 */
export function bindSocketDataListeners(
  client: Socket,
  queryClient: QueryClient,
  getInvalidator: () => RealtimeInvalidator | null,
  isActiveClient: () => boolean,
): void {
  const typing = useTypingStore.getState();
  const presence = usePresenceStore.getState();

  for (const event of DOMAIN_EVENTS) {
    client.on(event, (raw: unknown) => {
      if (!isActiveClient()) return;
      const parsed = realtimeEnvelopeSchema.safeParse(raw);
      if (parsed.success) {
        getInvalidator()?.handle(parsed.data satisfies RealtimeEnvelope);
        // Уведомления — только попапы десктоп-оболочки (#650, #254): гейты
        // (не своё, беседа не открыта, трэд) внутри.
        if (parsed.data.type === CHAT_EVENTS.MESSAGE_SENT && isFirstDelivery(parsed.data.payload)) {
          notifyDesktopMessage(parsed.data.payload, queryClient);
        }
        wsDebugLog('domain event:', parsed.data.type);
        dispatchNotification(parsed.data);
      }
    });
  }

  client.on(REALTIME_EVENTS.TYPING, (raw: unknown) => {
    if (!isActiveClient()) return;
    const payload = raw as {
      conversationId?: unknown;
      userId?: unknown;
      threadRootId?: unknown;
    };
    if (typeof payload.conversationId === 'string' && typeof payload.userId === 'string') {
      typing.touch(
        payload.conversationId,
        payload.userId,
        typeof payload.threadRootId === 'string' ? payload.threadRootId : null,
      );
    }
  });

  client.on(REALTIME_EVENTS.PRESENCE_SNAPSHOT, (raw: unknown) => {
    if (!isActiveClient()) return;
    const payload = raw as { entries?: unknown };
    if (!Array.isArray(payload.entries)) return;
    const entries: PresenceSnapshotItem[] = [];
    for (const item of payload.entries) {
      const rec = item as { user?: { id?: unknown }; status?: unknown };
      const parsedStatus = presenceStatusSchema.safeParse(rec.status);
      if (typeof rec.user?.id === 'string' && parsedStatus.success) {
        entries.push({ user: { id: rec.user.id }, status: parsedStatus.data });
      }
    }
    presence.applySnapshot(entries);
  });

  client.on(REALTIME_EVENTS.PRESENCE_UPDATED, (raw: unknown) => {
    if (!isActiveClient()) return;
    const payload = raw as { user?: { id?: unknown }; status?: unknown };
    const parsedStatus = presenceStatusSchema.safeParse(payload.status);
    if (typeof payload.user?.id === 'string' && parsedStatus.success) {
      presence.setStatus(payload.user.id, parsedStatus.data satisfies PresenceStatus);
    }
  });
}

/** Инвалидирует сообщения и треды открытых бесед после восстановления сети. */
export function invalidateOpenConversations(queryClient: QueryClient): void {
  for (const conversationId of getJoinedConversations()) {
    void queryClient.invalidateQueries({ queryKey: chatKeys.messages(conversationId) });
    void queryClient.invalidateQueries({ queryKey: chatKeys.threadStates(conversationId) });
  }
}

/** Инвалидирует открытые беседы и активные кэши проектов после возврата из офлайна (`window` `'online'`). */
export function invalidateAfterOnline(queryClient: QueryClient): void {
  invalidateOpenConversations(queryClient);
  void queryClient.invalidateQueries({ queryKey: projectsKeys.all, refetchType: 'active' });
  void queryClient.invalidateQueries({ queryKey: projectsKeys.counters() });
}

/** Выполняет догон кэша после реального WS-переподключения (PERF-14). */
export function invalidateAfterReconnect(queryClient: QueryClient): void {
  invalidateConversationLists(queryClient);
  invalidateOpenConversations(queryClient);
  void queryClient.invalidateQueries({ queryKey: ['notifications'] });
  // Догон активных кэшей задач после обрыва WS без шторма неактивных экранов (`refetchType: 'active'`).
  void queryClient.invalidateQueries({ queryKey: tasksKeys.timer(), refetchType: 'active' });
  void queryClient.invalidateQueries({ queryKey: tasksKeys.counters(), refetchType: 'active' });
  void queryClient.invalidateQueries({ queryKey: tasksKeys.stages(), refetchType: 'active' });
  void queryClient.invalidateQueries({ queryKey: tasksKeys.listPages(), refetchType: 'active' });
  void queryClient.invalidateQueries({ queryKey: tasksKeys.kanbanAll(), refetchType: 'active' });
  void queryClient.invalidateQueries({ queryKey: tasksKeys.detailsAll(), refetchType: 'active' });
  void queryClient.invalidateQueries({ queryKey: tasksKeys.resultsAll(), refetchType: 'active' });
  void queryClient.invalidateQueries({
    queryKey: tasksKeys.transitionsAll(),
    refetchType: 'active',
  });
  void queryClient.invalidateQueries({ queryKey: tasksKeys.actionsAll(), refetchType: 'active' });
  void queryClient.invalidateQueries({ queryKey: tasksKeys.historyAll(), refetchType: 'active' });
  void queryClient.invalidateQueries({ queryKey: absencesKeys.current() });
  void queryClient.invalidateQueries({ queryKey: absencesKeys.windows() });
  void queryClient.invalidateQueries({ queryKey: absencesKeys.counters() });
  void queryClient.invalidateQueries({ queryKey: absencesKeys.requestsRoot() });
  void queryClient.invalidateQueries({ queryKey: absencesKeys.settings() });
  void queryClient.invalidateQueries({ queryKey: kbKeys.all });
  void queryClient.invalidateQueries({ queryKey: projectsKeys.all, refetchType: 'active' });
  void queryClient.invalidateQueries({ queryKey: projectsKeys.counters() });
  void queryClient.invalidateQueries({ queryKey: calendarKeys.counters() });
  void queryClient.invalidateQueries({
    queryKey: calendarKeys.eventsRoot(),
    refetchType: 'active',
  });
  void queryClient.invalidateQueries({
    queryKey: calendarKeys.meetingsRoot(),
    refetchType: 'active',
  });
  void queryClient.invalidateQueries({
    queryKey: calendarKeys.invitationsRoot(),
    refetchType: 'active',
  });
  void queryClient.invalidateQueries({
    queryKey: calendarKeys.bookingsRoot(),
    refetchType: 'active',
  });
  void queryClient.invalidateQueries({
    queryKey: calendarKeys.approvalRequestsRoot(),
    refetchType: 'active',
  });
  void queryClient.invalidateQueries({
    queryKey: calendarKeys.availabilityRoot(),
    refetchType: 'active',
  });
  void queryClient.invalidateQueries({
    queryKey: calendarKeys.deadlinesRoot(),
    refetchType: 'active',
  });
  void queryClient.invalidateQueries({ queryKey: counterpartiesKeys.all });
  void queryClient.invalidateQueries({ queryKey: fileServersQueryKey });
  void queryClient.invalidateQueries({ queryKey: reportKeys.all });
  void queryClient.invalidateQueries({ queryKey: ['dashboard-widget'] });
  notifySocketReconnect();
}

/** Инвалидирует роли, карточки профилей, отсутствия, БЗ и отчёты после смены прав роли (#1639). */
export function invalidateAfterRoleAccessChanged(queryClient: QueryClient): void {
  void queryClient.invalidateQueries({ queryKey: rolesKeys.all });
  void queryClient.invalidateQueries({ queryKey: ['directory', 'user'] });
  void queryClient.invalidateQueries({ queryKey: absencesKeys.scope() });
  void queryClient.invalidateQueries({ queryKey: absencesKeys.current() });
  void queryClient.invalidateQueries({ queryKey: absencesKeys.counters() });
  void queryClient.invalidateQueries({ queryKey: absencesKeys.requestsRoot() });
  void queryClient.invalidateQueries({ queryKey: absencesKeys.windows() });
  void queryClient.invalidateQueries({ queryKey: kbKeys.all });
  void queryClient.invalidateQueries({ queryKey: projectsKeys.all, refetchType: 'active' });
  void queryClient.invalidateQueries({ queryKey: calendarKeys.all });
  void queryClient.invalidateQueries({ queryKey: reportKeys.all });
  void queryClient.invalidateQueries({ queryKey: ['dashboard-widget'] });
}
