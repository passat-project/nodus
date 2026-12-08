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

function loadSw(): {
  listeners: Map<string, (event: unknown) => void>;
  shown: Shown[];
  skipWaiting: ReturnType<typeof vi.fn>;
} {
  const listeners = new Map<string, (event: unknown) => void>();
  const shown: Shown[] = [];
  const skipWaiting = vi.fn();
  const self = {
    location: { origin: 'https://nodus.by', protocol: 'https:' },
    addEventListener: (type: string, fn: (event: unknown) => void) => listeners.set(type, fn),
    skipWaiting,
    clients: { claim: vi.fn() },
    registration: {
      showNotification: vi.fn(async (title: string, options: Shown['options']) => {
        shown.push({ title, options });
      }),
    },
  };
  vm.runInNewContext(source, { self, URL, console }, { filename: 'sw.js' });
  return { listeners, shown, skipWaiting };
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
