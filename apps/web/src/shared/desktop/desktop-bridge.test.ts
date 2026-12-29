// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const playNotificationSoundMock = vi.fn(async () => true);

vi.mock('../notifications/notification-sound.js', () => ({
  playNotificationSound: (...args: unknown[]) => playNotificationSoundMock(...(args as [])),
}));

import {
  bindDesktopShellEvents,
  desktopApplyUpdate,
  desktopDismissPopups,
  desktopGetUiTheme,
  desktopLogPopupDecision,
  desktopOpenUncPath,
  desktopPathCommandsAvailable,
  desktopRevealUncPath,
  desktopSetUnreadBadge,
  desktopShowPopup,
  getDesktopBridge,
  getShellUpdateState,
  isDesktopShell,
} from './desktop-bridge.js';
import {
  getAttention,
  isPresenceActive,
  isUserActive,
  isWindowAttentive,
  resetAttentionForTests,
  startAttentionTracking,
} from '../attention/attention-store.js';

/**
 * Протокол моста «портал ↔ оболочка» (ADR-0019): обнаружение, zod-фильтр
 * команд на границе, события видимости, сигнал готовности. Фейковый
 * window.nodusDesktop повторяет сигнатуру инициализационного скрипта
 * (apps/desktop/src-tauri/src/bridge.rs) — рассинхрон = тест падает.
 */

const CONV = '00000000-0000-4000-8000-0000000000c1';
const LETTER = '00000000-0000-4000-8000-0000000000e1';

function installBridge() {
  const listeners = new Map<string, ((payload: unknown) => void)[]>();
  const bridge = {
    shellVersion: '1.0.0',
    platform: 'windows',
    showPopup: vi.fn(async () => undefined),
    logPopupDecision: vi.fn(async () => undefined),
    setUnreadBadge: vi.fn(async () => undefined),
    flashTaskbar: vi.fn(async () => undefined),
    openExternal: vi.fn(async () => undefined),
    openUncPath: vi.fn(async () => undefined),
    revealUncPath: vi.fn(async () => undefined),
    syncFileServersPolicy: vi.fn(async () => undefined),
    clearSessionUi: vi.fn(async () => undefined),
    dismissPopups: vi.fn(async () => undefined),
    setUiTheme: vi.fn(async () => undefined),
    getUiTheme: vi.fn(async (): Promise<unknown> => null),
    getShellInfo: vi.fn(async () => ({ version: '1.0.0', platform: 'windows' })),
    getUpdateState: vi.fn(async (): Promise<{ status: string; version: string | null }> => ({
      status: 'idle',
      version: null,
    })),
    applyUpdate: vi.fn(async () => undefined),
    shellReady: vi.fn(async () => undefined),
    onEvent: vi.fn((type: string, fn: (payload: unknown) => void) => {
      const arr = listeners.get(type) ?? [];
      arr.push(fn);
      listeners.set(type, arr);
      return () => {
        const cur = listeners.get(type) ?? [];
        listeners.set(
          type,
          cur.filter((f) => f !== fn),
        );
      };
    }),
  };
  window.nodusDesktop = bridge;
  const emit = (type: string, payload: unknown) =>
    (listeners.get(type) ?? []).forEach((fn) => fn(payload));
  return { bridge, emit };
}

beforeEach(() => {
  delete window.nodusDesktop;
  resetAttentionForTests();
});

afterEach(() => {
  delete window.nodusDesktop;
  resetAttentionForTests();
});

describe('обнаружение моста', () => {
  it('в браузере моста нет и все вызовы — тихие no-op', async () => {
    expect(isDesktopShell()).toBe(false);
    expect(getDesktopBridge()).toBeNull();
    await expect(desktopShowPopup({})).resolves.toBe('unavailable');
    await expect(desktopSetUnreadBadge(5)).resolves.toBeUndefined();
  });

  it('в оболочке мост обнаруживается', () => {
    installBridge();
    expect(isDesktopShell()).toBe(true);
  });
});

describe('команды на границе', () => {
  it('showPopup пропускает только контрактный payload и озвучивает только sent (#2017)', async () => {
    playNotificationSoundMock.mockClear();
    await expect(desktopShowPopup({})).resolves.toBe('unavailable');
    expect(playNotificationSoundMock).not.toHaveBeenCalled();

    const { bridge } = installBridge();
    await expect(
      desktopShowPopup({
        id: 'm1',
        conversationId: CONV,
        title: 'Иван Петров',
        preview: 'Привет',
        urgent: true,
        canReply: true,
      }),
    ).resolves.toBe('sent');
    expect(playNotificationSoundMock).toHaveBeenCalledWith({
      urgent: true,
      dedupKey: 'popup:m1',
    });
    playNotificationSoundMock.mockClear();
    // Мусор — молча отбрасывается, но вызывающий видит причину (#811) и звук молчит.
    await expect(desktopShowPopup({ id: '', title: 42 })).resolves.toBe('invalid');
    expect(playNotificationSoundMock).not.toHaveBeenCalled();
    expect(bridge.showPopup).toHaveBeenCalledTimes(1);
  });

  it('лог диагностики: только id/коды из закрытого списка причин (#811)', () => {
    const { bridge } = installBridge();
    desktopLogPopupDecision({ messageId: 'm1', conversationId: CONV, reason: 'looking' });
    expect(bridge.logPopupDecision).toHaveBeenCalledWith({
      messageId: 'm1',
      conversationId: CONV,
      reason: 'looking',
    });
    // Неизвестная причина/чужой тип — в лог оболочки не уходят.
    desktopLogPopupDecision({ messageId: null, conversationId: null, reason: 'hack\n' });
    desktopLogPopupDecision({ messageId: 42, conversationId: null, reason: 'sent' });
    expect(bridge.logPopupDecision).toHaveBeenCalledTimes(1);
  });

  it('старая оболочка без команды диагностики: молча пропускает, не бросает (#811)', () => {
    installBridge();
    const bridge = window.nodusDesktop as unknown as Record<string, unknown>;
    delete bridge.logPopupDecision;
    expect(() =>
      desktopLogPopupDecision({ messageId: null, conversationId: null, reason: 'sent' }),
    ).not.toThrow();
  });

  it('бейдж передаёт счётчик с приоритетом и null-сброс (#1425)', async () => {
    const { bridge } = installBridge();
    await desktopSetUnreadBadge({ count: 7, priority: 'important' });
    await desktopSetUnreadBadge({ count: 2, priority: 'urgent' });
    await desktopSetUnreadBadge(3);
    await desktopSetUnreadBadge(0);
    await desktopSetUnreadBadge(null);
    expect(bridge.setUnreadBadge).toHaveBeenNthCalledWith(1, 7, 'important');
    expect(bridge.setUnreadBadge).toHaveBeenNthCalledWith(2, 2, 'urgent');
    expect(bridge.setUnreadBadge).toHaveBeenNthCalledWith(3, 3, 'important');
    expect(bridge.setUnreadBadge).toHaveBeenNthCalledWith(4, null, null);
    expect(bridge.setUnreadBadge).toHaveBeenNthCalledWith(5, null, null);
  });

  it('getUiTheme валидирует тему и безопасно пропускает старые оболочки (#1505)', async () => {
    const { bridge } = installBridge();
    bridge.getUiTheme.mockResolvedValue('dark');
    expect(await desktopGetUiTheme()).toBe('dark');
    bridge.getUiTheme.mockResolvedValue('light');
    expect(await desktopGetUiTheme()).toBe('light');
    bridge.getUiTheme.mockResolvedValue('weird');
    expect(await desktopGetUiTheme()).toBeNull();

    const raw = window.nodusDesktop as unknown as Record<string, unknown>;
    delete raw.getUiTheme;
    expect(await desktopGetUiTheme()).toBeNull();
  });

  it('dismissPopups передаёт беседу (открыл чат — его попапы гаснут)', async () => {
    const { bridge } = installBridge();
    await desktopDismissPopups(CONV);
    expect(bridge.dismissPopups).toHaveBeenCalledWith(CONV);
  });

  it('dismissPopups передаёт watermark прочтения (#771)', async () => {
    const { bridge } = installBridge();
    await desktopDismissPopups(CONV, 42);
    expect(bridge.dismissPopups).toHaveBeenCalledWith(CONV, 42);
  });

  it('состояние обновления фильтруется контрактом (#263)', async () => {
    const { bridge } = installBridge();
    bridge.getUpdateState.mockResolvedValue({ status: 'available', version: '1.0.1' });
    expect(await getShellUpdateState()).toEqual({ status: 'available', version: '1.0.1' });

    bridge.getUpdateState.mockResolvedValue({ status: 'weird', version: null });
    expect(await getShellUpdateState()).toBeNull();

    delete window.nodusDesktop;
    expect(await getShellUpdateState()).toBeNull();
  });

  it('applyUpdate: успех — истина, сбой/браузер — ложь', async () => {
    const { bridge } = installBridge();
    expect(await desktopApplyUpdate()).toBe(true);
    expect(bridge.applyUpdate).toHaveBeenCalledTimes(1);

    bridge.applyUpdate.mockRejectedValue(new Error('update-not-ready'));
    expect(await desktopApplyUpdate()).toBe(false);

    delete window.nodusDesktop;
    expect(await desktopApplyUpdate()).toBe(false);
  });
});

describe('путь на файловом сервере (#558, W15-01)', () => {
  const PATH = '\\\\FS01\\Projects\\план.pdf';

  it('в браузере и старой оболочке команд нет — веб оставляет копирование', async () => {
    expect(desktopPathCommandsAvailable()).toBe(false);
    expect(await desktopOpenUncPath(PATH)).toEqual({ status: 'unavailable' });
    expect(await desktopRevealUncPath(PATH)).toEqual({ status: 'unavailable' });

    installBridge();
    const bridge = window.nodusDesktop as unknown as Record<string, unknown>;
    delete bridge.syncFileServersPolicy;
    expect(desktopPathCommandsAvailable()).toBe(false);
    expect(await desktopOpenUncPath(PATH)).toEqual({ status: 'unavailable' });
  });

  it('передаёт только путь без списка серверов и пробрасывает код отказа Rust', async () => {
    const { bridge } = installBridge();
    expect(desktopPathCommandsAvailable()).toBe(true);
    expect(await desktopOpenUncPath(PATH)).toEqual({ status: 'done' });
    expect(bridge.openUncPath).toHaveBeenCalledWith(PATH);
    expect(await desktopRevealUncPath(PATH)).toEqual({ status: 'done' });
    expect(bridge.revealUncPath).toHaveBeenCalledWith(PATH);

    bridge.openUncPath.mockRejectedValue('not_found');
    expect(await desktopOpenUncPath(PATH)).toEqual({ status: 'error', code: 'not_found' });
    bridge.revealUncPath.mockRejectedValue(new Error('server_not_allowed'));
    expect(await desktopRevealUncPath(PATH)).toEqual({
      status: 'error',
      code: 'server_not_allowed',
    });
  });
});

describe('видимость и фокус оболочки (#770)', () => {
  it('до bind события видимости не меняют состояние (подписка — через bind)', () => {
    const { emit } = installBridge();
    emit('shell-visibility', { visible: false });
    expect(getAttention().shellVisible).toBe(true);
  });

  it('bind слушает события и фильтрует кривые payload', () => {
    const { emit } = installBridge();
    const onReply = vi.fn();
    const onOpen = vi.fn();
    const onLetter = vi.fn();
    const onUrl = vi.fn();
    const un = bindDesktopShellEvents({
      onPopupReply: onReply,
      onOpenConversation: onOpen,
      onOpenLetter: onLetter,
      onOpenUrl: onUrl,
    });

    emit('popup-reply', { id: 'm1', conversationId: CONV, text: 'Ответ' });
    emit('popup-reply', { id: 'm2', conversationId: 'не-uuid', text: 'мусор' });
    emit('open-conversation', { conversationId: CONV });
    // Письмо (#618): валидный letterId проходит, мусор фильтруется.
    emit('open-letter', { letterId: LETTER });
    emit('open-letter', { letterId: 'не-uuid' });
    emit('shell-visibility', { visible: false });
    emit('shell-visibility', 'не объект');

    expect(onReply).toHaveBeenCalledTimes(1);
    expect(onOpen).toHaveBeenCalledWith({ conversationId: CONV });
    expect(onLetter).toHaveBeenCalledTimes(1);
    expect(onLetter).toHaveBeenCalledWith({ letterId: LETTER });
    // Адрес портала из глубокого входа (#1126): только маршрут — внешний
    // origin, `//host` и API границей не проходят.
    emit('open-url', { url: '/tasks?cards=task:11111111-1111-4111-8111-111111111111' });
    emit('open-url', { url: 'https://evil.example/tasks' });
    emit('open-url', { url: '//evil.example/tasks' });
    emit('open-url', { url: '/api/v1/users' });
    expect(onUrl).toHaveBeenCalledTimes(1);
    expect(onUrl).toHaveBeenCalledWith({
      url: '/tasks?cards=task:11111111-1111-4111-8111-111111111111',
    });
    expect(isWindowAttentive()).toBe(false); // трей — не внимание

    emit('shell-visibility', { visible: true });
    expect(isWindowAttentive()).toBe(true);

    // Фокус/свёрнутость (#770): событие оболочки переключает модель.
    emit('shell-focus', { focused: false });
    expect(isWindowAttentive()).toBe(false);
    expect(isUserActive()).toBe(false);
    emit('shell-focus', { focused: true });
    expect(isWindowAttentive()).toBe(true);
    emit('shell-focus', 'не объект');

    // Системная активность ПК (#1316): трей не роняет presenceActive при active=true;
    // active=false (5 мин простоя или Win+L) переводит в away; кривой payload отбрасывается.
    emit('shell-visibility', { visible: false });
    expect(isPresenceActive()).toBe(false);
    emit('system-activity', { active: true });
    expect(isPresenceActive()).toBe(true);
    expect(isWindowAttentive()).toBe(false);
    emit('system-activity', { active: 'да' });
    expect(isPresenceActive()).toBe(true);
    emit('system-activity', { active: false });
    expect(isPresenceActive()).toBe(false);
    emit('system-activity', { active: true });
    expect(isPresenceActive()).toBe(true);

    un();
    // При отписке systemActive сбрасывается в null (возврат к фолбэк-режиму).
    expect(getAttention().systemActive).toBeNull();
    expect(isPresenceActive()).toBe(false);
    emit('popup-reply', { id: 'm3', conversationId: CONV, text: 'после отписки' });
    expect(onReply).toHaveBeenCalledTimes(1);
  });

  it('bind сигналит оболочке shellReady', () => {
    const { bridge } = installBridge();
    bindDesktopShellEvents({
      onPopupReply: vi.fn(),
      onOpenConversation: vi.fn(),
      onOpenLetter: vi.fn(),
      onOpenUrl: vi.fn(),
    });
    expect(bridge.shellReady).toHaveBeenCalled();
  });
});

describe('фон документа', () => {
  it('скрытая вкладка — не внимание (visibilitychange → модель)', () => {
    installBridge();
    startAttentionTracking();
    const hidden = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    expect(isWindowAttentive()).toBe(false);
    hidden.mockReturnValue('visible');
    document.dispatchEvent(new Event('visibilitychange'));
    expect(isWindowAttentive()).toBe(true);
    vi.restoreAllMocks();
    resetAttentionForTests();
  });
});
