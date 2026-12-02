// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { handoffDeepLink } from './browser-handoff.js';
import { BrowserHandoffScreen } from './browser-handoff-screen.js';

/**
 * Экран «Эта ссылка открывается в приложении» (#1126): адрес уходит приложению
 * сам (один раз — StrictMode монтирует эффект дважды), кнопка повторяет запуск,
 * «Открыть в браузере» — запасной вход, «Скачать» — только при раздаче.
 */

const INSTALLER = 'https://nodus.by/desktop/Nodus_1.0.25_x64-setup.exe';
const MANIFEST = {
  version: '1.0.25',
  platforms: { 'windows-x86_64-nsis': { url: INSTALLER } },
};

/** Адреса уникальны per тест: автозапуск помнит уже запущенный адрес. */
let seq = 0;
function nextHref(): string {
  seq += 1;
  return `https://nodus.by/chat/direct/00000000-0000-4000-8000-00000000000${seq}?message=25`;
}

function launched(): (string | null)[] {
  return [...document.querySelectorAll('iframe')].map((frame) => frame.getAttribute('src'));
}

function stubFetch(status: number, body: unknown) {
  return vi.fn(async () => new Response(JSON.stringify(body), { status }));
}

function mount(href: string, onOpenInBrowser = vi.fn()) {
  render(
    <StrictMode>
      <BrowserHandoffScreen href={href} onOpenInBrowser={onOpenInBrowser} />
    </StrictMode>,
  );
  return { onOpenInBrowser };
}

afterEach(() => {
  cleanup();
  // Фреймы запуска живут в body вне дерева RTL (сами уходят через 10 с).
  document.querySelectorAll('iframe').forEach((frame) => frame.remove());
  vi.unstubAllGlobals();
});

describe('BrowserHandoffScreen (#1126)', () => {
  it('адрес уходит приложению сам и ровно один раз; стартовая заставка снята', () => {
    const href = nextHref();
    vi.stubGlobal('fetch', stubFetch(404, {}));
    const splash = document.createElement('div');
    splash.id = 'nodus-boot-splash';
    document.body.append(splash);
    mount(href);

    expect(document.getElementById('nodus-boot-splash')).toBeNull();
    expect(screen.getByText('Эта ссылка открывается в приложении Nodus')).toBeTruthy();
    expect(screen.getByText('Корпоративный портал')).toBeTruthy();
    expect(launched()).toEqual([handoffDeepLink(href)]);
  });

  it('«Открыть в приложении» повторяет запуск по клику', () => {
    const href = nextHref();
    vi.stubGlobal('fetch', stubFetch(404, {}));
    mount(href);

    fireEvent.click(screen.getByRole('button', { name: 'Открыть в приложении' }));
    expect(launched()).toEqual([handoffDeepLink(href), handoffDeepLink(href)]);
  });

  it('«Открыть в браузере» — запасной вход в веб-версию', () => {
    const href = nextHref();
    vi.stubGlobal('fetch', stubFetch(404, {}));
    const { onOpenInBrowser } = mount(href);

    fireEvent.click(screen.getByRole('button', { name: 'Открыть в браузере' }));
    expect(onOpenInBrowser).toHaveBeenCalledTimes(1);
    expect(launched()).toHaveLength(1);
  });

  it('нет раздачи установщика — действия «Скачать» нет', async () => {
    vi.stubGlobal('fetch', stubFetch(404, {}));
    mount(nextHref());

    await waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(screen.queryByRole('link', { name: 'Скачать приложение' })).toBeNull();
  });

  it('есть раздача — ссылка на установщик для ещё не установивших', async () => {
    vi.stubGlobal('fetch', stubFetch(200, MANIFEST));
    mount(nextHref());

    const link = await screen.findByRole('link', { name: 'Скачать приложение' });
    expect(link.getAttribute('href')).toBe(INSTALLER);
    expect(screen.getByText('Приложение ещё не установлено?')).toBeTruthy();
  });
});
