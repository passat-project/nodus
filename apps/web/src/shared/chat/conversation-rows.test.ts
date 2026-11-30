// @vitest-environment jsdom
import { QueryClient } from '@tanstack/react-query';
import type { ConversationListItem } from '@nodus/contracts';
import { describe, expect, it } from 'vitest';

import { chatKeys } from './chat-keys.js';
import { conversationRowKeys } from './conversation-rows.js';

/**
 * Одиночные строки беседы (#1051): значок непрочитанного на вкладке чата
 * карточки задачи читает строку беседы задачи, а не список. Событие любой
 * беседы больше не перечитывает весь куст — строку обновляет событие своей
 * беседы и подтверждение собственного прочтения (`read-receipt-cache.ts`).
 */

const CONV = '00000000-0000-4000-8000-0000000000c1';
const OTHER = '00000000-0000-4000-8000-0000000000c2';

const row = (id: string, extra: Partial<ConversationListItem> = {}): ConversationListItem =>
  ({ id, unreadCount: 3, myLastReadSeq: 10, ...extra }) as ConversationListItem;

function clientWithRows() {
  const client = new QueryClient();
  client.setQueryData(chatKeys.byTask('t-1'), row(CONV));
  client.setQueryData(chatKeys.conversationLookup(CONV), row(CONV));
  client.setQueryData(chatKeys.byProject('p-1'), row(OTHER));
  client.setQueryData(chatKeys.conversations(), { items: [row(CONV)], nextCursor: null });
  client.setQueryData(chatKeys.scoped('chats'), {
    pages: [{ items: [row(CONV)] }],
    pageParams: [null],
  });
  return client;
}

const key = (k: readonly unknown[]) => JSON.stringify(k);

describe('conversation-rows: одиночные строки беседы (#1051)', () => {
  it('находит строки этой беседы во всех витринах — списки и чужие строки не трогает', () => {
    const client = clientWithRows();

    const keys = conversationRowKeys(client, CONV).map(key);

    expect(keys).toEqual([key(chatKeys.byTask('t-1')), key(chatKeys.conversationLookup(CONV))]);
    expect(conversationRowKeys(client, '00000000-0000-4000-8000-0000000000ff')).toEqual([]);
  });
});
