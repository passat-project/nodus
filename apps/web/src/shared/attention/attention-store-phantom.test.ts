// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  getAttention,
  isUserActive,
  isWindowAttentive,
  markUserInteraction,
  resetAttentionForTests,
  setShellFocused,
  setShellVisible,
  setSystemActive,
  startAttentionTracking,
} from './attention-store.js';
import { bindDesktopShellEvents } from '../desktop/desktop-bridge.js';

/**
 * Защита от фантомных прочтений в модели внимания (#1516):
 * кнопки рамки окна, модификаторы, пассивный фокус, блокировка Win+L/RDP,
 * мост оболочки и синхронизация DOM при повторном старте.
 */

beforeEach(() => {
  resetAttentionForTests();
});

afterEach(() => {
  resetAttentionForTests();
  vi.useRealTimers();
});

describe('защита от фантомных прочтений (#1516)', () => {
  it('клик по кнопкам рамки окна (крестик, свернуть, drag-зона) и модификаторы Alt/Win не будят userActive', () => {
    resetAttentionForTests({ lastInputAt: 0 });
    startAttentionTracking();

    const closeBtn = document.createElement('button');
    closeBtn.setAttribute('data-shell-window-control', '');
    const icon = document.createElement('span');
    closeBtn.appendChild(icon);
    document.body.appendChild(closeBtn);

    const dragZone = document.createElement('div');
    dragZone.setAttribute('data-shell-drag-zone', '');
    document.body.appendChild(dragZone);

    try {
      icon.dispatchEvent(new Event('pointerdown', { bubbles: true }));
      dragZone.dispatchEvent(new Event('pointerdown', { bubbles: true }));
      expect(getAttention().lastInputAt).toBe(0);
      expect(isUserActive()).toBe(false);

      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Alt', altKey: true }));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Meta', metaKey: true }));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', altKey: true }));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'l', metaKey: true }));
      expect(getAttention().lastInputAt).toBe(0);
      expect(isUserActive()).toBe(false);
    } finally {
      closeBtn.remove();
      dragZone.remove();
    }
  });

  it('клик с stopPropagation() (TabsStrip, EdgeScrollbar) всё равно ловится в capture-фазе и будит userActive (#1516)', () => {
    resetAttentionForTests({ lastInputAt: 0 });
    startAttentionTracking();

    const tabStrip = document.createElement('div');
    tabStrip.addEventListener('pointerdown', (e) => e.stopPropagation());
    const tabBtn = document.createElement('button');
    tabStrip.appendChild(tabBtn);
    document.body.appendChild(tabStrip);

    try {
      expect(isUserActive()).toBe(false);
      tabBtn.dispatchEvent(new Event('pointerdown', { bubbles: true }));
      expect(getAttention().lastInputAt).toBeGreaterThan(0);
      expect(isUserActive()).toBe(true);
    } finally {
      tabStrip.remove();
    }
  });

  it('видимость вкладки: hidden — не внимательно, visible — возврат без «ввода»', () => {
    startAttentionTracking();
    const hiddenSpy = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    expect(isWindowAttentive()).toBe(false);
    hiddenSpy.mockReturnValue('visible');
    document.dispatchEvent(new Event('visibilitychange'));
    expect(isWindowAttentive()).toBe(true);
  });

  it('пассивный возврат фокуса окна и оболочки НЕ делает userActive без реального ввода', () => {
    resetAttentionForTests({ focused: false, lastInputAt: 0 });
    startAttentionTracking();
    expect(isUserActive()).toBe(false);
    window.dispatchEvent(new Event('focus'));
    expect(isWindowAttentive()).toBe(true);
    expect(isUserActive()).toBe(false);
    window.dispatchEvent(new Event('blur'));
    expect(getAttention().focused).toBe(false);

    resetAttentionForTests({ lastInputAt: 0 });
    setShellFocused(false);
    expect(isUserActive()).toBe(false);
    setShellFocused(true);
    expect(isWindowAttentive()).toBe(true);
    expect(isUserActive()).toBe(false);

    setShellVisible(false);
    expect(isWindowAttentive()).toBe(false);
    setShellVisible(true);
    expect(isWindowAttentive()).toBe(true);
    expect(isUserActive()).toBe(false);

    markUserInteraction();
    expect(isUserActive()).toBe(true);
  });

  it('systemLocked=true (Win+L / отключение RDP) гасит windowAttentive и userActive', () => {
    resetAttentionForTests({ lastInputAt: Date.now() });
    setSystemActive(false, true);
    expect(isWindowAttentive()).toBe(false);
    expect(isUserActive()).toBe(false);
    expect(getAttention().lastInputAt).toBe(0);

    setSystemActive(true, false);
    expect(isWindowAttentive()).toBe(true);
    expect(isUserActive()).toBe(false);
  });

  it('startAttentionTracking с syncFromDom перечитывает visibilityState и hasFocus после паузы', () => {
    resetAttentionForTests({ visible: true, focused: true, lastInputAt: Date.now() });
    const visSpy = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    const focusSpy = vi.spyOn(document, 'hasFocus').mockReturnValue(false);
    try {
      const stop = startAttentionTracking({ syncFromDom: true });
      expect(getAttention().visible).toBe(false);
      expect(getAttention().focused).toBe(false);
      expect(isWindowAttentive()).toBe(false);
      stop();
    } finally {
      visSpy.mockRestore();
      focusSpy.mockRestore();
    }
  });

  it('desktop-bridge: system-activity locked гасит windowAttentive, open-conversation будит userActive', () => {
    const listeners = new Map<string, ((payload: unknown) => void)[]>();
    window.nodusDesktop = {
      shellVersion: '1.0.0',
      platform: 'windows',
      shellReady: vi.fn(async () => undefined),
      onEvent: vi.fn((type: string, fn: (payload: unknown) => void) => {
        const arr = listeners.get(type) ?? [];
        arr.push(fn);
        listeners.set(type, arr);
        return () => undefined;
      }),
    } as never;
    const emit = (type: string, payload: unknown) =>
      (listeners.get(type) ?? []).forEach((fn) => fn(payload));
    const un = bindDesktopShellEvents({
      onPopupReply: vi.fn(),
      onOpenConversation: vi.fn(),
      onOpenLetter: vi.fn(),
      onOpenUrl: vi.fn(),
    });
    try {
      emit('system-activity', { active: false, locked: true });
      expect(isWindowAttentive()).toBe(false);
      expect(isUserActive()).toBe(false);
      emit('system-activity', { active: true, locked: false });
      expect(isWindowAttentive()).toBe(true);
      expect(isUserActive()).toBe(false);
      emit('open-conversation', { conversationId: '00000000-0000-4000-8000-0000000000c1' });
      expect(isUserActive()).toBe(true);
    } finally {
      un();
      delete window.nodusDesktop;
    }
  });

  it('после потери фокуса (blur) пассивный focus в пределах 30 с НЕ включает userActive до нового ввода (#1516, #1569)', () => {
    resetAttentionForTests({ visible: true, focused: true, lastInputAt: Date.now() });
    startAttentionTracking();
    expect(isUserActive()).toBe(true);

    // Потеряли фокус окна → при пассивном возврате фокуса без ввода чтение заблокировано.
    window.dispatchEvent(new Event('blur'));
    expect(isUserActive()).toBe(false);
    window.dispatchEvent(new Event('focus'));
    expect(isWindowAttentive()).toBe(true);
    expect(isUserActive()).toBe(false);

    // Осмысленный ввод (прокрутка колеса) снова включает чтение.
    window.dispatchEvent(new Event('wheel'));
    expect(isUserActive()).toBe(true);
  });
});
