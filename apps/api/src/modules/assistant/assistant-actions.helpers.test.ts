import { describe, expect, it } from 'vitest';

import type { ToolContext } from './tools/tool-definition.js';
import {
  chatForwardMessageTool,
  chatEditMessageTool,
} from './tools/definitions/chat-messages-actions.tools.js';
import { chatSendTool } from './tools/definitions/chat-write.tools.js';
import { buildActionCard } from './assistant-actions.helpers.js';

/** Карточка действия (#1701): длинный текст сообщения — предпросмотр + полный текст. */

const CONVERSATION_ID = '55555555-5555-4555-8555-555555555555';
const SOURCE_ID = '66666666-6666-4666-8666-666666666666';
const MESSAGE_ID = '77777777-7777-4777-8777-777777777777';
const ctx = {
  authorization: 'Bearer token',
  screen: { moduleId: null, cardKind: null, cardId: null },
  signal: new AbortController().signal,
  available: [],
  read: async () => ({ id: CONVERSATION_ID, title: 'Общий чат' }),
} as ToolContext;

describe('buildActionCard: длинный текст (#1701)', () => {
  it('режет предпросмотр до 600 знаков и сохраняет полный текст в fullValue', async () => {
    const text = `${'а'.repeat(700)} @[Все](user:all)`;
    const card = await buildActionCard(
      chatSendTool,
      { conversationId: CONVERSATION_ID, text },
      ctx,
    );
    const field = card.fields.find((item) => item.label === 'Текст');
    expect(field?.value).toHaveLength(600);
    expect(field?.value.endsWith('…')).toBe(true);
    expect(field?.value).not.toContain('@[Все]');
    expect(field?.fullValue).toBe(text);
    expect(field).not.toHaveProperty('fullLength');
  });

  it('обрезка не разрывает суррогатную пару эмодзи на границе 600 и 16 000', async () => {
    const at600 = `${'а'.repeat(598)}😀хвост`;
    const card600 = await buildActionCard(
      chatSendTool,
      { conversationId: CONVERSATION_ID, text: at600 },
      ctx,
    );
    const field600 = card600.fields.find((item) => item.label === 'Текст');
    expect(field600?.value).toBe(`${'а'.repeat(598)}…`);
    expect(field600?.fullValue).toBe(at600);
    expect(field600).not.toHaveProperty('fullLength');

    const at16000 = `${'я'.repeat(15_999)}😀конец`;
    const hugeTool = {
      ...chatSendTool,
      card: {
        ...chatSendTool.card!,
        fields: () => [{ label: 'Поле', value: at16000 }],
      },
    } as typeof chatSendTool;
    const cardHuge = await buildActionCard(
      hugeTool,
      { conversationId: CONVERSATION_ID, text: 'x' },
      ctx,
    );
    const fieldHuge = cardHuge.fields.find((item) => item.label === 'Поле');
    expect(fieldHuge?.fullValue).toHaveLength(15_999);
    expect(fieldHuge?.fullLength).toBe(at16000.length);
  });

  it('короткий текст — без пометки усечения и без fullValue', async () => {
    const card = await buildActionCard(
      chatSendTool,
      { conversationId: CONVERSATION_ID, text: 'Привет' },
      ctx,
    );
    expect(card.fields.find((item) => item.label === 'Текст')).toEqual({
      label: 'Текст',
      value: 'Привет',
    });
  });

  it('пересылка: полный текст сообщения раскрывается из отдельного поля (#1701)', async () => {
    const long = `${'п'.repeat(700)} @[Все](user:all)`;
    const forwardCtx = {
      ...ctx,
      read: async (path: string) =>
        path.includes('/messages?limit=100')
          ? { items: [{ id: MESSAGE_ID, text: long }] }
          : { id: CONVERSATION_ID, title: 'Приёмная' },
    } as ToolContext;
    const card = await buildActionCard(
      chatForwardMessageTool,
      {
        conversationId: CONVERSATION_ID,
        sourceConversationId: SOURCE_ID,
        messageIds: [MESSAGE_ID],
        comment: 'Смотрите',
      },
      forwardCtx,
    );
    const messageField = card.fields.find((item) => item.label === 'Сообщение 1');
    expect(messageField?.value).toHaveLength(600);
    expect(messageField?.value.endsWith('…')).toBe(true);
    expect(messageField?.value).not.toContain('@[Все]');
    expect(messageField?.fullValue).toBe(long);
  });

  it('правка: поле «Было» показывает полный старый текст с раскрытием (#1701)', async () => {
    const long = `${'с'.repeat(700)} @[Все](user:all)`;
    const editCtx = {
      ...ctx,
      read: async (path: string) =>
        path.includes('/messages?limit=50')
          ? { items: [{ id: MESSAGE_ID, text: long }] }
          : { id: CONVERSATION_ID, title: 'Сметчики' },
    } as ToolContext;
    const card = await buildActionCard(
      chatEditMessageTool,
      { conversationId: CONVERSATION_ID, messageId: MESSAGE_ID, text: 'Коротко' },
      editCtx,
    );
    const was = card.fields.find((item) => item.label === 'Было');
    expect(was?.value).toHaveLength(600);
    expect(was?.value.endsWith('…')).toBe(true);
    expect(was?.fullValue).toBe(long);
  });

  it('составное поле длиннее 16 000 знаков: сохраняет исходную длину fullLength (#1701)', async () => {
    const huge = 'х'.repeat(20_000);
    const compositeTool = {
      ...chatSendTool,
      card: {
        ...chatSendTool.card!,
        fields: () => [{ label: 'Окно', value: huge }],
      },
    } as typeof chatSendTool;
    const card = await buildActionCard(
      compositeTool,
      { conversationId: CONVERSATION_ID, text: 'окно' },
      ctx,
    );
    const field = card.fields.find((item) => item.label === 'Окно');
    expect(field?.value).toHaveLength(600);
    expect(field?.fullValue).toHaveLength(16_000);
    expect(field?.fullLength).toBe(20_000);
  });
});
