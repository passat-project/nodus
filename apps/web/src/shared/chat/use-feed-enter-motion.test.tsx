// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage } from '@nodus/contracts';

import { ComposerSendButton } from './composer-send-button.js';

import {
  getMessageEnterKind,
  isFeedAppendAnimating,
  markOutgoingMessage,
  resetFeedEnterRegistry,
} from './feed-enter-motion.js';
import { stableMessageKey } from './message-key.js';
import { MessageRow } from './message-row.js';
import { MessageRunView } from './message-run.js';
import { ReadTicks } from './read-ticks.js';
import { useFeedEnterMotion } from './use-feed-enter-motion.js';
import { releaseScrollOwner } from './scroll-owner.js';

const makeMsg = (overrides: Partial<ChatMessage> = {}): ChatMessage => ({
  id: 'm1',
  conversationId: 'conv-1',
  seq: 1,
  clientMessageId: 'cid-1',
  author: { id: 'me', displayName: 'Я', avatarUrl: null },
  text: 'Привет',
  replyToId: null,
  reply: null,
  threadRootId: null,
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
  createdAt: '2026-12-15T10:00:00Z',
  ...overrides,
});

describe('стабильность DOM при подтверждении оптимистичной отправки (#1525)', () => {
  afterEach(() => {
    cleanup();
    resetFeedEnterRegistry();
  });

  it('MessageRunView НЕ пересоздаёт DOM-узел строки при смене tempId → serverId', () => {
    const temp = makeMsg({ id: 'temp-uuid', seq: 0, clientMessageId: 'client-42' });
    const server = makeMsg({ id: 'server-uuid', seq: 7, clientMessageId: 'client-42' });
    markOutgoingMessage('conversation:conv-1', stableMessageKey(temp));

    const renderRun = (item: ChatMessage) => (
      <MessageRunView
        run={{ authorId: 'me', mine: true, first: item, last: item, items: [item] }}
        showName={false}
        renderItem={(message, attrs) => (
          <div style={attrs.style}>
            <MessageRow
              messageId={message.id}
              selectionKey={message.clientMessageId}
              enterKey={stableMessageKey(message)}
            >
              <span>{message.text}</span>
            </MessageRow>
          </div>
        )}
      />
    );

    const { container, rerender } = render(renderRun(temp));
    const rowBefore = container.querySelector('[data-message-id="temp-uuid"]');
    expect(rowBefore).not.toBeNull();
    expect(rowBefore?.className).toContain('chat-msg-send-in');

    // Ответ сервера заменил id, но clientMessageId и author.id прежние.
    rerender(renderRun(server));
    const rowAfter = container.querySelector('[data-message-id="server-uuid"]');
    expect(rowAfter).toBe(rowBefore);
    expect(rowAfter?.className).toContain('chat-msg-send-in');
  });
});

describe('ReadTicks — плавная прорисовка второй галочки и pending-состояние (#1525)', () => {
  afterEach(cleanup);

  it('при маунте уже прочитанного сообщения не анимирует; на живом переходе false → true включает read-tick-draw', () => {
    const { container } = render(<ReadTicks read />);
    const pathsOnMount = container.querySelectorAll('path');
    expect(pathsOnMount).toHaveLength(2);
    expect(pathsOnMount[0]?.getAttribute('class')).toBeNull();

    cleanup();
    const live = render(<ReadTicks read={false} pending />);
    const svgPending = live.container.querySelector('svg');
    expect(svgPending?.getAttribute('class')).toContain('opacity-60');
    expect(live.container.querySelectorAll('path')).toHaveLength(1);

    // Подтверждение отправки снимает opacity-60.
    live.rerender(<ReadTicks read={false} pending={false} />);
    expect(live.container.querySelector('svg')?.getAttribute('class')).not.toContain('opacity-60');

    // Живое прочтение: вторая галочка получает read-tick-draw.
    live.rerender(<ReadTicks read pending={false} />);
    const pathsAfterRead = live.container.querySelectorAll('path');
    expect(pathsAfterRead).toHaveLength(2);
    expect(pathsAfterRead[0]?.getAttribute('class')).toBe('read-tick-draw');
    expect(pathsAfterRead[0]?.getAttribute('pathLength')).toBe('1');
  });
});

describe('useFeedEnterMotion (#1525)', () => {
  beforeEach(() => {
    resetFeedEnterRegistry();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    resetFeedEnterRegistry();
  });

  it('запускает плавный подъём при добавлении своего нового сообщения у низа и не трогает ленту наверху', () => {
    let groupHeight = 200;
    let scrollTop = 0;
    let scrollHeight = 500;
    const clientHeight = 500;

    function Host({ items, enabled = true }: { items: ChatMessage[]; enabled?: boolean }) {
      const viewportRef = useRef<HTMLDivElement>(null);
      useFeedEnterMotion({ items, meId: 'me', viewportRef, enabled });
      return (
        <div
          ref={(el) => {
            viewportRef.current = el;
            if (!el) return;
            Object.defineProperties(el, {
              scrollHeight: { configurable: true, get: () => scrollHeight },
              clientHeight: { configurable: true, get: () => clientHeight },
              scrollTop: {
                configurable: true,
                get: () => scrollTop,
                set: (v: number) => {
                  scrollTop = v;
                },
              },
            });
          }}
          data-slot="viewport"
        >
          <div
            data-slot="message-group"
            ref={(el) => {
              if (!el) return;
              el.getBoundingClientRect = () =>
                ({
                  height: groupHeight,
                  top: 0,
                  bottom: groupHeight,
                  left: 0,
                  right: 300,
                  width: 300,
                  x: 0,
                  y: 0,
                  toJSON: () => ({}),
                }) as DOMRect;
            }}
          >
            {items.map((m) => (
              <div key={stableMessageKey(m)}>{m.text}</div>
            ))}
          </div>
        </div>
      );
    }

    const first = makeMsg({ id: 'm1', seq: 1, clientMessageId: 'c1' });
    const { container, rerender } = render(<Host items={[first]} />);
    const viewport = container.querySelector<HTMLElement>('[data-slot="viewport"]')!;
    expect(isFeedAppendAnimating(viewport)).toBe(false);

    // Отправка второго сообщения у низа короткой ленты.
    const second = makeMsg({ id: 'temp-2', seq: 0, clientMessageId: 'c2', text: 'Новое' });
    markOutgoingMessage('conversation:conv-1', stableMessageKey(second));
    groupHeight = 256;
    rerender(<Host items={[first, second]} />);

    expect(isFeedAppendAnimating(viewport)).toBe(true);
    const group = container.querySelector<HTMLElement>('[data-slot="message-group"]')!;
    expect(group.style.transform).toBe('translateY(56.00px)');

    // Переполнение короткой ленты (`maxScroll: 0 → 20`, пузырь +50 px): FLIP получает остаток 30 px.
    releaseScrollOwner(viewport);
    groupHeight = 470;
    viewport.dispatchEvent(new Event('scroll'));
    const overflow = makeMsg({
      id: 'temp-ov',
      seq: 0,
      clientMessageId: 'c-ov',
      text: 'Переполнение',
    });
    markOutgoingMessage('conversation:conv-1', stableMessageKey(overflow));
    groupHeight = 520;
    scrollHeight = 520;
    rerender(<Host items={[first, second, overflow]} />);
    expect(group.style.transform).toBe('translateY(30.00px)');

    // Очистка после теста.
    releaseScrollOwner(viewport);
    scrollHeight = 1200;
    scrollTop = 100; // читатель далеко наверху
    viewport.dispatchEvent(new Event('scroll'));

    const third = makeMsg({ id: 'temp-3', seq: 0, clientMessageId: 'c3', text: 'Сверху' });
    markOutgoingMessage('conversation:conv-1', stableMessageKey(third));
    groupHeight = 312;
    scrollHeight = 1256;
    rerender(<Host items={[first, second, third]} />);
    // Читатель был наверху → useFeedEnterMotion не перехватывает прокрутку (её поведёт ScrollEndResponder).
    expect(isFeedAppendAnimating(viewport)).toBe(false);

    // Откат хвоста при удалении последних сообщений: старое чужое сообщение, уже бывшее в ленте,
    // НЕ помечается как новое входящее и НЕ запускает анимацию входа.
    scrollHeight = 500;
    scrollTop = 0;
    viewport.dispatchEvent(new Event('scroll'));
    const foreignOld = makeMsg({
      id: 'm-foreign',
      seq: 1,
      clientMessageId: 'c-foreign',
      author: { id: 'other', displayName: 'Собеседник', avatarUrl: null },
    });
    const mineTail = makeMsg({ id: 'm-mine', seq: 2, clientMessageId: 'c-mine' });
    groupHeight = 300;
    rerender(<Host items={[foreignOld, mineTail]} />);
    groupHeight = 160;
    rerender(<Host items={[foreignOld]} />);
    expect(getMessageEnterKind(stableMessageKey(foreignOld))).toBeNull();
    expect(isFeedAppendAnimating(viewport)).toBe(false);
  });
});

describe('ComposerSendButton — тактильный импульс отправки (#1525)', () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('держит SendHexIcon с composer-send-launch 180 мс при сабмите, затем возвращает Mic, а при новом вводе играет composer-icon-pop', () => {
    vi.useFakeTimers();
    const { container, rerender } = render(
      <ComposerSendButton
        sendVisible={false}
        editing={false}
        align="self-center"
        sendPulseNonce={0}
      />,
    );
    // На первичном маунте без переключения микрофон стоит без pop-анимации.
    expect(container.querySelector('.composer-icon-pop')).toBeNull();

    // Начал печатать → кнопка отправки появляется с composer-icon-pop.
    rerender(
      <ComposerSendButton sendVisible editing={false} align="self-center" sendPulseNonce={0} />,
    );
    expect(container.querySelector('.composer-icon-pop')).not.toBeNull();
    expect(container.querySelector('.composer-send-launch')).toBeNull();

    // Сабмит (черновик очистился мгновенно, sendVisible=false, но sendPulseNonce вырос):
    // SendHexIcon остаётся на 180 мс с composer-send-launch.
    rerender(
      <ComposerSendButton
        sendVisible={false}
        editing={false}
        align="self-center"
        sendPulseNonce={1}
      />,
    );
    expect(container.querySelector('.composer-send-launch')).not.toBeNull();

    // Через 180 мс возвращается микрофон с composer-icon-pop.
    act(() => {
      vi.advanceTimersByTime(180);
    });
    expect(container.querySelector('.composer-send-launch')).toBeNull();
    expect(container.querySelector('.composer-icon-pop')).not.toBeNull();

    // Набор следующего сообщения (sendPulseNonce не менялся): играет composer-icon-pop, не launch.
    rerender(
      <ComposerSendButton sendVisible editing={false} align="self-center" sendPulseNonce={1} />,
    );
    expect(container.querySelector('.composer-icon-pop')).not.toBeNull();
    expect(container.querySelector('.composer-send-launch')).toBeNull();
  });
});
