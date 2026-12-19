// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

vi.mock('../api-client.js', () => ({
  api: vi.fn(async () => ({ items: [], nextCursor: null, lastSeq: 0 })),
}));

import { MessageMenu } from './message-menu.js';

/** Копирование выделенной части сообщения через ПКМ → «Копировать» (#1697):
 *  при несвёрнутом выделении в буфер уходит только выделенный фрагмент
 *  (с обрезкой до текста сообщения при заезде на автора/файл, и сам выделенный
 *  текст при выделении вне основного текста); без выделения — весь текст. */
const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

const msg = (text: string): ChatMessage => ({
  id: 'm1',
  conversationId: 'conv-1',
  seq: 1,
  clientMessageId: 'client-1',
  author: { id: 'u1', displayName: 'Иван', avatarUrl: null },
  text,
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
  createdAt: '2026-12-19T10:00:00.000Z',
});

function renderTextMessage(text = 'первая часть вторая часть') {
  return render(
    <QueryClientProvider client={queryClient}>
      <MessageMenu
        message={msg(text)}
        mine={false}
        conversationId="conv-1"
        scope="conversation:conv-1"
      >
        <span data-slot="bubble-content">
          <span data-slot="author">Иван</span>
          <span data-slot="message-text">{text}</span>
          <span data-slot="attachment-file">файл.pdf</span>
        </span>
      </MessageMenu>
    </QueryClientProvider>,
  );
}

function selectSlice(el: Element, start: number, end: number) {
  const range = document.createRange();
  range.setStart(el.firstChild!, start);
  range.setEnd(el.firstChild!, end);
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
}

describe('MessageMenu: копирование выделенной части сообщения (#1697)', () => {
  const writeText = vi.fn(async () => undefined);

  beforeEach(() => {
    writeText.mockClear();
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
  });

  afterEach(() => {
    window.getSelection()?.removeAllRanges();
    vi.unstubAllGlobals();
    cleanup();
    queryClient.clear();
  });

  it('копирует только выделенный фрагмент текста сообщения', async () => {
    const { container } = renderTextMessage();
    const textEl = container.querySelector('[data-slot="message-text"]')!;
    selectSlice(textEl, 13, 25);

    fireEvent.contextMenu(textEl, { button: 2, clientX: 10, clientY: 10 });
    fireEvent.click(await screen.findByRole('menuitem', { name: ui.chat.menu.copy }));

    await waitFor(() => expect(writeText).toHaveBeenCalledWith('вторая часть'));
  });

  it('без выделения копирует весь текст сообщения', async () => {
    const { container } = renderTextMessage('весь текст целиком');
    const textEl = container.querySelector('[data-slot="message-text"]')!;
    window.getSelection()?.removeAllRanges();

    fireEvent.contextMenu(textEl, { button: 2, clientX: 10, clientY: 10 });
    fireEvent.click(await screen.findByRole('menuitem', { name: ui.chat.menu.copy }));

    await waitFor(() => expect(writeText).toHaveBeenCalledWith('весь текст целиком'));
  });

  it('при заезде выделения с имени автора копирует только часть текста сообщения', async () => {
    const { container } = renderTextMessage('привет мир');
    const authorEl = container.querySelector('[data-slot="author"]')!;
    const textEl = container.querySelector('[data-slot="message-text"]')!;
    const range = document.createRange();
    range.setStart(authorEl.firstChild!, 0);
    range.setEnd(textEl.firstChild!, 6);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);

    fireEvent.contextMenu(textEl, { button: 2, clientX: 10, clientY: 10 });
    fireEvent.click(await screen.findByRole('menuitem', { name: ui.chat.menu.copy }));

    await waitFor(() => expect(writeText).toHaveBeenCalledWith('привет'));
  });

  it('при выделении только имени файла копирует имя файла, а не всё сообщение', async () => {
    const { container } = renderTextMessage('сопроводительный текст');
    const fileEl = container.querySelector('[data-slot="attachment-file"]')!;
    selectSlice(fileEl, 0, 8);

    fireEvent.contextMenu(fileEl, { button: 2, clientX: 10, clientY: 10 });
    fireEvent.click(await screen.findByRole('menuitem', { name: ui.chat.menu.copy }));

    await waitFor(() => expect(writeText).toHaveBeenCalledWith('файл.pdf'));
  });

  it('после снятия выделения повторное открытие меню копирует всё сообщение', async () => {
    const { container } = renderTextMessage('первое слово второе слово');
    const textEl = container.querySelector('[data-slot="message-text"]')!;
    selectSlice(textEl, 0, 6);

    fireEvent.contextMenu(textEl, { button: 2, clientX: 10, clientY: 10 });
    fireEvent.click(await screen.findByRole('menuitem', { name: ui.chat.menu.copy }));
    await waitFor(() => expect(writeText).toHaveBeenLastCalledWith('первое'));

    window.getSelection()?.removeAllRanges();
    fireEvent.contextMenu(textEl, { button: 2, clientX: 10, clientY: 10 });
    fireEvent.click(await screen.findByRole('menuitem', { name: ui.chat.menu.copy }));
    await waitFor(() => expect(writeText).toHaveBeenLastCalledWith('первое слово второе слово'));
  });

  it('не копирует выделение из другого сообщения — копирует текст целевого', async () => {
    const { container } = renderTextMessage('текст целевого сообщения');
    const textEl = container.querySelector('[data-slot="message-text"]')!;
    const other = document.createElement('div');
    other.textContent = 'чужое выделение';
    document.body.appendChild(other);
    try {
      const range = document.createRange();
      range.selectNodeContents(other);
      const selection = window.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);

      fireEvent.contextMenu(textEl, { button: 2, clientX: 10, clientY: 10 });
      fireEvent.click(await screen.findByRole('menuitem', { name: ui.chat.menu.copy }));

      await waitFor(() => expect(writeText).toHaveBeenCalledWith('текст целевого сообщения'));
    } finally {
      other.remove();
    }
  });
});
