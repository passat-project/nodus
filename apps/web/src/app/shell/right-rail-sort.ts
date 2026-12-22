import type { ConversationListItem } from '@nodus/contracts';

import { isNotesConversation, sortByActivity } from '../../shared/chat/conversations.js';

/**
 * Проверяет, относится ли беседа к области `scope=chats` экспресс-панели справа (#1760):
 * личные диалоги, групповые чаты и общие каналы без привязки к проекту.
 * Чаты задач, писем и проектные беседы (`project_chat`, `project_node`, проектный `project_channel`) исключаются.
 */
export function isRightRailConversation(conversation: ConversationListItem): boolean {
  if (conversation.type === 'direct' || conversation.type === 'group') return true;
  return conversation.type === 'project_channel' && conversation.project == null;
}

/**
 * Формирует и сортирует ленту правой узкой панели (#1760) по тем же правилам,
 * что и вкладка «Чаты» (`sortByActivity`), но с жёстким закреплением «Избранного» сверху:
 * `Избранное → закреплённые → срочные → черновики → остальные по дате последней активности`.
 * Статус присутствия (`online`/`away`/`offline`) на порядок строк не влияет.
 */
export function sortRightRailConversations(
  conversations: readonly ConversationListItem[],
  meId: string | null | undefined,
): ConversationListItem[] {
  const railChats = conversations.filter(isRightRailConversation);
  const draftIds = new Set<string>();
  for (const c of railChats) {
    if (c.draft?.text) draftIds.add(c.id);
  }
  const sorted = sortByActivity(railChats, (id) => draftIds.has(id));
  const notes: ConversationListItem[] = [];
  const rest: ConversationListItem[] = [];
  for (const c of sorted) {
    if (isNotesConversation(c, meId)) notes.push(c);
    else rest.push(c);
  }
  return notes.length > 0 ? [...notes, ...rest] : rest;
}
