import type { ConversationListItem } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { withoutPatronymic } from '../lib/format.js';
import type { TypingUsers } from '../socket/typing-store.js';

export interface TypingLabelContext {
  conversation: Pick<ConversationListItem, 'type' | 'membersPreview'>;
  meId: string | null | undefined;
  /** Печать в обсуждении (треде): суффикс «в обсуждении…». */
  thread?: boolean;
  now?: number;
}

/**
 * Единая сборка подписи «печатает…» для шапки, списка бесед и треда (#1838):
 * свой ввод и просроченные записи отфильтровываются; 1 печатающий — имя
 * (в direct — просто «печатает…»), 2 — «Имя1 и Имя2 печатают…», 3+ — «N
 * печатают…»; неизвестное имя (нет в `membersPreview`) — отображение по
 * количеству; для треда — те же правила с «в обсуждении…».
 */
export function buildTypingLabel(
  entries: TypingUsers | null | undefined,
  { conversation, meId, thread = false, now = Date.now() }: TypingLabelContext,
): string | null {
  if (!entries) return null;
  const active = Object.entries(entries).filter(
    ([userId, expiresAt]) => userId !== meId && expiresAt > now,
  );
  if (active.length === 0) return null;
  const suffix = thread ? ui.chat.typingThread : ui.chat.typing;
  if (conversation.type === 'direct') return suffix;
  const suffixMany = thread ? ui.chat.typingThreadMany : ui.chat.typingMany;
  const count = active.length;
  if (count >= 3) return `${count} ${suffixMany}`;
  const names = active.map(([userId]) => {
    const raw = conversation.membersPreview.find((member) => member.id === userId)?.displayName;
    return raw ? withoutPatronymic(raw) : null;
  });
  if (count === 2) {
    return names[0] && names[1]
      ? `${names[0]} ${ui.chat.andConjunction} ${names[1]} ${suffixMany}`
      : `${count} ${suffixMany}`;
  }
  return names[0] ? `${names[0]} ${suffix}` : suffix;
}
