// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  acquireOpenConversation,
  getOpenConversation,
  isOpenConversationAtBottom,
  resetOpenConversationRegistry,
} from './open-conversation.js';
import { registerModalLayer, resetModalLayersForTests } from '../attention/modal-layers.js';

/**
 * Реестр открытой беседы (#300): «текущая» — последний заявленный хост,
 * закрытие одного хоста не гасит беседу другого. Браузерных уведомлений в
 * вебе больше нет (#650) — этот реестр остаётся гейтом попапов оболочки.
 * Модальный слой (#809) снимает признак «беседа открыта», пока он поверх.
 */

const CONV = '00000000-0000-4000-8000-0000000000c1';

beforeEach(() => {
  resetOpenConversationRegistry();
  resetModalLayersForTests();
});

afterEach(() => {
  resetOpenConversationRegistry();
  resetModalLayersForTests();
  delete (window as { nodusDesktop?: unknown }).nodusDesktop;
});

describe('реестр открытой беседы (#300)', () => {
  it('закрытие окна трэда не гасит открытую беседу', () => {
    const feed = acquireOpenConversation(CONV);
    const thread = acquireOpenConversation(CONV);
    expect(getOpenConversation()).toBe(CONV);
    // Анмаунт ОДНОГО хоста (окно треда) — беседа всё ещё открыта лентой.
    thread();
    expect(getOpenConversation()).toBe(CONV);
    feed();
    expect(getOpenConversation()).toBe(null);
    // Карточка поверх страницы: текущая — последняя заявленная.
    const page = acquireOpenConversation('00000000-0000-4000-8000-0000000000aa');
    const card = acquireOpenConversation(CONV);
    expect(getOpenConversation()).toBe(CONV);
    card();
    expect(getOpenConversation()).toBe('00000000-0000-4000-8000-0000000000aa');
    page();
    expect(getOpenConversation()).toBe(null);
  });

  it('открыл беседу в оболочке — попапы этой беседы гаснут (Telegram-модель)', () => {
    const dismissPopups = vi.fn(() => Promise.resolve());
    (window as { nodusDesktop?: unknown }).nodusDesktop = {
      shellVersion: '1.0.0',
      platform: 'windows',
      showPopup: () => Promise.resolve(),
      setUnreadBadge: () => Promise.resolve(),
      flashTaskbar: () => Promise.resolve(),
      openExternal: () => Promise.resolve(),
      setUiTheme: () => Promise.resolve(),
      dismissPopups,
      getShellInfo: () => Promise.resolve(),
      shellReady: () => Promise.resolve(),
      onEvent: () => () => undefined,
    };
    const release = acquireOpenConversation(CONV);
    expect(dismissPopups).toHaveBeenCalledWith(CONV);
    // Release хоста мост не дёргает.
    dismissPopups.mockClear();
    release();
    expect(dismissPopups).not.toHaveBeenCalled();
  });

  it('модальный слой поверх чата — беседа «не открыта», закрыли — снова открыта (#809)', () => {
    const releaseConv = acquireOpenConversation(CONV);
    expect(getOpenConversation()).toBe(CONV);

    const releaseLayer = registerModalLayer(document.createElement('div'));
    expect(getOpenConversation()).toBeNull();

    releaseLayer();
    expect(getOpenConversation()).toBe(CONV);
    releaseConv();
  });

  it('isOpenConversationAtBottom различает чтение у низа и прокрутку вверх (#1460)', () => {
    let atBottom = true;
    const feed = acquireOpenConversation(CONV, { isAtBottom: () => atBottom });
    // Параллельный хост без viewport (например, окно треда) не перебивает статус ленты.
    const companion = acquireOpenConversation(CONV);
    expect(isOpenConversationAtBottom(CONV)).toBe(true);

    atBottom = false;
    expect(getOpenConversation()).toBe(CONV);
    expect(isOpenConversationAtBottom(CONV)).toBe(false);

    atBottom = true;
    expect(isOpenConversationAtBottom(CONV)).toBe(true);
    expect(isOpenConversationAtBottom('00000000-0000-4000-8000-0000000000ff')).toBe(false);

    companion();
    feed();
    expect(isOpenConversationAtBottom(CONV)).toBe(false);
  });
});
