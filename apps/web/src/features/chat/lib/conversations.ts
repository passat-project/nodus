import type { ConversationListItem } from '@nodus/contracts';

import { sortByActivity } from '../../../shared/chat/conversations.js';

/**
 * Хелперы бесед переехали в shared/chat/conversations.ts (#87: диалог
 * пересылки в shared-слое использует их; I6 — shared не импортирует features).
 * Файл оставлен реэкспортом + локальный хелпер разбиения поиска (#1196).
 */
export {
  conversationSubtitle,
  conversationTitle,
  isNotesConversation,
  sortByActivity,
} from '../../../shared/chat/conversations.js';

/** Разделяет выдачу поиска на прямые совпадения (личные чаты и совпадения по
 *  названию/сущности) и общие беседы с найденным участником (#1196). Каждая
 *  группа сортируется по активности отдельно, чтобы закреплённый общий канал
 *  не поднимался в верхний блок прямых совпадений. */
export function splitSearchConversations(
  conversations: ConversationListItem[],
  hasDraft: (conversationId: string) => boolean,
): { direct: ConversationListItem[]; member: ConversationListItem[] } {
  const direct: ConversationListItem[] = [];
  const member: ConversationListItem[] = [];
  for (const item of conversations) {
    if (item.searchMatch === 'member') member.push(item);
    else direct.push(item);
  }
  return {
    direct: sortByActivity(direct, hasDraft),
    member: sortByActivity(member, hasDraft),
  };
}
