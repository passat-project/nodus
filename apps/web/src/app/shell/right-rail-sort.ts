import type { ConversationListItem, PresenceStatus, UserListItem } from '@nodus/contracts';

import { conversationTitle, isNotesConversation } from '../../features/chat/lib/conversations.js';
import { directPeer } from '../../shared/chat/conversations.js';
import { withoutPatronymic } from '../../shared/lib/format.js';

/** Элемент экспресс-панели справа: существующая беседа или активный сотрудник без личного диалога. */
export type RightRailEntry =
  | {
      kind: 'conversation';
      conversation: ConversationListItem;
      peerId: string | null;
    }
  | {
      kind: 'user';
      user: UserListItem;
    };

/** Карта живых статусов присутствия по идентификатору сотрудника (`offline` в карте не хранится). */
export type PresenceStatusMap = Record<string, 'online' | 'away' | undefined>;

/** Возвращает статус присутствия для личного диалога или сотрудника без беседы (для групп/каналов — offline). */
export function entryPresenceStatus(
  entry: RightRailEntry,
  statuses: PresenceStatusMap,
): PresenceStatus {
  const userId = entry.kind === 'user' ? entry.user.id : entry.peerId;
  if (!userId) return 'offline';
  return statuses[userId] ?? 'offline';
}

/** Отображаемое имя элемента экспресс-панели для подсказки и алфавитной сортировки. */
export function railEntryTitle(entry: RightRailEntry, meId: string | null | undefined): string {
  if (entry.kind === 'user') return withoutPatronymic(entry.user.displayName);
  return conversationTitle(entry.conversation, meId);
}

/**
 * Вычисляет ярус сортировки экспресс-рейки:
 * 0 — «Избранное», 1 — закреплённые, 2..5 — непрочитанные по приоритету,
 * 6 — активные `online`, 7 — отошедшие `away`, 8 — остальные (`offline` и групповые/канальные беседы).
 */
function tierOf(
  entry: RightRailEntry,
  meId: string | null | undefined,
  statuses: PresenceStatusMap,
): number {
  if (entry.kind === 'conversation') {
    const c = entry.conversation;
    if (isNotesConversation(c, meId)) return 0;
    if (c.pinned) return 1;
    if (!c.snoozed && (c.unread?.urgent ?? 0) > 0) return 2;
    if (!c.snoozed && (c.unread?.important ?? 0) > 0) return 3;
    if (!c.snoozed && (c.unread?.normal ?? 0) > 0) return 4;
    if (!c.snoozed && (c.unread?.quiet ?? 0) > 0) return 5;
  }
  const status = entryPresenceStatus(entry, statuses);
  if (status === 'online') return 6;
  if (status === 'away') return 7;
  return 8;
}

/** Возвращает метку времени последней активности беседы (или null для сотрудников без переписки). */
function activityAtOf(entry: RightRailEntry): string | null {
  if (entry.kind === 'user') return null;
  return entry.conversation.lastActivityAt ?? entry.conversation.lastMessage?.createdAt ?? null;
}

/**
 * Формирует и сортирует ленту экспресс-мессенджера:
 * - исключает чаты задач и писем;
 * - добавляет активных сотрудников в статусе `online`/`away`, с которыми ещё нет личной беседы;
 * - сохраняет верхний приоритет уведомлений («Избранное» → закрепы → срочные → красные → серые → тихие);
 * - в состоянии покоя упорядочивает по присутствию (`online` → `away` → без индикатора),
 *   внутри каждого яруса — от свежих по активности к более старым, а без истории — по алфавиту.
 */
export function buildRightRailEntries(
  conversations: readonly ConversationListItem[],
  activeUsers: readonly UserListItem[],
  meId: string | null | undefined,
  statuses: PresenceStatusMap,
): RightRailEntry[] {
  const railChats = conversations.filter((c) => c.type !== 'task' && c.type !== 'letter');
  const existingPeerIds = new Set<string>();
  const entries: RightRailEntry[] = [];

  for (const conversation of railChats) {
    const notes = isNotesConversation(conversation, meId);
    const peer = conversation.type === 'direct' && !notes ? directPeer(conversation, meId) : null;
    if (peer) existingPeerIds.add(peer.id);
    entries.push({ kind: 'conversation', conversation, peerId: peer?.id ?? null });
  }

  // Добавляем только активных коллег со статусом online/away, отсутствующих среди личных бесед.
  for (const user of activeUsers) {
    if (user.status !== 'active' || user.id === meId || existingPeerIds.has(user.id)) continue;
    const status = statuses[user.id];
    if (status !== 'online' && status !== 'away') continue;
    entries.push({ kind: 'user', user });
  }

  return entries.sort((a, b) => {
    const diff = tierOf(a, meId, statuses) - tierOf(b, meId, statuses);
    if (diff !== 0) return diff;
    const ta = activityAtOf(a);
    const tb = activityAtOf(b);
    if (ta !== null && tb !== null) {
      const timeDiff = tb.localeCompare(ta);
      if (timeDiff !== 0) return timeDiff;
    } else if (ta !== null) {
      return -1;
    } else if (tb !== null) {
      return 1;
    }
    return railEntryTitle(a, meId).localeCompare(railEntryTitle(b, meId), 'ru');
  });
}
