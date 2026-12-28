// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { TooltipProvider } from '@nodus/ui/components/tooltip';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage, Paginated } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { useAuthStore } from '../auth-store.js';
import { api } from '../api-client.js';
import { chatKeys } from './chat-keys.js';
import { ThreadPane } from './thread-pane.js';

vi.mock('../api-client.js', () => ({ api: vi.fn() }));

// jsdom без раскладки: ResizeObserver нужен композеру (авторост поля).
class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}
vi.stubGlobal('ResizeObserver', ResizeObserverStub);

/**
 * Окно треда канала (#1021, #1061): бар «Обсуждение N» на тонe рамы — обои
 * чата только ниже бара; в side-варианте справа крестик «Закрыть» у края
 * колонки, в drill — только «К ленте»; корень + ответы рендерятся общей лентой.
 */

const CONV = '11111111-1111-4111-8111-111111111111';
const ROOT = '22222222-2222-4222-8222-222222222222';

const msg = (id: string, seq: number, text: string): ChatMessage => ({
  id,
  conversationId: CONV,
  seq,
  clientMessageId: id,
  author: { id: 'u1', displayName: 'Автор Поста', avatarUrl: null },
  text,
  replyToId: null,
  reply: null,
  threadRootId: id === ROOT ? null : ROOT,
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
  createdAt: '2026-11-24T10:00:00Z',
});

const page: Paginated<ChatMessage> = {
  items: [
    msg(ROOT, 1, 'корневой пост канала'),
    msg('r1', 2, 'первый ответ в обсуждении'),
    msg('r2', 3, 'второй ответ в обсуждении'),
  ],
  nextCursor: null,
};

beforeEach(() => {
  vi.mocked(api).mockReset();
  vi.mocked(api).mockImplementation(async (path: unknown) => {
    const url = String(path);
    if (url.includes('/threads/state')) return { items: [], nextCursor: null };
    return page;
  });
  useAuthStore.setState({
    status: 'authenticated',
    accessToken: 'test',
    user: {
      id: 'me-1',
      email: 'me@nodus.by',
      displayName: 'Я Сам',
      permissions: [],
    },
  });
});

afterEach(cleanup);

function renderPane(
  variant: 'drill' | 'side' = 'side',
  onClose = vi.fn(),
  data: Paginated<ChatMessage> = page,
) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(chatKeys.thread(CONV, ROOT), data);
  client.setQueryData(chatKeys.threadStates(CONV), { items: [], nextCursor: null });
  return render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <ThreadPane
          conversationId={CONV}
          threadRootId={ROOT}
          variant={variant}
          barClass="h-14"
          onClose={onClose}
        />
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

describe('ThreadPane — окно обсуждения (#1021, #1061)', () => {
  it('side: бар «Обсуждение 2» и крестик «Закрыть» у правого края; клик закрывает', () => {
    const onClose = vi.fn();
    renderPane('side', onClose);
    expect(screen.getByText('Обсуждение')).toBeTruthy();
    expect(screen.getByText('2')).toBeTruthy();
    // Выход из треда виден всегда, даже если полоса поста ушла из вида.
    const close = screen.getByRole('button', { name: ui.common.close });
    expect(close.getAttribute('title')).toBe(ui.common.close);
    fireEvent.click(close);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('корневой пост и ответы рендерятся общей лентой (серии ответов)', () => {
    renderPane();
    expect(screen.getByText('корневой пост канала')).toBeTruthy();
    expect(screen.getByText('первый ответ в обсуждении')).toBeTruthy();
    expect(screen.getByText('второй ответ в обсуждении')).toBeTruthy();
    // «Следить» — на месте рядом с крестиком.
    expect(screen.getByRole('button', { name: ui.chat.watchThread })).toBeTruthy();
  });

  it('drill-вариант: только «К ленте», крестика нет', () => {
    renderPane('drill');
    expect(screen.getByRole('button', { name: ui.chat.backToFeed })).toBeTruthy();
    expect(screen.queryByRole('button', { name: ui.common.close })).toBeNull();
  });

  // Рендер 100 полных MessageRow в jsdom под v8-coverage при полной параллельной нагрузке выходит за дефолтные 15 с (#1969).
  it(
    'ответы одного автора — части ограниченной высоты, а не один блок на весь тред (#1134)',
    { timeout: 30_000 },
    () => {
      // 100 ответов одного автора: части 32 + 32 + 36 (message-run-parts.ts).
      const replies = Array.from({ length: 100 }, (_, i) =>
        msg(`r${i + 1}`, i + 2, `ответ №${i + 1}`),
      );
      renderPane('side', vi.fn(), {
        items: [msg(ROOT, 1, 'корневой пост канала'), ...replies],
        nextCursor: null,
      });
      expect(screen.getByText('корневой пост канала')).toBeTruthy();

      const blocks = [...document.querySelectorAll<HTMLElement>('[data-feed-block]')];
      const keys = blocks.map((block) => block.getAttribute('data-feed-block') ?? '');
      // Корень — первый блок, далее части серии ответов по порядку (стабильные ключи #1525).
      expect(keys[0]).toBe(`root:u1:${ROOT}`);
      expect(keys.slice(1)).toEqual(['u1:r1', 'u1:r33', 'u1:r65'].slice(0, keys.length - 1));
      expect(keys.length).toBeGreaterThan(2);
      const replyBlocks = blocks.slice(1);
      replyBlocks.forEach((block, index) => {
        const rows = [...block.querySelectorAll('[data-message-id]')].map((row) =>
          row.getAttribute('data-message-id'),
        );
        // У строки два носителя data-message-id (обёртка и MessageRow).
        expect(rows.length).toBeGreaterThan(0);
        expect(rows.length).toBeLessThanOrEqual((32 + 8 - 1) * 2);
        expect(rows[0]).toBe(['r1', 'r33', 'r65'][index]);
      });
      // Все части серии ответов разделяют ОДИН нативный sticky-аватар.
      const group = document.querySelector('[data-feed-series="u1:r1"]');
      expect(group).not.toBeNull();
      expect(group?.querySelectorAll('[data-slot="message-run-avatar"]')).toHaveLength(1);
      // Имя автора — у корня и у ПЕРВОГО ответа серии, не у каждой части.
      const names = [...document.querySelectorAll('[data-feed-block] *')].filter(
        (el) => el.children.length === 0 && el.textContent === 'Автор Поста',
      );
      expect(names).toHaveLength(2);
      expect(names[1]!.closest('[data-feed-block]')?.getAttribute('data-feed-block')).toBe('u1:r1');
    },
  );
});
