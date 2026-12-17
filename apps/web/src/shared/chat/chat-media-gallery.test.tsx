// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConversationGalleryPage, GalleryMediaItem } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { ChatMediaLightboxHost } from './chat-media-lightbox-host.js';
import { useForwardDialog } from './dialog-stores.js';
import { useJumpStore } from './jump-store.js';
import { notifyGalleryMessageDeleted, useMediaLightboxStore } from './media-lightbox-store.js';

// Хук закрытия при уходе из раздела (#1544) читает useRouterState —
// канон тестов: мок роутера с управляемым pathname (canon mobile-bottom-nav).
let mockPathname = '/chat';

vi.mock('@tanstack/react-router', () => ({
  useRouterState: ({ select }: { select: (s: { location: { pathname: string } }) => string }) =>
    select({ location: { pathname: mockPathname } }),
}));

/**
 * Сквозная медиа-галерея чата (#1465, модель Telegram):
 * - мгновенное открытие на локальном кадре + догрузка окна `around` и краёв `older`/`newer`;
 * - фото + видео подряд по `←`/`→`, у видео перемотка `J`/`L` (±10 с) без конфликта со стрелками;
 * - без счётчика `N / M`, тонкие шевроны видны только по движению мыши;
 * - нижняя панель (автор, дата, подпись) и меню «⋯» (Перейти к сообщению, Переслать, Сохранить);
 * - живая реакция на удаление сообщения по WebSocket.
 */

const fetchGalleryMock = vi.fn();
vi.mock('./gallery-api.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./gallery-api.js')>();
  return {
    ...actual,
    fetchConversationGallery: (...args: unknown[]) => fetchGalleryMock(...args),
  };
});

function makeItem(
  id: string,
  seq: number,
  mediaKind: 'image' | 'video' = 'image',
  overrides: Partial<GalleryMediaItem> = {},
): GalleryMediaItem {
  return {
    id,
    mediaKind,
    messageId: `msg-${seq}`,
    conversationId: 'conv-1',
    threadRootId: null,
    seq,
    sortOrder: 0,
    author: { id: 'user-1', displayName: 'Анна Соколова', avatarUrl: null },
    createdAt: '2026-12-12T10:30:00.000Z',
    caption: `Подпись ${seq}`,
    textFormat: 'plain',
    attachment: {
      id,
      fileId: `file-${id}`,
      name: mediaKind === 'image' ? `photo-${seq}.jpg` : `clip-${seq}.mp4`,
      size: 2048,
      mime: mediaKind === 'image' ? 'image/jpeg' : 'video/mp4',
      kind: mediaKind,
      url: `/api/v1/files/${id}`,
      thumbnailUrl: `/api/v1/files/${id}-thumb`,
      previewKind: mediaKind,
      pdfUrl: null,
      width: 1200,
      height: 800,
      durationMs: mediaKind === 'video' ? 45_000 : null,
    },
    ...overrides,
  };
}

function renderLightboxHost() {
  const element = <ChatMediaLightboxHost />;
  return { ...render(element), element };
}

describe('ChatMediaLightboxHost — сквозная медиа-галерея чата (#1465)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useMediaLightboxStore.getState().close();
    useForwardDialog.getState().close();
    useJumpStore.setState({ target: null });
    // JSDOM не реализует play/pause у HTMLMediaElement.
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(() => Promise.resolve());
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('открывается мгновенно, догружает окно around и листает фото → видео с J/L ±10 с', async () => {
    const olderPhoto = makeItem('att-1', 1, 'image', { caption: 'Первое фото' });
    const anchorPhoto = makeItem('att-2', 2, 'image', { caption: 'Второе фото' });
    const newerVideo = makeItem('att-3', 3, 'video', { caption: 'Видео обхода' });

    const page: ConversationGalleryPage = {
      items: [olderPhoto, anchorPhoto, newerVideo],
      hasOlder: false,
      hasNewer: false,
      olderCursor: null,
      newerCursor: null,
      canForward: true,
    };
    fetchGalleryMock.mockResolvedValueOnce(page);

    const onNavigate = vi.fn();
    useMediaLightboxStore.getState().open({
      initialAttachmentId: anchorPhoto.id,
      initialItems: [anchorPhoto],
      context: { mode: 'conversation', conversationId: 'conv-1', kind: 'media', scope: 'all' },
      onNavigate,
    });

    renderLightboxHost();

    // Мгновенный показ без ожидания сети + нет счётчика N/M.
    expect(screen.getByText('Второе фото')).toBeTruthy();
    expect(screen.queryByText(/\/\s*\d+/)).toBeNull();

    // Ждём завершения загрузки серверного окна around (появляется стрелка «вперёд»).
    await waitFor(() =>
      expect(screen.getByRole('button', { name: ui.chat.mediaNext })).toBeTruthy(),
    );

    // Стрелка вправо → переходит на видео следующего сообщения.
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    await waitFor(() => expect(screen.getByText('Видео обхода')).toBeTruthy());

    const videoEl = document.querySelector('video') as HTMLVideoElement;
    expect(videoEl).toBeTruthy();
    Object.defineProperty(videoEl, 'duration', { configurable: true, value: 60 });
    videoEl.currentTime = 20;

    // Клавиши L / J перематывают видео на ±10 секунд, не переключая кадр.
    fireEvent.keyDown(window, { key: 'l', code: 'KeyL' });
    expect(videoEl.currentTime).toBe(30);
    expect(screen.getByText('Видео обхода')).toBeTruthy();

    fireEvent.keyDown(window, { key: 'j', code: 'KeyJ' });
    expect(videoEl.currentTime).toBe(20);

    // K / Space, M, ↑/↓ и клик по видеокадру управляют плеером, а ошибка показывает alert.
    fireEvent.keyDown(window, { key: 'ArrowUp' });
    fireEvent.keyDown(window, { key: 'ArrowDown' });
    fireEvent.keyDown(window, { key: 'k', code: 'KeyK' });
    fireEvent.keyDown(window, { key: ' ', code: 'Space' });
    fireEvent.keyDown(window, { key: 'm', code: 'KeyM' });
    fireEvent.click(videoEl);
    fireEvent.error(videoEl);
    expect(screen.getByRole('alert')).toBeTruthy();

    // Стрелка влево — возврат к предыдущему фото.
    fireEvent.keyDown(window, { key: 'ArrowLeft' });
    await waitFor(() => expect(screen.getByText('Второе фото')).toBeTruthy());
  });

  it('меню «⋯» выполняет «Перейти к сообщению» и «Переслать», а при readOnly скрывает «Переслать»', async () => {
    const item = makeItem('att-10', 10, 'image', {
      conversationId: 'conv-7',
      messageId: 'msg-10',
      threadRootId: 'root-5',
    });
    const onNavigate = vi.fn();

    useMediaLightboxStore.getState().open({
      initialAttachmentId: item.id,
      initialItems: [item],
      context: { mode: 'static', items: [item], canForward: true },
      onNavigate,
    });

    renderLightboxHost();
    // Наведение мыши раскрывает меню «⋮» (модель Telegram), а мгновенный клик не закрывает его.
    const menuBtn = screen.getByRole('button', { name: ui.chat.mediaActions });
    fireEvent.mouseEnter(menuBtn.parentElement!);
    fireEvent.click(menuBtn);

    const goToItem = await screen.findByText(ui.chat.mediaGoToMessage);
    fireEvent.click(goToItem);

    expect(useMediaLightboxStore.getState().request).toBeNull();
    expect(useJumpStore.getState().target).toMatchObject({
      conversationId: 'conv-7',
      messageId: 'msg-10',
      threadRootId: 'root-5',
    });
    expect(onNavigate).toHaveBeenCalledWith('conv-7', 'root-5');

    // Повторное открытие в readOnly (canForward=false) скрывает «Переслать».
    act(() => {
      useMediaLightboxStore.getState().open({
        initialAttachmentId: item.id,
        initialItems: [item],
        context: { mode: 'static', items: [item], canForward: false },
      });
    });
    fireEvent.click(screen.getByRole('button', { name: ui.chat.mediaActions }));
    await screen.findByText(ui.chat.mediaGoToMessage);
    expect(screen.queryByText(ui.chat.menu.forward)).toBeNull();
  });

  it('удаление текущего сообщения по WS переводит на соседний кадр и закрывает на последнем', async () => {
    const first = makeItem('att-1', 1, 'image', { messageId: 'msg-1', caption: 'Кадр 1' });
    const second = makeItem('att-2', 2, 'image', { messageId: 'msg-2', caption: 'Кадр 2' });

    useMediaLightboxStore.getState().open({
      initialAttachmentId: first.id,
      initialItems: [first, second],
      context: { mode: 'static', items: [first, second], canForward: true },
    });

    renderLightboxHost();
    expect(screen.getByText('Кадр 1')).toBeTruthy();

    act(() => notifyGalleryMessageDeleted('msg-1'));
    await waitFor(() => expect(screen.getByText('Кадр 2')).toBeTruthy());

    act(() => notifyGalleryMessageDeleted('msg-2'));
    await waitFor(() => expect(useMediaLightboxStore.getState().request).toBeNull());
  });

  it('подгружает края older и newer при приближении к границам окна и открывает пересылку из меню', async () => {
    const mid = makeItem('att-2', 2, 'image', { caption: 'Середина' });
    const older = makeItem('att-1', 1, 'image', { caption: 'Старое' });
    const newer = makeItem('att-3', 3, 'image', { caption: 'Новое' });

    fetchGalleryMock
      .mockResolvedValueOnce({
        items: [mid],
        hasOlder: true,
        hasNewer: true,
        olderCursor: 'cur-old',
        newerCursor: 'cur-new',
        canForward: true,
      } satisfies ConversationGalleryPage)
      .mockResolvedValueOnce({
        items: [older],
        hasOlder: false,
        hasNewer: true,
        olderCursor: null,
        newerCursor: null,
        canForward: true,
      } satisfies ConversationGalleryPage)
      .mockResolvedValueOnce({
        items: [newer],
        hasOlder: true,
        hasNewer: false,
        olderCursor: null,
        newerCursor: null,
        canForward: true,
      } satisfies ConversationGalleryPage);

    useMediaLightboxStore.getState().open({
      initialAttachmentId: mid.id,
      initialItems: [mid],
      context: { mode: 'conversation', conversationId: 'conv-1', kind: 'media', scope: 'all' },
    });

    renderLightboxHost();
    await waitFor(() => expect(fetchGalleryMock).toHaveBeenCalledTimes(3));

    // Навигация влево и вправо по подгруженным краям.
    fireEvent.keyDown(window, { key: 'ArrowLeft' });
    await waitFor(() => expect(screen.getByText('Старое')).toBeTruthy());

    fireEvent.keyDown(window, { key: 'ArrowRight' });
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    await waitFor(() => expect(screen.getByText('Новое')).toBeTruthy());

    // Действие «Переслать» из меню «⋯» закрывает просмотрщик и открывает ForwardDialog.
    fireEvent.click(screen.getByRole('button', { name: ui.chat.mediaActions }));
    const forwardItem = await screen.findByText(ui.chat.menu.forward);
    fireEvent.click(forwardItem);
    expect(useMediaLightboxStore.getState().request).toBeNull();
    expect(useForwardDialog.getState().request).toEqual({
      sourceConversationId: 'conv-1',
      messageIds: ['msg-3'],
    });
  });

  it('уход из раздела (смена pathname) закрывает лайтбокс (#1544)', () => {
    fetchGalleryMock.mockResolvedValueOnce({
      items: [],
      hasOlder: false,
      hasNewer: false,
      olderCursor: null,
      newerCursor: null,
      canForward: true,
    });
    useMediaLightboxStore.getState().open({
      initialAttachmentId: 'att-1',
      initialItems: [makeItem('att-1', 1, 'image', { caption: 'Первое фото' })],
      context: { mode: 'conversation', conversationId: 'conv-1', kind: 'media', scope: 'all' },
    });
    const { rerender } = renderLightboxHost();
    expect(screen.getByText('Первое фото')).toBeTruthy();
    mockPathname = '/tasks';
    rerender(<ChatMediaLightboxHost />);
    expect(useMediaLightboxStore.getState().request).toBeNull();
    mockPathname = '/chat';
  });
});
