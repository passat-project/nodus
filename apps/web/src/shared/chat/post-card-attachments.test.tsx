// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { TooltipProvider } from '@nodus/ui/components/tooltip';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage } from '@nodus/contracts';

import { PostCard } from './post-card.js';

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
const renderCard = (node: React.ReactElement) =>
  render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>{node}</TooltipProvider>
    </QueryClientProvider>,
  );

const makeMessage = (overrides: Partial<ChatMessage> = {}): ChatMessage => ({
  id: 'p1',
  conversationId: 'conv-1',
  seq: 1,
  clientMessageId: 'client-1',
  author: { id: 'a', displayName: 'Иван Петров', avatarUrl: null },
  text: 'текст поста',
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
  createdAt: '2026-09-30T09:00:00Z',
  ...overrides,
});

const baseProps = {
  mine: false,
  atEnd: false,
  showName: true,
  repliesCount: 0,
  participants: [],
  lastReplyAt: null,
  threadUnread: false,
  reactionsHidden: true,
  threadOpen: false,
  onToggleThread: vi.fn(),
};

afterEach(cleanup);

describe('PostCard — чипы файлов и презентации (#1649)', () => {
  it('не фиксирует ширину обёртки вложений жёстким CARD_LIST_W, держит min-w-full на посте, иконку презентации и hover-кнопку скачивания', () => {
    const pptx = {
      id: 'f-pptx',
      fileId: '00000000-0000-4000-8000-000000000099',
      name: 'ТРАДИЦИОННЫЕ ЦЕННОСТИ БЕЛОРУСОВ.pptx',
      size: 2_200_000,
      mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      kind: 'file' as const,
      url: '/api/v1/files/x/content',
      thumbnailUrl: null,
      previewKind: 'office' as const,
      pdfUrl: null,
      width: null,
      height: null,
    };
    const { container } = renderCard(
      <PostCard
        {...baseProps}
        message={makeMessage({
          attachments: [pptx],
          text: 'Длинный текст объявления, который расширяет пост канала.',
        })}
      />,
    );
    const card = container.querySelector('[data-slot="post-surface"]') as HTMLElement;
    expect(card.style.width).toBe('');
    expect(card.className).toContain('min-w-full');

    const chip = container.querySelector('[data-slot="attachment"]') as HTMLElement;
    expect(chip.className).toContain('w-fit');
    expect(chip.className).toContain('max-w-full');
    expect(chip.className).toContain('flex-nowrap');
    expect(chip.parentElement?.className).toContain('w-0');
    expect(chip.parentElement?.className).toContain('min-w-full');

    const wrap = chip.parentElement?.parentElement as HTMLElement;
    expect(wrap.style.width).toBe('');

    const icon = chip.querySelector('svg');
    expect(icon?.getAttribute('class') ?? '').toContain('text-file-slide');

    const actions = chip.querySelector('[data-slot="attachment-actions"]') as HTMLElement;
    expect(actions.className).toContain('opacity-0');
    expect(actions.className).toContain('group-hover/attachment:opacity-100');
  });
});
