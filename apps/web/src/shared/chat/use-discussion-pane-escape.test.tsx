// @vitest-environment jsdom
import type { ChatMessage } from '@nodus/contracts';
import { cleanup, render } from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { registerModalLayer } from '../attention/modal-layers.js';
import { useViewerStore } from '../files/viewer-store.js';
import { isEscapePassthrough, markEscapePassthrough } from '../lib/overlay-layers.js';
import { useChatDrafts } from './chat-drafts.js';
import { useForwardPending } from './forward-pending.js';
import { useMediaLightboxStore } from './media-lightbox-store.js';
import { useSelectionStore } from './selection-store.js';
import { dismissComposerMode, useDiscussionPaneEscape } from './use-discussion-pane-escape.js';
import { useSelectionKeys } from './use-selection-keys.js';

const SCOPE = 'thread:root-1';

/** Минимальная фикстура сообщения для установки цитаты ответа или режима правки. */
function makeMessage(id = 'msg-1', text = 'Текст сообщения'): ChatMessage {
  return {
    id,
    conversationId: 'conv-1',
    threadRootId: 'root-1',
    clientMessageId: `client-${id}`,
    seq: 1,
    kind: 'user',
    text,
    textFormat: 'markdown',
    author: { id: 'u-1', displayName: 'Иван Петров', avatarUrl: null },
    replyToId: null,
    reply: null,
    forwardedFrom: null,
    attachments: [],
    reactions: [],
    urgent: false,
    pinnedAt: null,
    editedAt: null,
    deletedAt: null,
    createdAt: '2026-12-29T10:00:00.000Z',
  } as unknown as ChatMessage;
}

/** Тестовый хост для проверки поведения `useDiscussionPaneEscape`. */
function Harness({
  open = true,
  composerScope = SCOPE,
  onClose,
  children,
}: {
  open?: boolean;
  composerScope?: string | null;
  onClose: () => void;
  children?: React.ReactNode;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  useDiscussionPaneEscape({ open, containerRef, composerScope, onClose });
  return (
    <div ref={containerRef} data-testid="pane-host">
      {children}
    </div>
  );
}

/** Диспатчит всплывающее событие `Escape` на указанном узле и возвращает его. */
function dispatchEscape(
  target: EventTarget,
  opts?: { preventBefore?: boolean; passthrough?: boolean },
): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
  if (opts?.preventBefore) event.preventDefault();
  if (opts?.passthrough) markEscapePassthrough(event);
  target.dispatchEvent(event);
  return event;
}

beforeEach(() => {
  useChatDrafts.setState({ drafts: {} });
  useForwardPending.setState({ pendings: {} });
  useSelectionStore.setState({ scope: null, ids: [], anchorId: null });
  useViewerStore.setState({ target: null, returnFocus: null });
  useMediaLightboxStore.setState({ request: null });
});

afterEach(() => {
  cleanup();
  useChatDrafts.setState({ drafts: {} });
  useForwardPending.setState({ pendings: {} });
  useSelectionStore.setState({ scope: null, ids: [], anchorId: null });
  useViewerStore.setState({ target: null, returnFocus: null });
  useMediaLightboxStore.setState({ request: null });
  vi.restoreAllMocks();
});

describe('useDiscussionPaneEscape (#2007)', () => {
  it('не закрывает панель, если редактор потребил первый Escape (например, сбросил цитату), а второй Escape с passthrough закрывает панель и не пробивает в window', () => {
    const onClose = vi.fn();
    const outerWindowClose = vi.fn();
    const onWindowKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (event.defaultPrevented && !isEscapePassthrough(event)) return;
      outerWindowClose();
    };
    window.addEventListener('keydown', onWindowKey);

    try {
      const { getByTestId } = render(
        <Harness onClose={onClose}>
          <div data-testid="editor" contentEditable suppressContentEditableWarning />
        </Harness>,
      );
      const editor = getByTestId('editor');

      // 1-й Escape: редактор потребил событие (сбросил цитату) и выставил preventDefault без passthrough.
      dispatchEscape(editor, { preventBefore: true, passthrough: false });
      expect(onClose).not.toHaveBeenCalled();
      expect(outerWindowClose).not.toHaveBeenCalled();

      // 2-й Escape: редактор чистый — ProseMirror выставил preventDefault, а мы пометили passthrough.
      const second = dispatchEscape(editor, { preventBefore: true, passthrough: true });
      expect(onClose).toHaveBeenCalledTimes(1);
      // Панель потребила клавишу: вышестоящий SliderPanel / useMessengerDismiss на window молчит.
      expect(second.defaultPrevented).toBe(true);
      expect(isEscapePassthrough(second)).toBe(false);
      expect(outerWindowClose).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener('keydown', onWindowKey);
    }
  });

  it('при потере фокуса из редактора сначала сбрасывает мультивыбор, пересылку, цитату ответа и правку по одному за Escape, и только потом закрывает панель', () => {
    const onClose = vi.fn();
    render(<Harness onClose={onClose} />);

    useSelectionStore.getState().enter(SCOPE, 'msg-1');
    useForwardPending.getState().set({
      scopeKey: SCOPE,
      conversationId: 'conv-1',
      threadRootId: 'root-1',
      sourceConversationId: 'conv-other',
      messageIds: ['m-9'],
      fromLabel: 'Иван Петров',
    });
    useChatDrafts.getState().setReply(SCOPE, makeMessage('msg-1', 'Оригинал'));

    // 1-й Escape: снимает мультивыбор.
    const e1 = dispatchEscape(document.body);
    expect(e1.defaultPrevented).toBe(true);
    expect(useSelectionStore.getState().scope).toBeNull();
    expect(onClose).not.toHaveBeenCalled();

    // 2-й Escape: снимает пересылку.
    const e2 = dispatchEscape(document.body);
    expect(e2.defaultPrevented).toBe(true);
    expect(useForwardPending.getState().pendings[SCOPE]).toBeUndefined();
    expect(onClose).not.toHaveBeenCalled();

    // 3-й Escape: снимает цитату ответа.
    const e3 = dispatchEscape(document.body);
    expect(e3.defaultPrevented).toBe(true);
    expect(useChatDrafts.getState().drafts[SCOPE]?.reply).toBeUndefined();
    expect(onClose).not.toHaveBeenCalled();

    // Включим правку — 4-й Escape снимает её, а не закрывает панель.
    useChatDrafts.getState().setEdit(SCOPE, makeMessage('msg-2', 'Правка'));
    const e4 = dispatchEscape(document.body);
    expect(e4.defaultPrevented).toBe(true);
    expect(useChatDrafts.getState().drafts[SCOPE]?.edit).toBeUndefined();
    expect(onClose).not.toHaveBeenCalled();

    // 5-й Escape: все внутренние режимы пусты — закрываем панель.
    const e5 = dispatchEscape(document.body);
    expect(e5.defaultPrevented).toBe(true);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('уступает открытым верхним слоям: popper, modal-layer, viewer, lightbox, верхний dialog и сторонний input/textarea', () => {
    const onClose = vi.fn();
    const { getByTestId } = render(
      <Harness onClose={onClose}>
        <input data-testid="search-input" />
        <textarea data-testid="external-textarea" />
        <span data-composer-row="">
          <textarea data-testid="composer-textarea" />
        </span>
      </Harness>,
    );

    // 1. Сторонний input и textarea вне композера.
    dispatchEscape(getByTestId('search-input'));
    dispatchEscape(getByTestId('external-textarea'));
    expect(onClose).not.toHaveBeenCalled();

    // 2. Открытый Radix popper (не tooltip).
    const popper = document.createElement('div');
    popper.setAttribute('data-radix-popper-content-wrapper', '');
    const popperContent = document.createElement('div');
    popperContent.setAttribute('data-state', 'open');
    popper.appendChild(popperContent);
    document.body.appendChild(popper);
    try {
      dispatchEscape(document.body);
      expect(onClose).not.toHaveBeenCalled();
    } finally {
      popper.remove();
    }

    // 3. Модальный слой.
    const modalEl = document.createElement('div');
    const releaseModal = registerModalLayer(modalEl);
    try {
      dispatchEscape(document.body);
      expect(onClose).not.toHaveBeenCalled();
    } finally {
      releaseModal();
    }

    // 4. Просмотрщик файла и лайтбокс.
    useViewerStore.setState({
      target: {
        fileId: 'f-1',
        name: 'doc.pdf',
        mime: 'application/pdf',
        size: 100,
        url: 'blob:1',
      },
      returnFocus: null,
    });
    dispatchEscape(document.body);
    expect(onClose).not.toHaveBeenCalled();
    useViewerStore.setState({ target: null, returnFocus: null });

    useMediaLightboxStore.setState({
      request: {
        initialAttachmentId: 'img-1',
        initialItems: [],
        context: { mode: 'conversation', conversationId: 'c-1', kind: 'media', scope: 'all' },
      },
    });
    dispatchEscape(document.body);
    expect(onClose).not.toHaveBeenCalled();
    useMediaLightboxStore.setState({ request: null });

    // 5. Верхний диалог поверх панели.
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    document.body.appendChild(dialog);
    try {
      dispatchEscape(document.body);
      expect(onClose).not.toHaveBeenCalled();
    } finally {
      dialog.remove();
    }

    // 6. Чистая textarea ВНУТРИ композера ([data-composer-row]) — закрывает панель.
    dispatchEscape(getByTestId('composer-textarea'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('закрывает панель внутри верхнего [role=dialog] (слайдера), когда диалог принадлежит ей', () => {
    const onClose = vi.fn();
    render(
      <div role="dialog">
        <Harness onClose={onClose} />
      </div>,
    );
    dispatchEscape(document.body);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('dismissComposerMode возвращает false на пустом scope', () => {
    expect(dismissComposerMode('thread:empty')).toBe(false);
  });

  it('уступает открытому вложенному окну правой панели ([data-chat-subwindow-open="true"])', () => {
    const onClose = vi.fn();
    render(
      <>
        <Harness onClose={onClose} />
        <div data-chat-subwindow-open="true" />
      </>,
    );
    dispatchEscape(document.body);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('при выделении в левой ленте канала один Escape закрывает только тред, не сбрасывая мультивыбор ленты (#2007)', () => {
    const onClose = vi.fn();
    const feedScope = 'feed:conv-1';

    /** Хост левой ленты канала со слушателем мультивыбора `useSelectionKeys`. */
    function FeedSelectionHost() {
      useSelectionKeys(feedScope, true, () => []);
      return null;
    }

    // Сначала открыт тред (слушатель панели на document), затем активирован мультивыбор в левой ленте.
    const view = render(<Harness onClose={onClose} />);
    useSelectionStore.getState().enter(feedScope, 'm-feed-1');
    view.rerender(
      <>
        <Harness onClose={onClose} />
        <FeedSelectionHost />
      </>,
    );

    // 1-й Escape: закрывает тред и потребляет событие — useSelectionKeys левой ленты не срабатывает.
    dispatchEscape(document.body);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(useSelectionStore.getState().scope).toBe(feedScope);

    // 2-й Escape (уже после закрытия треда): снимает мультивыбор левой ленты.
    view.rerender(
      <>
        <Harness open={false} onClose={onClose} />
        <FeedSelectionHost />
      </>,
    );
    dispatchEscape(document.body);
    expect(useSelectionStore.getState().scope).toBeNull();
  });
});
