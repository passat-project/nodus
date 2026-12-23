import { ui, type ConversationListItem } from '@nodus/contracts';

/**
 * Классификация совпадения беседы в моке `GET /chat/conversations?search=`
 * (паритет с сервером, #956, #1196, #1800):
 * - `'direct'` — личный чат с совпавшим сотрудником или совпадение по названию
 *   беседы / названию или номеру задачи / теме или номеру письма / названию
 *   своего «Избранного» (`ui.chat.notes`);
 * - `'member'` — группа, канал или обсуждение, найденные только по участию
 *   совпавшего сотрудника (не самого зрителя);
 * - `null` — совпадения нет.
 */
export function classifyConversationSearchMatch(
  conversation: ConversationListItem,
  raw: string,
  viewerId?: string,
): 'direct' | 'member' | null {
  const query = raw.trim().toLowerCase();
  if (query === '') return 'direct';

  const isNotes =
    conversation.type === 'direct' &&
    conversation.membersPreview.length === 1 &&
    conversation.membersPreview[0]?.id === viewerId;
  if (isNotes && ui.chat.notes.toLowerCase().includes(query)) return 'direct';

  const directParts: string[] = [];
  if (conversation.title) directParts.push(conversation.title);
  if (conversation.task) {
    directParts.push(conversation.task.title, String(conversation.task.number));
    directParts.push(`ПП-${conversation.task.number}`);
  }
  if (conversation.letter) {
    if (conversation.letter.subject) directParts.push(conversation.letter.subject);
    if (conversation.letter.regNumber) directParts.push(conversation.letter.regNumber);
  }
  if (directParts.filter(Boolean).join(' ').toLowerCase().includes(query)) {
    return 'direct';
  }

  const memberMatches = conversation.membersPreview.some(
    (member) =>
      (isNotes || member.id !== viewerId) && member.displayName.toLowerCase().includes(query),
  );
  if (!memberMatches) return null;
  return conversation.type === 'direct' ? 'direct' : 'member';
}

/** Паритет мока с `GET /chat/conversations?search=` (#956): булев предикат. */
export function matchesConversationSearch(
  conversation: ConversationListItem,
  raw: string,
  viewerId?: string,
): boolean {
  return classifyConversationSearchMatch(conversation, raw, viewerId) !== null;
}
