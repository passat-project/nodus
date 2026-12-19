// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ui, type FavoriteCard, type MessageAttachment } from '@nodus/contracts';

const h = vi.hoisted(() => ({
  removeMutate: vi.fn(),
  updateMutate: vi.fn(),
}));

vi.mock('./favorites-api.js', () => ({
  useRemoveFavorite: () => ({ mutate: h.removeMutate, isPending: false }),
  useUpdateFavorite: () => ({ mutate: h.updateMutate, isPending: false }),
}));

import { ChatFavoriteCardRow } from './chat-favorite-card-row.js';

function makeAttachment(
  overrides: Partial<MessageAttachment> & { kind: MessageAttachment['kind'] },
): MessageAttachment {
  return {
    id: 'att-1',
    fileId: 'f-1',
    name: 'plan.pdf',
    mime: 'application/pdf',
    size: 1024,
    url: 'https://example.com/plan.pdf',
    thumbnailUrl: null,
    previewKind: 'pdf',
    pdfUrl: null,
    width: null,
    height: null,
    ...overrides,
  };
}

function makeCard(overrides: Partial<FavoriteCard> = {}): FavoriteCard {
  return {
    messageId: 'm-1',
    conversationId: 'c-1',
    conversationTitle: 'Рабочий чат',
    conversationType: 'group',
    threadRootId: null,
    author: { id: 'u-1', displayName: 'Петрова Анна Сергеевна', avatarUrl: null },
    text: '**Важно**: согласовали лимит',
    textFormat: 'markdown',
    attachments: [],
    editedAt: null,
    deletedAt: null,
    urgent: true,
    obliterated: false,
    createdAt: '2026-12-18T12:00:00.000Z',
    labels: [],
    favoritedAt: '2026-12-18T12:05:00.000Z',
    ...overrides,
  };
}

beforeEach(() => {
  h.removeMutate.mockClear();
  h.updateMutate.mockClear();
});

afterEach(cleanup);

describe('ChatFavoriteCardRow (#1691)', () => {
  it.each([
    ['image' as const, 'Картинка +1'],
    ['video' as const, 'Видео +1'],
    ['voice' as const, 'Голосовое сообщение +1'],
    ['sticker' as const, 'Стикер +1'],
    ['file' as const, 'plan.pdf +1'],
  ])('показывает компактную сводку вложений типа %s', (kind, expected) => {
    render(
      <ChatFavoriteCardRow
        card={makeCard({
          text: '',
          attachments: [makeAttachment({ kind }), makeAttachment({ kind, id: 'att-2' })],
        })}
        labels={[]}
        onJump={vi.fn()}
      />,
    );
    expect(screen.getByText(expected)).toBeTruthy();
  });

  it('открывает поповер меток, раскрывает полный список и переключает метку', () => {
    render(<ChatFavoriteCardRow card={makeCard()} labels={[]} onJump={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: /^Метки$/ }));
    fireEvent.click(screen.getByRole('button', { name: ui.chat.moreReactions }));
    fireEvent.click(screen.getByRole('button', { name: '⚡' }));

    expect(h.updateMutate).toHaveBeenCalledWith({
      messageId: 'm-1',
      body: { labels: ['⚡'] },
    });
  });

  it('снимает активную метку в поповере и чистит markdown в превью', () => {
    render(<ChatFavoriteCardRow card={makeCard()} labels={['⭐']} onJump={vi.fn()} />);

    expect(screen.getByText(/согласовали лимит/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^Метки$/ }));
    fireEvent.click(screen.getByRole('button', { name: '⭐' }));

    expect(h.updateMutate).toHaveBeenCalledWith({
      messageId: 'm-1',
      body: { labels: [] },
    });
  });
});
