// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { TooltipProvider } from '@nodus/ui/components/tooltip';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage as ChatMessageDTO } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { ChatMessageItem } from './chat-message.js';
import {
  composerKeysForConversation,
  insertMentionIntoComposer,
  registerComposerInsert,
  unregisterComposerInsert,
} from './composer-insert-registry.js';

/**
 * Клик по имени автора пузыря вставляет упоминание в композер беседы/треда
 * через реестр вставки (#1560, канон Битрикс). Провайдеры — как в
 * chat-message.test.tsx: пузырь живёт в дереве с запросами ленты.
 */

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
const renderMessage = (node: React.ReactElement) =>
  render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>{node}</TooltipProvider>
    </QueryClientProvider>,
  );

const message = (overrides: Partial<ChatMessageDTO> = {}): ChatMessageDTO => ({
  id: 'm1',
  conversationId: 'conv-1',
  seq: 1,
  clientMessageId: 'client-1',
  author: { id: 'author-1', displayName: 'Анна Ночная', avatarUrl: null },
  text: 'текст сообщения',
  replyToId: null,
  reply: null,
  deletedAt: null,
  pinned: false,
  forwardedFrom: null,
  threadRootId: null,
  threadRepliesCount: 0,
  reactions: [],
  attachments: [],
  editedAt: null,
  readAt: null,
  readBy: [],
  urgent: false,
  mentionedUserIds: [],
  linkPreview: null,
  createdAt: '2026-09-24T09:00:00Z',
  ...overrides,
});

afterEach(cleanup);

describe('клик по имени автора — упоминание (#1560)', () => {
  it('вставляет упоминание в композер беседы (ключ conversation:id)', () => {
    const insertMention = vi.fn();
    const target = {
      captureSelection: vi.fn(),
      insertEntityLink: vi.fn(),
      insertMention,
    };
    registerComposerInsert('conversation:conv-1', target);
    renderMessage(
      <TooltipProvider>
        <ChatMessageItem message={message()} mine={false} showName />
      </TooltipProvider>,
    );
    fireEvent.click(
      screen.getByRole('button', { name: new RegExp(`^${ui.chat.mentionAuthorHint}`) }),
    );
    expect(insertMention).toHaveBeenCalledWith({ id: 'author-1', label: 'Анна Ночная' });
    unregisterComposerInsert('conversation:conv-1', target);
  });

  it('в треде приоритет у композера треда (ключ thread:root)', () => {
    const feedInsert = vi.fn();
    const threadInsert = vi.fn();
    const threadTarget = {
      captureSelection: vi.fn(),
      insertEntityLink: vi.fn(),
      insertMention: threadInsert,
    };
    const feedTarget = {
      captureSelection: vi.fn(),
      insertEntityLink: vi.fn(),
      insertMention: feedInsert,
    };
    const keys = composerKeysForConversation('conv-1', 'root-1');
    expect(keys).toEqual(['thread:root-1', 'conversation:conv-1', 'feed:conv-1']);
    registerComposerInsert('thread:root-1', threadTarget);
    registerComposerInsert('conversation:conv-1', feedTarget);
    expect(insertMentionIntoComposer('thread:root-1', { id: 'a', label: 'A' })).toBe(true);
    expect(threadInsert).toHaveBeenCalled();
    expect(feedInsert).not.toHaveBeenCalled();
    unregisterComposerInsert('thread:root-1', threadTarget);
    unregisterComposerInsert('conversation:conv-1', feedTarget);
  });

  it('без зарегистрированного композера клик безопасен (без исключений)', () => {
    renderMessage(
      <TooltipProvider>
        <ChatMessageItem message={message()} mine={false} showName />
      </TooltipProvider>,
    );
    expect(() =>
      fireEvent.click(
        screen.getByRole('button', { name: new RegExp(`^${ui.chat.mentionAuthorHint}`) }),
      ),
    ).not.toThrow();
    expect(insertMentionIntoComposer('conversation:conv-1', { id: 'a', label: 'A' })).toBe(false);
  });

  it('кнопка в треде уходит в композер треда, а не беседы (#1560)', () => {
    const feedInsert = vi.fn();
    const threadInsert = vi.fn();
    const threadTarget = {
      captureSelection: vi.fn(),
      insertEntityLink: vi.fn(),
      insertMention: threadInsert,
    };
    const feedTarget = {
      captureSelection: vi.fn(),
      insertEntityLink: vi.fn(),
      insertMention: feedInsert,
    };
    registerComposerInsert('thread:root-1', threadTarget);
    registerComposerInsert('conversation:conv-1', feedTarget);
    renderMessage(
      <TooltipProvider>
        <ChatMessageItem message={message({ threadRootId: 'root-1' })} mine={false} showName />
      </TooltipProvider>,
    );
    fireEvent.click(
      screen.getByRole('button', { name: new RegExp(`^${ui.chat.mentionAuthorHint}`) }),
    );
    expect(threadInsert).toHaveBeenCalledWith({ id: 'author-1', label: 'Анна Ночная' });
    expect(feedInsert).not.toHaveBeenCalled();
    unregisterComposerInsert('thread:root-1', threadTarget);
    unregisterComposerInsert('conversation:conv-1', feedTarget);
  });
});
