// @vitest-environment jsdom
import { useRef } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage } from '@nodus/contracts';

import { api } from '../api-client.js';
import {
  isUserActive,
  resetAttentionForTests,
  setSystemActive,
} from '../attention/attention-store.js';
import { registerModalLayer, resetModalLayersForTests } from '../attention/modal-layers.js';
import { SurfaceVisibilityProvider } from '../lib/surface-visibility.js';
import {
  emitTyping,
  notifyLocalReadActivity,
  resetLocalTypingThrottle,
} from '../socket/typing-emitter.js';
import { animateFeedAppend } from './feed-enter-motion.js';
import { useFeedViewportRead } from './use-viewport-read.js';

vi.mock('../api-client.js', () => ({ api: vi.fn(async () => ({})) }));
vi.mock('../api/api-mock-config.js', () => ({ isDomainMocked: () => false }));

/**
 * Тесты устранения пропусков квитанций «Просмотрено» (#1638):
 * - пересчёт геометрии после завершения FLIP-анимации без повторного IO/scroll;
 * - немедленная отправка квитанции при начале набора ответа в композере
 *   (включая снятие застрявшего `systemActive === false` и рассинхрона фокуса).
 */

const CONV = '00000000-0000-4000-8000-0000000000c2';

class SilentIntersectionObserver {
  observe(): void {
    // Намеренно не шлёт entries: проверяем fallback-обход `elSeq` и колбэки анимации/ввода.
  }

  disconnect(): void {}
}

const sampleMessage: ChatMessage = {
  id: 'm-flip',
  conversationId: CONV,
  seq: 12,
  clientMessageId: 'c-flip',
  author: { id: 'u-other', displayName: 'Собеседник', avatarUrl: null },
  text: 'привет',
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
  createdAt: '2026-12-17T10:00:00Z',
};

function setRect(el: HTMLElement | null, bottom: number, height = 40, width = 320): void {
  if (!el) return;
  el.getBoundingClientRect = () =>
    ({
      top: bottom - height,
      left: 0,
      right: width,
      bottom,
      width,
      height,
      x: 0,
      y: bottom - height,
      toJSON: () => ({}),
    }) as DOMRect;
}

function readCalls(): number[] {
  return vi
    .mocked(api)
    .mock.calls.filter(([path]) => String(path).endsWith('/read'))
    .map(([, options]) => (options?.body as { upToSeq: number }).upToSeq);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  vi.mocked(api).mockResolvedValue({ upToSeq: 12, lastSeq: 12, unreadCount: 0 } as never);
  globalThis.IntersectionObserver = SilentIntersectionObserver as never;
  resetLocalTypingThrottle(CONV);
  resetAttentionForTests();
});

afterEach(() => {
  cleanup();
  resetModalLayersForTests();
  resetAttentionForTests();
  vi.useRealTimers();
});

describe('useFeedViewportRead: набор текста и окончание FLIP-анимации (#1638)', () => {
  it('ввод в композере сразу будит внимание и немедленно шлёт квитанцию без ожидания 500 мс', () => {
    // Эмулируем рассинхрон WebView2/Tauri: окно «без фокуса» и 2-сек простой ПК не снят.
    resetAttentionForTests({ focused: false, shellFocused: false, lastInputAt: 0 });
    setSystemActive(false);
    expect(isUserActive()).toBe(false);

    function Harness() {
      const ref = useRef<HTMLDivElement>(null);
      useFeedViewportRead(CONV, ref, [sampleMessage]);
      return (
        <div
          ref={(el) => {
            ref.current = el;
            setRect(el, 400, 400, 400);
          }}
        >
          <div data-message-id="m-flip" ref={(el) => setRect(el, 380)}>
            привет
          </div>
        </div>
      );
    }

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <SurfaceVisibilityProvider visible>
          <Harness />
        </SurfaceVisibilityProvider>
      </QueryClientProvider>,
    );

    expect(readCalls()).toEqual([]);

    // Пользователь начал печатать ответ в композере этого чата.
    act(() => {
      emitTyping(CONV);
    });

    expect(isUserActive()).toBe(true);
    // Квитанция ушла немедленно на том же тике, без ожидания 500 мс throttle.
    expect(readCalls()).toEqual([12]);
  });

  it('после завершения FLIP-анимации входящего сообщения геометрия пересчитывается без скролла и IO', () => {
    let viewportEl: HTMLDivElement | null = null;
    let rowEl: HTMLDivElement | null = null;

    function Harness() {
      const ref = useRef<HTMLDivElement>(null);
      useFeedViewportRead(CONV, ref, [sampleMessage]);
      return (
        <div
          ref={(el) => {
            ref.current = el;
            viewportEl = el;
            setRect(el, 400, 400, 400);
          }}
        >
          <div data-slot="message-group">
            <div
              data-message-id="m-flip"
              ref={(el) => {
                rowEl = el;
                // Пока идёт FLIP-подъём, низ сообщения ниже сгиба (440 > 400 + 4).
                setRect(el, 440);
              }}
            >
              привет
            </div>
          </div>
        </div>
      );
    }

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <SurfaceVisibilityProvider visible>
          <Harness />
        </SurfaceVisibilityProvider>
      </QueryClientProvider>,
    );

    // Страховочный initial-таймер (350 мс) сработал ДО окончания анимации — строка за сгибом.
    act(() => {
      vi.advanceTimersByTime(400);
    });
    expect(readCalls()).toEqual([]);

    // Запускаем чистый FLIP-подъём (короткая лента: scrollDelta=0, flipDelta=40) и завершаем его.
    let cancelAnim: (() => void) | null = null;
    const groupEl = viewportEl!.querySelector<HTMLElement>('[data-slot="message-group"]');
    act(() => {
      cancelAnim = animateFeedAppend({
        viewport: viewportEl!,
        group: groupEl,
        metrics: {
          kind: 'incoming',
          addedHeight: 40,
          scrollTop: 0,
          scrollHeight: 400,
          clientHeight: 400,
          prevClientHeight: 400,
          prevMaxScroll: 0,
        },
      });
      // После снятия translateY сообщение встало в пределы вьюпорта (390 <= 400 + 4).
      setRect(rowEl, 390);
      cancelAnim?.();
    });

    act(() => {
      vi.advanceTimersByTime(600);
    });
    expect(readCalls()).toEqual([12]);
  });

  it('закрытие модального слоя (AttachSendDialog) немедленно шлёт квитанцию без 350+500 мс задержки (#1880)', () => {
    const modal = document.createElement('div');
    const releaseModal = registerModalLayer(modal);

    function Harness() {
      const ref = useRef<HTMLDivElement>(null);
      useFeedViewportRead(CONV, ref, [sampleMessage]);
      return (
        <div
          ref={(el) => {
            ref.current = el;
            setRect(el, 400, 400, 400);
          }}
        >
          <div data-message-id="m-flip" ref={(el) => setRect(el, 380)}>
            привет
          </div>
        </div>
      );
    }

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <SurfaceVisibilityProvider visible>
          <Harness />
        </SurfaceVisibilityProvider>
      </QueryClientProvider>,
    );

    // Пока модалка открыта, квитанция не уходит.
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(readCalls()).toEqual([]);

    // Закрываем модалку: квитанция должна уйти на первом rAF (< 50 мс), без ожидания 350+500 мс.
    act(() => {
      releaseModal();
    });
    act(() => {
      vi.advanceTimersByTime(50);
    });
    expect(readCalls()).toEqual([12]);
  });

  it('приход нового сообщения сбрасывает 750-мс троттл emitTyping, и notifyLocalReadActivity сразу шлёт квитанцию (#1880)', async () => {
    const msg13: ChatMessage = { ...sampleMessage, id: 'm-13', seq: 13, clientMessageId: 'c-13' };
    vi.mocked(api)
      .mockResolvedValueOnce({ upToSeq: 12, lastSeq: 12, unreadCount: 0 } as never)
      .mockResolvedValueOnce({ upToSeq: 13, lastSeq: 13, unreadCount: 0 } as never);

    function Harness({ rows }: { rows: ChatMessage[] }) {
      const ref = useRef<HTMLDivElement>(null);
      useFeedViewportRead(CONV, ref, rows);
      return (
        <div
          ref={(el) => {
            ref.current = el;
            setRect(el, 400, 400, 400);
          }}
        >
          {rows.map((r, i) => (
            <div key={r.id} data-message-id={r.id} ref={(el) => setRect(el, 300 + i * 40)}>
              {r.text}
            </div>
          ))}
        </div>
      );
    }

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = render(
      <QueryClientProvider client={qc}>
        <SurfaceVisibilityProvider visible>
          <Harness rows={[sampleMessage]} />
        </SurfaceVisibilityProvider>
      </QueryClientProvider>,
    );

    await act(async () => {
      emitTyping(CONV);
    });
    expect(readCalls()).toEqual([12]);

    // Через 100 мс (< 750 мс троттла) прилетает новое сообщение seq=13.
    act(() => {
      vi.advanceTimersByTime(100);
      view.rerender(
        <QueryClientProvider client={qc}>
          <SurfaceVisibilityProvider visible>
            <Harness rows={[sampleMessage, msg13]} />
          </SurfaceVisibilityProvider>
        </QueryClientProvider>,
      );
    });

    // Следующий символ в композере сразу пробивает сброшенный троттл и шлёт POST /read(13).
    await act(async () => {
      emitTyping(CONV);
    });
    expect(readCalls()).toEqual([12, 13]);

    // Отдельно проверим notifyLocalReadActivity на новом сообщении seq=14.
    const msg14: ChatMessage = { ...sampleMessage, id: 'm-14', seq: 14, clientMessageId: 'c-14' };
    vi.mocked(api).mockResolvedValueOnce({ upToSeq: 14, lastSeq: 14, unreadCount: 0 } as never);
    act(() => {
      view.rerender(
        <QueryClientProvider client={qc}>
          <SurfaceVisibilityProvider visible>
            <Harness rows={[sampleMessage, msg13, msg14]} />
          </SurfaceVisibilityProvider>
        </QueryClientProvider>,
      );
    });
    await act(async () => {
      notifyLocalReadActivity(CONV);
    });
    expect(readCalls()).toEqual([12, 13, 14]);
  });
});
