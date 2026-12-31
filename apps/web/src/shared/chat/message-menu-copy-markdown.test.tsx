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

/** Копирование markdown-сообщений через MessageMenu (#1699):
 *  чистый текст и безопасный HTML без сырой разметки и экранирующих слэшей,
 *  сохранение MentionChip и откат на writeText при отсутствии ClipboardItem. */
const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

const markdownMsg = (text: string): ChatMessage => ({
  id: 'm1',
  conversationId: 'conv-1',
  seq: 1,
  clientMessageId: 'client-1',
  author: { id: 'u1', displayName: 'Иван', avatarUrl: null },
  text,
  textFormat: 'markdown',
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

/** Надёжно читает содержимое Blob в jsdom/Node. */
async function readBlobText(blob: Blob): Promise<string> {
  return typeof blob.text === 'function' ? blob.text() : new Response(blob).text();
}

function stubClipboardItem(writeText: ReturnType<typeof vi.fn>) {
  const write = vi.fn(async () => undefined);
  const items: Array<{ data: Record<string, Blob> }> = [];
  class FakeClipboardItem {
    data: Record<string, Blob>;
    constructor(data: Record<string, Blob>) {
      this.data = data;
      items.push(this);
    }
  }
  vi.stubGlobal('ClipboardItem', FakeClipboardItem);
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { write, writeText },
  });
  return { write, items };
}

function renderMarkdownMenu(text: string, content: React.ReactNode) {
  return render(
    <QueryClientProvider client={queryClient}>
      <MessageMenu
        message={markdownMsg(text)}
        mine={false}
        conversationId="conv-1"
        scope="conversation:conv-1"
      >
        <span data-slot="bubble-content">
          <span data-slot="message-text">{content}</span>
        </span>
      </MessageMenu>
    </QueryClientProvider>,
  );
}

describe('MessageMenu: копирование markdown-сообщений (#1699)', () => {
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

  it('без выделения копирует чистый текст и HTML без ** и \\', async () => {
    const { write, items } = stubClipboardItem(writeText);
    const { container } = renderMarkdownMenu(
      '**Срочно**: \\- 150 мм',
      <p>
        <strong>Срочно</strong>: - 150 мм
      </p>,
    );
    window.getSelection()?.removeAllRanges();
    const textEl = container.querySelector('[data-slot="message-text"]')!;

    fireEvent.contextMenu(textEl, { button: 2, clientX: 10, clientY: 10 });
    fireEvent.click(await screen.findByRole('menuitem', { name: ui.chat.menu.copy }));

    await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    expect(writeText).not.toHaveBeenCalled();
    expect(await readBlobText(items[0]!.data['text/plain']!)).toBe('Срочно: - 150 мм');
    expect(await readBlobText(items[0]!.data['text/html']!)).toBe(
      '<div data-nodus-rich="1"><p><strong>Срочно</strong>: - 150 мм</p></div>',
    );
  });

  it('сохраняет имя MentionChip в text/html и text/plain', async () => {
    const { write, items } = stubClipboardItem(writeText);
    const { container } = renderMarkdownMenu(
      'Привет, @[Иван](user:all) 2\\*3',
      <p>
        Привет,{' '}
        <button type="button" data-slot="mention-chip">
          @Иван
        </button>{' '}
        2*3
      </p>,
    );
    window.getSelection()?.removeAllRanges();
    const textEl = container.querySelector('[data-slot="message-text"]')!;

    fireEvent.contextMenu(textEl, { button: 2, clientX: 10, clientY: 10 });
    fireEvent.click(await screen.findByRole('menuitem', { name: ui.chat.menu.copy }));

    await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    expect(await readBlobText(items[0]!.data['text/plain']!)).toContain('@Иван');
    const copiedHtml = await readBlobText(items[0]!.data['text/html']!);
    expect(copiedHtml).toContain('@Иван');
    expect(copiedHtml).not.toContain('<span>');
  });

  it('для выделенного фрагмента копирует чистый текст и HTML фрагмента', async () => {
    const { write, items } = stubClipboardItem(writeText);
    const { container } = renderMarkdownMenu(
      '**Срочно проверить** детали',
      <p>
        <strong>Срочно проверить</strong> детали
      </p>,
    );
    const strong = container.querySelector('strong')!;
    const range = document.createRange();
    range.setStart(strong.firstChild!, 0);
    range.setEnd(strong.firstChild!, 6);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);

    fireEvent.contextMenu(strong, { button: 2, clientX: 10, clientY: 10 });
    fireEvent.click(await screen.findByRole('menuitem', { name: ui.chat.menu.copy }));

    await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    expect(await readBlobText(items[0]!.data['text/plain']!)).toBe('Срочно');
    expect(await readBlobText(items[0]!.data['text/html']!)).toBe(
      '<span data-nodus-rich="1"><strong>Срочно</strong></span>',
    );
  });

  it('при отсутствии ClipboardItem откатывается на writeText с чистым текстом без ** и \\', async () => {
    vi.stubGlobal('ClipboardItem', undefined);
    const { container } = renderMarkdownMenu(
      '**Срочно**: \\- 150 мм, 2\\*3, 1\\. пункт',
      <p>
        <strong>Срочно</strong>: - 150 мм, 2*3, 1. пункт
      </p>,
    );
    window.getSelection()?.removeAllRanges();
    const textEl = container.querySelector('[data-slot="message-text"]')!;

    fireEvent.contextMenu(textEl, { button: 2, clientX: 10, clientY: 10 });
    fireEvent.click(await screen.findByRole('menuitem', { name: ui.chat.menu.copy }));

    await waitFor(() => expect(writeText).toHaveBeenCalledWith('Срочно: - 150 мм, 2*3, 1. пункт'));
  });
});
