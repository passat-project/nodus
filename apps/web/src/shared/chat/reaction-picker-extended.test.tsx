// @vitest-environment jsdom
import { cleanup, fireEvent, render } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage } from '@nodus/contracts';

import { useAuthStore } from '../auth-store.js';
import { ReactionPicker } from './reaction-picker.js';

/**
 * Тест расширенного набора анимированных реакций паритета с Bitrix24 (#1375):
 * все 18 новых эмодзи присутствуют в раскрытой сетке ReactionPicker,
 * имеют WebP-ассет из /reactions/* и корректно ограничены скроллом по высоте.
 */

const MSG: ChatMessage = {
  id: '22222222-2222-4222-8222-222222222222',
  conversationId: '11111111-1111-4111-8111-111111111111',
  seq: 1,
  clientMessageId: 'client-1',
  author: { id: 'me', displayName: 'Я', avatarUrl: null },
  text: 'тест',
  replyToId: null,
  reply: null,
  threadRootId: null,
  threadRepliesCount: 0,
  reactions: [],
  attachments: [],
  editedAt: null,
  deletedAt: null,
  pinned: false,
  forwardedFrom: null,
  readAt: null,
  readBy: [],
  urgent: false,
  mentionedUserIds: [],
  linkPreview: null,
  createdAt: '2026-09-27T09:00:00Z',
};

const ADDED_18 = [
  '💩',
  '👎',
  '😈',
  '💣',
  '😐',
  '❌',
  '💪',
  '🥺',
  '🥰',
  '🤡',
  '😳',
  '😕',
  '❓',
  '❗',
  '🤟',
  '🤒',
  '😜',
  '🥀',
] as const;

beforeEach(() => {
  useAuthStore.setState({
    user: { id: 'me', displayName: 'Я', email: 'me@nodus.by', permissions: [] },
  });
});

afterEach(() => {
  cleanup();
  useAuthStore.setState({ user: null });
});

describe('ReactionPicker — 18 новых реакций Google Noto (#1375)', () => {
  it('раскрытая сетка содержит все 18 новых эмодзи с WebP-ассетами и вертикальным скроллом', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container } = render(
      <QueryClientProvider client={client}>
        <ReactionPicker message={MSG} atEnd={false} />
      </QueryClientProvider>,
    );

    const trigger = container.querySelector('[data-slot="reaction-picker-trigger"]')!;
    fireEvent.mouseEnter(trigger);
    const more = await vi.waitFor(() => {
      const found = document.body.querySelector('button[aria-expanded="false"]');
      expect(found).not.toBeNull();
      return found as Element;
    });
    fireEvent.click(more);

    const grid = document.body.querySelector('.grid-cols-6');
    expect(grid?.className).toContain('max-h-[250px]');
    expect(grid?.className).toContain('overflow-y-auto');

    const buttons = Array.from(document.body.querySelectorAll('button'));
    for (const emoji of ADDED_18) {
      const btn = buttons.find((b) => b.getAttribute('aria-label') === emoji) ?? null;
      expect(btn).not.toBeNull();
      const img = btn?.querySelector('img');
      expect(img?.getAttribute('src')).toMatch(/^\/reactions\/.+\.webp$/);
    }
  });
});
