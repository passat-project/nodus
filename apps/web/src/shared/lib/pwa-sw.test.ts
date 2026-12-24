// @vitest-environment node
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

/** Service Worker `/sw.js` (#1325): иконка push — только same-origin,
 *  внешние/битые URL заменяются логотипом Nodus. */

const source = readFileSync(new URL('../../../public/sw.js', import.meta.url), 'utf8');

interface Shown {
  title: string;
  options: { icon?: string; badge?: string; body?: string };
}

function loadSw(windowClients: unknown[] = []): {
  listeners: Map<string, (event: unknown) => void>;
  shown: Shown[];
  skipWaiting: ReturnType<typeof vi.fn>;
  openWindow: ReturnType<typeof vi.fn>;
} {
  const listeners = new Map<string, (event: unknown) => void>();
  const shown: Shown[] = [];
  const skipWaiting = vi.fn();
  const openWindow = vi.fn(async () => undefined);
  const self = {
    location: { origin: 'https://nodus.by', protocol: 'https:' },
    addEventListener: (type: string, fn: (event: unknown) => void) => listeners.set(type, fn),
    skipWaiting,
    clients: {
      claim: vi.fn(),
      matchAll: vi.fn(async () => windowClients),
      openWindow,
    },
    registration: {
      showNotification: vi.fn(async (title: string, options: Shown['options']) => {
        shown.push({ title, options });
      }),
    },
  };
  vm.runInNewContext(source, { self, URL, console }, { filename: 'sw.js' });
  return { listeners, shown, skipWaiting, openWindow };
}

async function push(icon?: string): Promise<Shown> {
  const { listeners, shown } = loadSw();
  const event = {
    data: {
      json: () => ({
        notification: {
          title: 'Анна',
          body: 'Привет',
          ...(icon === undefined ? {} : { icon }),
          data: { url: '/chat/c1' },
        },
      }),
    },
    waitUntil: vi.fn(),
  };
  listeners.get('push')!(event);
  await event.waitUntil.mock.calls[0]![0];
  return shown[0]!;
}

describe('sw.js: иконка Web Push (#1325)', () => {
  it('same-origin аватар отправителя — в icon, badge — монохромный', async () => {
    const shown = await push('/api/v1/files/avatar-1/content?sig=abc');
    expect(shown.options.icon).toBe('https://nodus.by/api/v1/files/avatar-1/content?sig=abc');
    expect(shown.options.badge).toBe('/icons/badge-96.png');
  });

  it('без иконки — логотип Nodus (не пустой icon)', async () => {
    const shown = await push();
    expect(shown.options.icon).toBe('https://nodus.by/icons/icon-192.png');
  });

  it('внешний/невалидный URL — логотип, без open redirect', async () => {
    expect((await push('https://evil.example/photo.png')).options.icon).toBe(
      'https://nodus.by/icons/icon-192.png',
    );
    expect((await push('javascript:alert(1)')).options.icon).toBe(
      'https://nodus.by/icons/icon-192.png',
    );
  });

  it('сообщение SKIP_WAITING вызывает self.skipWaiting(), чужое — игнорируется', () => {
    const { listeners, skipWaiting } = loadSw();
    const onMessage = listeners.get('message');
    expect(onMessage).toBeTypeOf('function');

    onMessage!({ data: { type: 'OTHER' } });
    onMessage!({ data: null });
    expect(skipWaiting).not.toHaveBeenCalled();

    onMessage!({ data: { type: 'SKIP_WAITING' } });
    expect(skipWaiting).toHaveBeenCalledTimes(1);
  });
});

describe('sw.js: notificationclick и маркер nodus_push_open (#1837)', () => {
  it('openWindow получает одноразовый маркер nodus_push_open=1, внешние URL отклоняются', async () => {
    const { listeners, openWindow } = loadSw([]);
    const onClick = listeners.get('notificationclick')!;
    const close = vi.fn();
    const waitUntil = vi.fn();
    onClick({ notification: { close, data: { url: '/chat/c1?thread=t1' } }, waitUntil });
    await waitUntil.mock.calls[0]![0];
    expect(close).toHaveBeenCalledTimes(1);
    expect(openWindow).toHaveBeenCalledWith('https://nodus.by/chat/c1?thread=t1&nodus_push_open=1');

    // Внешний URL сбрасывается на /home с маркером.
    const wait2 = vi.fn();
    onClick({
      notification: { close: vi.fn(), data: { url: 'https://evil.example/x' } },
      waitUntil: wait2,
    });
    await wait2.mock.calls[0]![0];
    expect(openWindow).toHaveBeenLastCalledWith('https://nodus.by/home?nodus_push_open=1');
  });

  it('вкладка уже на целевом чате — не перезагружает, только focus + PUSH_OPENED', async () => {
    const client = {
      frameType: 'top-level',
      url: 'https://nodus.by/chat/c1',
      focus: vi.fn(async () => undefined),
      postMessage: vi.fn(),
      navigate: vi.fn(async () => undefined),
    };
    const { listeners } = loadSw([client]);
    const waitUntil = vi.fn();
    listeners.get('notificationclick')!({
      notification: { close: vi.fn(), data: { url: '/chat/c1?nodus_push_open=1' } },
      waitUntil,
    });
    await waitUntil.mock.calls[0]![0];

    expect(client.focus).toHaveBeenCalledTimes(1);
    expect(client.postMessage).toHaveBeenCalledWith({ type: 'PUSH_OPENED' });
    expect(client.navigate).not.toHaveBeenCalled();
  });

  it('вкладка на другой странице — делает navigate с маркером nodus_push_open=1', async () => {
    const client = {
      frameType: 'top-level',
      url: 'https://nodus.by/tasks',
      focus: vi.fn(async () => undefined),
      postMessage: vi.fn(),
      navigate: vi.fn(async () => undefined),
    };
    const { listeners } = loadSw([client]);
    const waitUntil = vi.fn();
    listeners.get('notificationclick')!({
      notification: { close: vi.fn(), data: { url: '/chat/c1' } },
      waitUntil,
    });
    await waitUntil.mock.calls[0]![0];

    expect(client.focus).toHaveBeenCalledTimes(1);
    expect(client.navigate).toHaveBeenCalledWith('https://nodus.by/chat/c1?nodus_push_open=1');
    expect(client.postMessage).not.toHaveBeenCalled();
  });
});
