import { describe, expect, it } from 'vitest';

import {
  createConversationBodySchema,
  editMessageBodySchema,
  listConversationsQuerySchema,
  messageReactionToggleBodySchema,
  readConversationResultSchema,
  sendMessageBodySchema,
} from './chat.schemas.js';

const ATTACHMENT = '11111111-1111-4111-8111-111111111111';
const STICKER = '22222222-2222-4222-8222-222222222222';

describe('sendMessageBodySchema: текст необязателен при вложении/стикере', () => {
  it('сообщение только с файлом валидно, text нормализуется в пустую строку', () => {
    const parsed = sendMessageBodySchema.safeParse({ attachmentIds: [ATTACHMENT] });
    expect(parsed.success).toBe(true);
    expect(parsed.data?.text).toBe('');
  });

  it('сообщение только со стикером валидно', () => {
    expect(sendMessageBodySchema.safeParse({ stickerId: STICKER }).success).toBe(true);
  });

  it('совсем пустое сообщение по-прежнему отклоняется', () => {
    expect(sendMessageBodySchema.safeParse({}).success).toBe(false);
    expect(sendMessageBodySchema.safeParse({ text: '   ' }).success).toBe(false);
  });
});

describe('listConversationsQuerySchema: срез списка бесед', () => {
  it('scope=direct — только личные беседы (точечный поиск собеседника)', () => {
    const parsed = listConversationsQuerySchema.safeParse({ scope: 'direct', search: 'Анна' });
    expect(parsed.success).toBe(true);
    expect(parsed.data?.scope).toBe('direct');
  });

  it('без scope — all; неизвестный срез отклоняется', () => {
    expect(listConversationsQuerySchema.parse({}).scope).toBe('all');
    expect(listConversationsQuerySchema.safeParse({ scope: 'personal' }).success).toBe(false);
  });
});

describe('editMessageBodySchema и readConversationResultSchema (#1624)', () => {
  it('принимает опциональный флаг notifyReaders в теле правки', () => {
    expect(
      editMessageBodySchema.parse({ text: 'обновлено', notifyReaders: true }).notifyReaders,
    ).toBe(true);
    expect(editMessageBodySchema.parse({ text: 'тихо' }).notifyReaders).toBeUndefined();
  });

  it('принимает опциональный серверный readAt в результате прочтения', () => {
    const parsed = readConversationResultSchema.parse({
      upToSeq: 5,
      lastSeq: 5,
      unreadCount: 0,
      unread: { urgent: 0, important: 0, normal: 0, quiet: 0 },
      readAt: '2026-12-16T18:00:00.000Z',
    });
    expect(parsed.readAt).toBe('2026-12-16T18:00:00.000Z');
  });
});

describe('messageReactionToggleBodySchema и createConversationBodySchema (#1711)', () => {
  it('ограничивает длину emoji до 32 символов и запрещает пробелы и управляющие символы', () => {
    expect(messageReactionToggleBodySchema.safeParse({ emoji: '👍' }).success).toBe(true);
    expect(messageReactionToggleBodySchema.safeParse({ emoji: 'a'.repeat(33) }).success).toBe(
      false,
    );
    expect(messageReactionToggleBodySchema.safeParse({ emoji: '👍 👍' }).success).toBe(false);
    expect(messageReactionToggleBodySchema.safeParse({ emoji: '👍\u0007' }).success).toBe(false);
  });

  it('разрешает только manageSettings=owner при создании группы или канала', () => {
    const ok = createConversationBodySchema.safeParse({
      type: 'group',
      title: 'Группа',
      memberIds: [],
      permissions: { manageSettings: 'owner' },
    });
    expect(ok.success).toBe(true);
    const bad = createConversationBodySchema.safeParse({
      type: 'group',
      title: 'Группа',
      memberIds: [],
      permissions: { manageSettings: 'member' },
    });
    expect(bad.success).toBe(false);
  });
});
