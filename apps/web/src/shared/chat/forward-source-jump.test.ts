// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ForwardedFrom } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { jumpToForwardSource } from './forward-source-jump.js';
import { queryClient } from '../lib/query-client.js';

/**
 * «Переслано от»: клик по имени — переход К ОРИГИНАЛУ (решение владельца
 * 19.12 по #1560); источник недоступен (сервер скрыл указатели, null) —
 * тост «Исходная беседа недоступна» без экрана «Выберите беседу».
 * Чужая беседа, ставшая недоступной после загрузки копии (#1560, ТЗ п.1):
 * GET :id → 404 → тот же тост, роут не переключается на заглушку.
 */

const { toastMock, jumpRequest, openCardViaBridge, openConversation, apiMock } = vi.hoisted(() => ({
  toastMock: vi.fn(),
  jumpRequest: vi.fn(),
  openCardViaBridge: vi.fn(),
  openConversation: vi.fn(),
  apiMock: vi.fn(),
}));

vi.mock('sonner', () => ({ toast: toastMock }));
vi.mock('./jump-store.js', () => ({
  useJumpStore: { getState: () => ({ request: jumpRequest }) },
}));
vi.mock('../lib/card-bridge.js', () => ({ openCardViaBridge }));
vi.mock('../api-client.js', () => ({ api: apiMock }));

const host = { openConversation, openCards: vi.fn() } as never;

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

afterEach(() => {
  vi.clearAllMocks();
  // Кэш доступности источника не перетекает между тестами.
  queryClient.removeQueries({ queryKey: ['chat', 'forward-source-access'] });
});

describe('jumpToForwardSource — доступность источника (#1560)', () => {
  it('скрытый источник (не участник беседы-источника): тост и без jump', async () => {
    await jumpToForwardSource({ conversationId: 'conv-target', forwardedFrom: fromHidden }, host);
    expect(toastMock).toHaveBeenCalledWith(ui.chat.forwardedSourceUnavailable);
    expect(jumpRequest).not.toHaveBeenCalled();
    expect(openConversation).not.toHaveBeenCalled();
    expect(apiMock).not.toHaveBeenCalled();
  });

  it('чужой доступный источник: GET :id успешен → переход + jump-запрос', async () => {
    apiMock.mockResolvedValue({ id: 'conv-src' });
    await jumpToForwardSource(
      { conversationId: 'conv-target', forwardedFrom: fromAccessible },
      host,
    );
    expect(apiMock).toHaveBeenCalledWith('/chat/conversations/conv-src');
    expect(openConversation).toHaveBeenCalledWith('conv-src', null);
    expect(jumpRequest).toHaveBeenCalledWith('conv-src', 'msg-src', null);
    expect(toastMock).not.toHaveBeenCalled();
  });

  it('источник стал недоступен после загрузки копии: GET 404 → тост, роут не тронут', async () => {
    apiMock.mockRejectedValue(new Error('404'));
    await jumpToForwardSource(
      { conversationId: 'conv-target', forwardedFrom: fromAccessible },
      host,
    );
    expect(toastMock).toHaveBeenCalledWith(ui.chat.forwardedSourceUnavailable);
    expect(openConversation).not.toHaveBeenCalled();
    expect(jumpRequest).not.toHaveBeenCalled();
  });

  it('тот же разговор — jump без тоста, проверки доступа и без карточки', async () => {
    await jumpToForwardSource({ conversationId: 'conv-src', forwardedFrom: fromAccessible }, host);
    expect(jumpRequest).toHaveBeenCalledTimes(1);
    expect(openCardViaBridge).not.toHaveBeenCalled();
    expect(apiMock).not.toHaveBeenCalled();
    expect(toastMock).not.toHaveBeenCalled();
  });
});
