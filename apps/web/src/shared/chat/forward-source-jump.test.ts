// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ForwardedFrom } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { jumpToForwardSource } from './forward-source-jump.js';

/**
 * «Переслано от»: клик по имени — переход К ОРИГИНАЛУ (решение владельца
 * 19.12 по #1560); источник недоступен (сервер скрыл указатели, null) —
 * тост «Исходная беседа недоступна» без экрана «Выберите беседу».
 */

const { toastMock, jumpRequest, openCardViaBridge, openConversation } = vi.hoisted(() => ({
  toastMock: vi.fn(),
  jumpRequest: vi.fn(),
  openCardViaBridge: vi.fn(),
  openConversation: vi.fn(),
}));

vi.mock('sonner', () => ({ toast: toastMock }));
vi.mock('./jump-store.js', () => ({
  useJumpStore: { getState: () => ({ request: jumpRequest }) },
}));
vi.mock('../lib/card-bridge.js', () => ({ openCardViaBridge }));

afterEach(() => {
  vi.clearAllMocks();
});

const fromAccessible: ForwardedFrom = {
  author: { id: 'a1', displayName: 'Борис Ночной', avatarUrl: null },
  conversationId: 'conv-src',
  messageId: 'msg-src',
  threadRootId: null,
};
const fromHidden: ForwardedFrom = {
  ...fromAccessible,
  conversationId: null,
  messageId: null,
};

describe('jumpToForwardSource — доступность источника (#1560)', () => {
  it('доступный источник: jump-запрос к оригиналу, без тоста', () => {
    jumpToForwardSource(
      { conversationId: 'conv-target', forwardedFrom: fromAccessible },
      { openConversation, openCards: vi.fn() } as never,
    );
    expect(jumpRequest).toHaveBeenCalledWith('conv-src', 'msg-src', null);
    expect(toastMock).not.toHaveBeenCalled();
  });

  it('скрытый источник: тост недоступности и без jump-запроса', () => {
    jumpToForwardSource(
      { conversationId: 'conv-target', forwardedFrom: fromHidden },
      { openConversation, openCards: vi.fn() } as never,
    );
    expect(toastMock).toHaveBeenCalledWith(ui.chat.forwardedSourceUnavailable);
    expect(jumpRequest).not.toHaveBeenCalled();
  });

  it('тот же разговор — jump без тоста и без карточки', () => {
    openConversation.mockClear();
    jumpToForwardSource(
      { conversationId: 'conv-src', forwardedFrom: fromAccessible },
      { openConversation, openCards: vi.fn() } as never,
    );
    expect(jumpRequest).toHaveBeenCalledTimes(1);
    expect(openCardViaBridge).not.toHaveBeenCalled();
    expect(toastMock).not.toHaveBeenCalled();
  });
});
