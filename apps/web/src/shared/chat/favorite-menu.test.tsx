// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FavoriteCard } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

vi.mock('../api-client.js', () => ({
  api: vi.fn(),
}));

import { FavoriteMenu } from './favorite-menu.js';
import { useForwardDialog } from './dialog-stores.js';
import { useSelectionStore } from './selection-store.js';

/** #237: окно-источник «Избранного» — выбор и Telegram-набор батч-команд
 *  у карточек: пересылка ОРИГИНАЛОВ из беседы-источника, батч «снять
 *  звёзды», копирование, отмена. Витрина (без scope) — прежнее меню без
 *  селекта. */
const card = (overrides: Partial<FavoriteCard> = {}): FavoriteCard => ({
  messageId: 'orig-1',
  conversationId: 'src-conv',
  conversationTitle: 'Беседа-источник',
  conversationType: 'group',
  threadRootId: null,
  author: { id: 'u1', displayName: 'Анна', avatarUrl: null },
  text: 'сообщение-оригинал',
  attachments: [],
  editedAt: null,
  deletedAt: null,
  urgent: false,
  obliterated: false,
  createdAt: '2026-10-07T09:00:00.000Z',
  labels: [],
  favoritedAt: '2026-10-07T09:00:00.000Z',
  ...overrides,
});

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

function renderMenu(props: { scope?: string; selectionActive?: boolean }) {
  return render(
    <QueryClientProvider client={queryClient}>
      <FavoriteMenu card={card()} scope={props.scope} selectionActive={props.selectionActive}>
        <span data-slot="bubble-content">пузырь</span>
      </FavoriteMenu>
    </QueryClientProvider>,
  );
}

function openMenu() {
  const bubble = screen.getByText('пузырь');
  fireEvent.contextMenu(bubble, { button: 2, clientX: 10, clientY: 10 });
  return screen.findByRole('menuitem', { name: ui.chat.showInChat });
}

afterEach(() => {
  cleanup();
  queryClient.clear();
  useSelectionStore.getState().exit();
  useForwardDialog.getState().close();
});

describe('FavoriteMenu: окно-источник «Избранного» (#237)', () => {
  it('витрина (без scope): «Выбрать» нет — прежнее меню', async () => {
    renderMenu({});
    await openMenu();
    expect(screen.queryByRole('menuitem', { name: ui.chat.menu.select })).toBeNull();
    expect(screen.getByRole('menuitem', { name: ui.chat.unfavorite })).toBeTruthy();
  });

  it('окно-источник: «Выбрать» появляется', async () => {
    renderMenu({ scope: 'notes-source:src-conv' });
    await openMenu();
    expect(screen.getByRole('menuitem', { name: ui.chat.menu.select })).toBeTruthy();
  });

  // Исход после анимации; механизм явного закрытия закреплён
  // menu-close.test.ts и wiring-проверкой в message-menu.test.tsx.
  it('окно-источник: «Выбрать» закрывает меню и включает селект после анимации (#273)', async () => {
    renderMenu({ scope: 'notes-source:src-conv' });
    await openMenu();

    fireEvent.click(screen.getByRole('menuitem', { name: ui.chat.menu.select }));

    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    await waitFor(() => {
      expect(useSelectionStore.getState().scope).toBe('notes-source:src-conv');
      expect(useSelectionStore.getState().ids).toEqual(['orig-1']);
    });
  });

  it('режим селекта: батч-набор; пересылка — оригиналы из беседы-источника', async () => {
    useSelectionStore.getState().enter('notes-source:src-conv', 'orig-1');
    useSelectionStore.getState().toggle('notes-source:src-conv', 'orig-2', false);
    renderMenu({ scope: 'notes-source:src-conv', selectionActive: true });

    const bubble = screen.getByText('пузырь');
    fireEvent.contextMenu(bubble, { button: 2, clientX: 10, clientY: 10 });
    await screen.findByRole('menuitem', { name: ui.chat.forwardSelected });

    // Одиночных команд нет — только батч-набор.
    expect(screen.queryByRole('menuitem', { name: ui.chat.showInChat })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: ui.chat.unfavorite })).toBeNull();
    expect(screen.getByRole('menuitem', { name: ui.chat.unfavoriteSelected })).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: ui.chat.copySelected })).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: ui.chat.clearSelection })).toBeTruthy();

    fireEvent.click(screen.getByRole('menuitem', { name: ui.chat.forwardSelected }));
    await waitFor(() => {
      expect(useForwardDialog.getState().request).toEqual({
        sourceConversationId: 'src-conv',
        messageIds: ['orig-1', 'orig-2'],
      });
    });
  });

  it('батч «убрать из избранного»: мутация на каждый id + выход из селекта', async () => {
    useSelectionStore.getState().enter('notes-source:src-conv', 'orig-1');
    renderMenu({ scope: 'notes-source:src-conv', selectionActive: true });

    const bubble = screen.getByText('пузырь');
    fireEvent.contextMenu(bubble, { button: 2, clientX: 10, clientY: 10 });
    fireEvent.click(await screen.findByRole('menuitem', { name: ui.chat.unfavoriteSelected }));

    const { api } = await import('../api-client.js');
    await waitFor(() => {
      const calls = vi
        .mocked(api)
        .mock.calls.filter(([url]) => String(url) === '/chat/favorites/orig-1');
      expect(calls).toHaveLength(1);
    });
    expect(useSelectionStore.getState().scope).toBeNull();
  });
});

describe('FavoriteMenu: копирование выделенной части карточки (#1697)', () => {
  afterEach(() => {
    window.getSelection()?.removeAllRanges();
  });

  it('копирует только выделенный фрагмент карточки, а без выделения — весь текст', async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });

    const { container } = render(
      <QueryClientProvider client={queryClient}>
        <FavoriteMenu card={card({ text: 'первая часть вторая часть' })}>
          <span data-slot="bubble-content">
            <span data-slot="message-text">первая часть вторая часть</span>
          </span>
        </FavoriteMenu>
      </QueryClientProvider>,
    );

    const textEl = container.querySelector('[data-slot="message-text"]')!;
    const range = document.createRange();
    range.setStart(textEl.firstChild!, 13);
    range.setEnd(textEl.firstChild!, 25);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);

    fireEvent.contextMenu(textEl, { button: 2, clientX: 10, clientY: 10 });
    fireEvent.click(await screen.findByRole('menuitem', { name: ui.chat.menu.copy }));
    await waitFor(() => expect(writeText).toHaveBeenLastCalledWith('вторая часть'));

    selection.removeAllRanges();
    fireEvent.contextMenu(textEl, { button: 2, clientX: 10, clientY: 10 });
    fireEvent.click(await screen.findByRole('menuitem', { name: ui.chat.menu.copy }));
    await waitFor(() => expect(writeText).toHaveBeenLastCalledWith('первая часть вторая часть'));
  });

  it('для markdown-карточки копирует чистый текст и безопасный HTML без ** и \\ (#1699)', async () => {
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
      value: { write, writeText: vi.fn(async () => undefined) },
    });
    try {
      const { container } = render(
        <QueryClientProvider client={queryClient}>
          <FavoriteMenu card={card({ text: '**Важно**: \\- 150 мм', textFormat: 'markdown' })}>
            <span data-slot="bubble-content">
              <span data-slot="message-text">
                <p>
                  <strong>Важно</strong>: - 150 мм
                </p>
              </span>
            </span>
          </FavoriteMenu>
        </QueryClientProvider>,
      );

      const textEl = container.querySelector('[data-slot="message-text"]')!;
      window.getSelection()?.removeAllRanges();
      fireEvent.contextMenu(textEl, { button: 2, clientX: 10, clientY: 10 });
      fireEvent.click(await screen.findByRole('menuitem', { name: ui.chat.menu.copy }));

      await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
      const readBlob = (blob: Blob) =>
        typeof blob.text === 'function' ? blob.text() : new Response(blob).text();
      expect(await readBlob(items[0]!.data['text/plain']!)).toBe('Важно: - 150 мм');
      expect(await readBlob(items[0]!.data['text/html']!)).toBe(
        '<div data-nodus-rich="1"><p><strong>Важно</strong>: - 150 мм</p></div>',
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
