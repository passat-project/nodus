// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mockApi = vi.fn();
vi.mock('../api-client.js', () => ({
  api: (...args: unknown[]) => mockApi(...args),
}));

import {
  detectDeviceLabel,
  disableWebPush,
  enableWebPush,
  getCurrentPushSubscription,
  getWebPushSupport,
  listWebPushSubscriptions,
  revokeWebPushSubscription,
  unsubscribeLocalWebPush,
  urlBase64ToUint8Array,
} from './web-push.js';

describe('web-push client (#1283)', () => {
  const origNotification = window.Notification;
  const origPushManager = (window as { PushManager?: unknown }).PushManager;

  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(window, 'PushManager', { configurable: true, value: function () {} });
  });

  afterEach(() => {
    Object.defineProperty(window, 'Notification', { configurable: true, value: origNotification });
    Object.defineProperty(window, 'PushManager', { configurable: true, value: origPushManager });
    vi.restoreAllMocks();
  });

  it('корректно декодирует base64url VAPID-ключ в Uint8Array', () => {
    const bytes = urlBase64ToUint8Array('SGVsbG8');
    expect(Array.from(bytes)).toEqual([72, 101, 108, 108, 111]);
  });

  it('формирует понятную короткую подпись устройства без лишнего fingerprinting', () => {
    expect(detectDeviceLabel()).toContain('·');
  });

  it('включает push строго после requestPermission, подписывает браузер и отправляет ключи на API', async () => {
    const subscribe = vi.fn().mockResolvedValue({
      endpoint: 'https://fcm.googleapis.com/fcm/send/device-1',
      toJSON: () => ({ keys: { p256dh: 'p256dh-key-1234567890', auth: 'auth-key-1234' } }),
    });
    const getSubscription = vi.fn().mockResolvedValue(null);
    const reg = { active: {}, pushManager: { getSubscription, subscribe } };
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: {
        getRegistration: vi.fn().mockResolvedValue(reg),
        ready: Promise.resolve(reg),
      },
    });
    Object.defineProperty(window, 'Notification', {
      configurable: true,
      value: {
        permission: 'default',
        requestPermission: vi.fn().mockResolvedValue('granted'),
      },
    });
    mockApi.mockResolvedValue({ id: 'sub-1' });

    expect(getWebPushSupport()).toBe('supported');
    const result = await enableWebPush({ enabled: true, publicKey: 'SGVsbG8tV0VCLVBVU0gtS0VZ' });
    expect(result).toBe('enabled');
    expect(subscribe).toHaveBeenCalledTimes(1);
    expect(mockApi).toHaveBeenCalledWith(
      '/notifications/push/subscriptions',
      expect.objectContaining({ method: 'POST' }),
    );
  });

  it('при отказе пользователя в разрешении не подписывает браузер и не вызывает API', async () => {
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: {
        getRegistration: vi.fn().mockResolvedValue({
          active: {},
          pushManager: { getSubscription: vi.fn() },
        }),
      },
    });
    Object.defineProperty(window, 'Notification', {
      configurable: true,
      value: {
        permission: 'default',
        requestPermission: vi.fn().mockResolvedValue('denied'),
      },
    });

    const result = await enableWebPush({ enabled: true, publicKey: 'SGVsbG8tV0VCLVBVU0gtS0VZ' });
    expect(result).toBe('denied');
    expect(mockApi).not.toHaveBeenCalled();
  });

  it('при отключении удаляет подписку на сервере и отписывает браузер', async () => {
    const unsubscribe = vi.fn().mockResolvedValue(true);
    const reg = {
      active: {},
      pushManager: {
        getSubscription: vi.fn().mockResolvedValue({
          endpoint: 'https://fcm.googleapis.com/fcm/send/device-1',
          unsubscribe,
        }),
      },
    };
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: {
        getRegistration: vi.fn().mockResolvedValue(reg),
        ready: Promise.resolve(reg),
      },
    });
    Object.defineProperty(window, 'Notification', {
      configurable: true,
      value: { permission: 'granted' },
    });
    mockApi.mockResolvedValue({ deleted: 1 });

    await disableWebPush();
    expect(mockApi).toHaveBeenCalledWith('/notifications/push/subscriptions', {
      method: 'DELETE',
      body: { endpoint: 'https://fcm.googleapis.com/fcm/send/device-1' },
    });
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  it('откатывает свежесозданную подписку при ошибке сохранения на сервере и переподписывается при смене VAPID (W16-24)', async () => {
    const oldUnsubscribe = vi.fn().mockResolvedValue(true);
    const newUnsubscribe = vi.fn().mockResolvedValue(true);
    const oldKey = urlBase64ToUint8Array('T0xELUtFWQ').buffer;
    const oldSub = {
      endpoint: 'https://fcm.googleapis.com/fcm/send/old-vapid',
      options: { applicationServerKey: oldKey },
      unsubscribe: oldUnsubscribe,
      toJSON: () => ({ keys: { p256dh: 'p256dh-old', auth: 'auth-old' } }),
    };
    const newSub = {
      endpoint: 'https://fcm.googleapis.com/fcm/send/new-vapid',
      options: { applicationServerKey: urlBase64ToUint8Array('TkVXLUtFWQ').buffer },
      unsubscribe: newUnsubscribe,
      toJSON: () => ({ keys: { p256dh: 'p256dh-new', auth: 'auth-new' } }),
    };
    const subscribe = vi.fn().mockResolvedValue(newSub);
    const reg = {
      active: {},
      pushManager: {
        getSubscription: vi.fn().mockResolvedValue(oldSub),
        subscribe,
      },
    };
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: { getRegistration: vi.fn().mockResolvedValue(reg), ready: Promise.resolve(reg) },
    });
    Object.defineProperty(window, 'Notification', {
      configurable: true,
      value: { permission: 'granted', requestPermission: vi.fn() },
    });
    mockApi.mockRejectedValueOnce(new Error('500'));

    await expect(enableWebPush({ enabled: true, publicKey: 'TkVXLUtFWQ' })).rejects.toThrow('500');
    expect(oldUnsubscribe).toHaveBeenCalledTimes(1);
    expect(subscribe).toHaveBeenCalledTimes(1);
    expect(newUnsubscribe).toHaveBeenCalledTimes(1);
  });

  it('unsubscribeLocalWebPush снимает только локальную подписку без запроса к API', async () => {
    const unsubscribe = vi.fn().mockResolvedValue(true);
    const reg = {
      active: {},
      pushManager: {
        getSubscription: vi.fn().mockResolvedValue({
          endpoint: 'https://fcm.googleapis.com/fcm/send/device-2',
          unsubscribe,
        }),
      },
    };
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: {
        getRegistration: vi.fn().mockResolvedValue(reg),
        ready: Promise.resolve(reg),
      },
    });

    await unsubscribeLocalWebPush();
    expect(mockApi).not.toHaveBeenCalled();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  it('не зависает на navigator.serviceWorker.ready при отсутствии SW (dev / приватная вкладка)', async () => {
    // По спецификации SW `ready` никогда не резолвится без зарегистрированного SW.
    const neverResolvingReady = new Promise(() => {});
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: {
        getRegistration: vi.fn().mockResolvedValue(undefined),
        ready: neverResolvingReady,
      },
    });
    Object.defineProperty(window, 'Notification', {
      configurable: true,
      value: { permission: 'granted' },
    });

    await expect(getCurrentPushSubscription()).resolves.toBeNull();
    await expect(disableWebPush()).resolves.toBeUndefined();
    await expect(unsubscribeLocalWebPush()).resolves.toBeUndefined();
    expect(mockApi).not.toHaveBeenCalled();
  });

  it('запрашивает список устройств и отзывает конкретное устройство по id', async () => {
    const items = [
      {
        id: '11111111-1111-4111-8111-111111111111',
        userAgent: 'iPhone · Safari',
        createdAt: '2026-12-07T10:00:00.000Z',
        updatedAt: '2026-12-07T10:00:00.000Z',
      },
    ];
    mockApi.mockResolvedValueOnce({ items }).mockResolvedValueOnce({ deleted: 1 });

    await expect(listWebPushSubscriptions()).resolves.toEqual(items);
    await revokeWebPushSubscription(items[0]!.id);
    expect(mockApi).toHaveBeenNthCalledWith(1, '/notifications/push/subscriptions');
    expect(mockApi).toHaveBeenNthCalledWith(
      2,
      `/notifications/push/subscriptions/${items[0]!.id}`,
      { method: 'DELETE' },
    );
  });
});
