// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('../../shared/api-client.js', () => ({ api: vi.fn(), apiUpload: vi.fn() }));
vi.mock('./rail-visibility.js', () => ({ useRailHidden: () => false }));
vi.mock('./global-utilities.js', () => ({
  GlobalUtilities: () => null,
}));

import { RichChatField } from '../../shared/chat/rich-chat-field.js';
import { SliderPanel } from './slider-panel.js';

/** Полифилы jsdom для ProseMirror (scrollToSelection) и ResizeObserver. */
beforeAll(() => {
  if (typeof globalThis.ResizeObserver === 'undefined') {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
  if (typeof Range !== 'undefined' && !Range.prototype.getClientRects) {
    Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
    Range.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 0, 0);
  }
  if (typeof Element !== 'undefined' && !Element.prototype.getClientRects) {
    Element.prototype.getClientRects = () => [] as unknown as DOMRectList;
  }
});

afterEach(() => {
  cleanup();
});

/** Создаёт KeyboardEvent с явным `keyCode: 27`, как в реальном браузере (активирует prosemirror-view captureKeyDown). */
function browserEscapeEvent(): KeyboardEvent {
  const event = new KeyboardEvent('keydown', {
    key: 'Escape',
    code: 'Escape',
    bubbles: true,
    cancelable: true,
  });
  Object.defineProperty(event, 'keyCode', { value: 27 });
  return event;
}

describe('SliderPanel + RichChatField: закрытие по Escape с keyCode 27 (#1311)', () => {
  it('чистый RichChatField внутри SliderPanel пропускает Escape (keyCode 27) и закрывает слайдер', async () => {
    const onClose = vi.fn();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    // Пропускаем double-rAF маунта контента SliderPanel синхронно в тесте.
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      cb(0);
      return 1;
    });
    try {
      render(
        <QueryClientProvider client={client}>
          <SliderPanel title="Мессенджер" onClose={onClose}>
            <RichChatField
              focusId="conversation:test-esc-1"
              value=""
              onChange={vi.fn()}
              onSubmit={vi.fn()}
              placeholder="Написать сообщение…"
            />
          </SliderPanel>
        </QueryClientProvider>,
      );

      const textbox = await screen.findByRole('textbox');
      const event = browserEscapeEvent();
      textbox.dispatchEvent(event);

      // prosemirror-view captureKeyDown выставил defaultPrevented, но SliderPanel всё равно закрылся.
      expect(event.defaultPrevented).toBe(true);
      expect(onClose).toHaveBeenCalledTimes(1);
    } finally {
      rafSpy.mockRestore();
    }
  });

  it('при активном режиме ответа (hasReply) Escape (keyCode 27) отменяет ответ, но НЕ закрывает слайдер', async () => {
    const onClose = vi.fn();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      cb(0);
      return 1;
    });
    try {
      render(
        <QueryClientProvider client={client}>
          <SliderPanel title="Мессенджер" onClose={onClose}>
            <RichChatField
              focusId="conversation:test-esc-2"
              value=""
              onChange={vi.fn()}
              onSubmit={vi.fn()}
              hasReply
              placeholder="Написать сообщение…"
            />
          </SliderPanel>
        </QueryClientProvider>,
      );

      const textbox = await screen.findByRole('textbox');
      const event = browserEscapeEvent();
      textbox.dispatchEvent(event);

      expect(event.defaultPrevented).toBe(true);
      expect(onClose).not.toHaveBeenCalled();
    } finally {
      rafSpy.mockRestore();
    }
  });
});
