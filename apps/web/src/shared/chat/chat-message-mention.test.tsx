// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { TooltipProvider } from '@nodus/ui/components/tooltip';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage as ChatMessageDTO } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { ChatMessageItem } from './chat-message.js';
import { MentionTargetProvider } from './chat-message-author.js';
import { useJumpStore } from './jump-store.js';
import { PostCard } from './post-card.js';
import {
  registerComposerInsert,
  unregisterComposerInsert,
  type MentionInsertPayload,
} from './composer-insert-registry.js';

/**
 * Клик по имени автора пузыря/поста вставляет упоминание в композер ХОСТА
 * ЛЕНТЫ (#1560, канон Битрикс): целевой focusId приходит от хоста через
 * MentionTargetProvider (ревью #1656: угадывание по полям ChatMessage
 * исключено — корень треда, каналы, «Избранное»). Хост без провайдера —
 * имя некликабельно (ложный интерактив и утечка в чужой композер).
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

const makeTarget = (insertMention: (payload: MentionInsertPayload) => void) => ({
  captureSelection: vi.fn(),
  insertEntityLink: vi.fn(),
  insertMention,
});

const mentionButton = () =>
  screen.getByRole('button', { name: new RegExp(`^${ui.chat.mentionAuthorHint}`) });

afterEach(() => {
  cleanup();
  // Прыжки (цитата/пересылка) не перетекают между тестами.
  useJumpStore.setState({ target: null });
});

describe('клик по имени автора — упоминание через контекст хоста (#1560, ревью #1656)', () => {
  it('беседа: провайдер conversation:id → клик вставляет упоминание', () => {
    const insertMention = vi.fn();
    const target = makeTarget(insertMention);
    registerComposerInsert('conversation:conv-1', target);
    renderMessage(
      <TooltipProvider>
        <MentionTargetProvider focusId="conversation:conv-1">
          <ChatMessageItem message={message()} mine={false} showName />
        </MentionTargetProvider>
      </TooltipProvider>,
    );
    fireEvent.click(mentionButton());
    expect(insertMention).toHaveBeenCalledWith({ id: 'author-1', label: 'Анна Ночная' });
    unregisterComposerInsert('conversation:conv-1', target);
  });

  it('корень треда: провайдер thread:root (у корня threadRootId null — ревью #1656 п.2)', () => {
    const feedInsert = vi.fn();
    const threadInsert = vi.fn();
    const feedTarget = makeTarget(feedInsert);
    const threadTarget = makeTarget(threadInsert);
    registerComposerInsert('conversation:conv-1', feedTarget);
    registerComposerInsert('thread:root-1', threadTarget);
    renderMessage(
      <TooltipProvider>
        {/* Корневой пост треда: threadRootId null, тред = root.id (контракт). */}
        <MentionTargetProvider focusId="thread:root-1">
          <ChatMessageItem message={message()} mine={false} showName />
        </MentionTargetProvider>
      </TooltipProvider>,
    );
    fireEvent.click(mentionButton());
    expect(threadInsert).toHaveBeenCalledWith({ id: 'author-1', label: 'Анна Ночная' });
    expect(feedInsert).not.toHaveBeenCalled();
    unregisterComposerInsert('conversation:conv-1', feedTarget);
    unregisterComposerInsert('thread:root-1', threadTarget);
  });

  it('без провайдера (Избранное/окна-источники) — кнопки имени нет (ревью #1656 п.4)', () => {
    const insertMention = vi.fn();
    const target = makeTarget(insertMention);
    registerComposerInsert('conversation:conv-1', target);
    renderMessage(
      <TooltipProvider>
        <ChatMessageItem message={message()} mine={false} showName />
      </TooltipProvider>,
    );
    expect(
      screen.queryByRole('button', { name: new RegExp(`^${ui.chat.mentionAuthorHint}`) }),
    ).toBeNull();
    expect(screen.getByText('Анна Ночная')).toBeTruthy();
    expect(insertMention).not.toHaveBeenCalled();
    unregisterComposerInsert('conversation:conv-1', target);
  });

  it('провайдер с focusId=null (readOnly&&!canJoin беседы, !canPost канала) — кнопки нет (ТЗ #1656 п.6)', () => {
    // Хосты без права вставки передают ЯВНЫЙ null (conversation-pane.tsx,
    // channel-feed.tsx) — тот же код-путь, что и отсутствие провайдера.
    const insertMention = vi.fn();
    const target = makeTarget(insertMention);
    registerComposerInsert('conversation:conv-1', target);
    renderMessage(
      <TooltipProvider>
        <MentionTargetProvider focusId={null}>
          <ChatMessageItem message={message()} mine={false} showName />
        </MentionTargetProvider>
      </TooltipProvider>,
    );
    expect(
      screen.queryByRole('button', { name: new RegExp(`^${ui.chat.mentionAuthorHint}`) }),
    ).toBeNull();
    expect(insertMention).not.toHaveBeenCalled();
    unregisterComposerInsert('conversation:conv-1', target);
  });

  it('клик по цитате ответа исполняет переход к оригиналу (строка onClick ReplyHeader)', () => {
    const replyMessage = message({
      reply: {
        id: 'reply-1',
        author: { id: 'author-2', displayName: 'Борис Ночной', avatarUrl: null },
        text: 'оригинал',
        quoteText: null,
        deleted: false,
        obliterated: false,
        attachmentKind: null,
        stickerEmoji: null,
        stickerUrl: null,
        stickerMime: null,
        voiceDurationMs: null,
      } as ChatMessageDTO['reply'],
    });
    renderMessage(
      <TooltipProvider>
        <ChatMessageItem message={replyMessage} mine={false} showName />
      </TooltipProvider>,
    );
    const replyHeader = screen.getByText('оригинал').closest('button');
    expect(replyHeader).toBeTruthy();
    fireEvent.click(replyHeader!);
    // Прыжок реально запрошен: jump-store получил цель — оригинал цитаты.
    expect(useJumpStore.getState().target).toMatchObject({
      conversationId: 'conv-1',
      messageId: 'reply-1',
    });
  });

  it('канал: пост (PostCard) внутри провайдера feed:id → упоминание (ревью #1656 п.1)', () => {
    const insertMention = vi.fn();
    const target = makeTarget(insertMention);
    registerComposerInsert('feed:conv-9', target);
    renderMessage(
      <TooltipProvider>
        <MentionTargetProvider focusId="feed:conv-9">
          <PostCard
            message={message()}
            mine={false}
            atEnd={false}
            showName
            repliesCount={0}
            participants={[]}
            lastReplyAt={null}
            threadUnread={false}
            threadOpen={false}
            onToggleThread={vi.fn()}
            reactionsHidden
          />
        </MentionTargetProvider>
      </TooltipProvider>,
    );
    fireEvent.click(mentionButton());
    expect(insertMention).toHaveBeenCalledWith({ id: 'author-1', label: 'Анна Ночная' });
    unregisterComposerInsert('feed:conv-9', target);
  });

  it('медиа-пузырь: имя автора кликабельно (ревью #1656 п.3)', () => {
    const insertMention = vi.fn();
    const target = makeTarget(insertMention);
    registerComposerInsert('conversation:conv-1', target);
    const media = message({
      text: '',
      attachments: [
        {
          id: 'att-1',
          fileId: '00000000-0000-4000-8000-000000000001',
          kind: 'image',
          name: 'кадр.png',
          mime: 'image/png',
          size: 1000,
          url: '/api/v1/files/00000000-0000-4000-8000-000000000001/content',
          width: 800,
          height: 600,
        } as ChatMessageDTO['attachments'][number],
      ],
    });
    renderMessage(
      <TooltipProvider>
        <MentionTargetProvider focusId="conversation:conv-1">
          <ChatMessageItem message={media} mine={false} showName />
        </MentionTargetProvider>
      </TooltipProvider>,
    );
    fireEvent.click(mentionButton());
    expect(insertMention).toHaveBeenCalledWith({ id: 'author-1', label: 'Анна Ночная' });
    unregisterComposerInsert('conversation:conv-1', target);
  });
});
