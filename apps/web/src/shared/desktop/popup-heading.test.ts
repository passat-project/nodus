import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { ui } from '@nodus/contracts';

vi.mock('../auth-store.js', () => ({
  useAuthStore: { getState: () => ({ user: { id: 'me' } }) },
}));

import { chatKeys } from '../chat/chat-keys.js';
import { popupHeading } from './popup-heading.js';

const CONV = '11111111-1111-4111-8111-111111111111';
const ROOT = '22222222-2222-4222-8222-222222222222';
const AUTHOR = 'Петров Иван Сергеевич';

function clientWith(conversation: Record<string, unknown> | null): QueryClient {
  const client = new QueryClient();
  if (conversation) {
    client.setQueryData(chatKeys.conversations(), {
      items: [{ id: CONV, membersPreview: [], task: null, letter: null, ...conversation }],
      nextCursor: null,
    });
  }
  return client;
}

const heading = (client: QueryClient, threadRootId: string | null = null, authorName = AUTHOR) =>
  popupHeading(client, { conversationId: CONV, threadRootId, authorName });

describe('popupHeading — откуда сообщение (#1080)', () => {
  it('личная беседа: заголовок — автор без отчества, подписи нет', () => {
    expect(heading(clientWith({ type: 'direct', title: null }))).toEqual({
      title: 'Петров Иван',
      byline: null,
    });
  });

  it('группа: заголовок — название беседы, автор — перед текстом', () => {
    expect(heading(clientWith({ type: 'group', title: 'Проект Альфа' }))).toEqual({
      title: 'Проект Альфа',
      byline: 'Петров Иван',
    });
  });

  it('ответ в обсуждении канала: «Обсуждение · <канал>»', () => {
    const client = clientWith({ type: 'project_channel', title: 'Новости компании' });
    expect(heading(client, ROOT).title).toBe(ui.desktop.popupThreadTitle('Новости компании'));
  });

  it('чат задачи: название как в списке бесед (номер и название задачи)', () => {
    const client = clientWith({
      type: 'task',
      title: null,
      task: { id: 't', number: 12, title: 'Раздел АР' },
    });
    expect(heading(client)).toEqual({ title: '№ 12 · Раздел АР', byline: 'Петров Иван' });
  });

  it('беседы нет в кэше — прежний вид: автор', () => {
    expect(heading(clientWith(null))).toEqual({ title: 'Петров Иван', byline: null });
  });

  it('тип неизвестен (неполная строка кэша) — прежний вид', () => {
    expect(heading(clientWith({ muted: false }))).toEqual({ title: 'Петров Иван', byline: null });
  });
});
