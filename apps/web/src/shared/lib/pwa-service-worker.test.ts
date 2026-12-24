// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const desktopMock = vi.hoisted(() => ({ isDesktop: false }));
const markPushOpenInteraction = vi.hoisted(() => vi.fn());

vi.mock('../desktop/desktop-bridge.js', () => ({
  isDesktopShell: () => desktopMock.isDesktop,
}));
vi.mock('../attention/attention-store.js', () => ({
  markPushOpenInteraction,
}));

import {
  dismissPwaNotifications,
  registerPwaServiceWorker,
  resetPwaServiceWorkerForTests,
} from './pwa-service-worker.js';

describe('pwa-service-worker (#1624)', () => {
  const controllerPostMessage = vi.fn();
  const activePostMessage = vi.fn();
  const getRegistration = vi.fn();
  const registerSw = vi.fn();
  let messageListener: ((event: MessageEvent) => void) | null = null;

  beforeEach(() => {
    desktopMock.isDesktop = false;
    controllerPostMessage.mockReset();
    activePostMessage.mockReset();
    markPushOpenInteraction.mockReset();
    getRegistration.mockReset().mockResolvedValue({ active: { postMessage: activePostMessage } });
    registerSw.mockReset().mockResolvedValue({ update: vi.fn().mockResolvedValue(undefined) });
    messageListener = null;

    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: {
        controller: { postMessage: controllerPostMessage },
        getRegistration,
        register: registerSw,
        addEventListener: vi.fn((type: string, fn: (event: MessageEvent) => void) => {
          if (type === 'message') messageListener = fn;
        }),
        removeEventListener: vi.fn(),
      },
    });
    resetPwaServiceWorkerForTests();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    resetPwaServiceWorkerForTests();
  });

  it('dismissPwaNotifications шлёт все префиксы sourceId в controller и поддерживает явные теги', () => {
    dismissPwaNotifications('conv-42');
    expect(controllerPostMessage).toHaveBeenCalledWith({
      type: 'DISMISS_NOTIFICATIONS',
      tags: [
        'chat:conv-42',
        'task:conv-42',
        'letter:conv-42',
        'project:conv-42',
        'calendar_event:conv-42',
        'resource_booking:conv-42',
        'absence:conv-42',
        'workflow:conv-42',
      ],
    });

    controllerPostMessage.mockClear();
    dismissPwaNotifications(['chat:1']);
    expect(controllerPostMessage).toHaveBeenCalledWith({
      type: 'DISMISS_NOTIFICATIONS',
      tags: ['chat:1'],
    });

    // Пустой список и десктоп-оболочка — безопасный no-op.
    controllerPostMessage.mockClear();
    dismissPwaNotifications([]);
    expect(controllerPostMessage).not.toHaveBeenCalled();
    desktopMock.isDesktop = true;
    dismissPwaNotifications('conv-42');
    expect(controllerPostMessage).not.toHaveBeenCalled();
  });

  it('dismissPwaNotifications использует fallback через registration.active при отсутствии controller или ошибке', async () => {
    controllerPostMessage.mockImplementationOnce(() => {
      throw new Error('postMessage failed');
    });
    dismissPwaNotifications(['task:7']);
    await vi.waitFor(() => {
      expect(activePostMessage).toHaveBeenCalledWith({
        type: 'DISMISS_NOTIFICATIONS',
        tags: ['task:7'],
      });
    });

    activePostMessage.mockClear();
    (navigator.serviceWorker as unknown as { controller: null }).controller = null;
    dismissPwaNotifications(['letter:9']);
    await vi.waitFor(() => {
      expect(activePostMessage).toHaveBeenCalledWith({
        type: 'DISMISS_NOTIFICATIONS',
        tags: ['letter:9'],
      });
    });
  });

  it('сообщение PUSH_OPENED от Service Worker вызывает markPushOpenInteraction (#1837, #1844)', () => {
    vi.stubEnv('PROD', true);
    registerPwaServiceWorker();
    expect(messageListener).not.toBeNull();
    messageListener?.({ data: { type: 'OTHER' } } as MessageEvent);
    expect(markPushOpenInteraction).not.toHaveBeenCalled();

    messageListener?.({ data: { type: 'PUSH_OPENED' } } as MessageEvent);
    expect(markPushOpenInteraction).toHaveBeenCalledTimes(1);
  });
});
