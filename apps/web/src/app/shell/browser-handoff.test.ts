// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  allowBrowserSession,
  HANDOFF_ALLOW_KEY,
  handoffDeepLink,
  handoffHrefOf,
  isMobileBrowser,
  launchExternal,
  launchExternalOnce,
  needsHandoff,
} from './browser-handoff.js';

/**
 * Мост «браузер → приложение» (#1126): решение о передаче адреса приложению
 * чистое (окно подставное), запуск протокола — скрытым фреймом.
 */

const CONV = '00000000-0000-4000-8000-000000000001';
const MESSAGE = `https://nodus.by/chat/direct/${CONV}?message=25`;
const DESKTOP_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0 Safari/537.36';

function browser(
  href: string,
  overrides: { userAgent?: string; mobile?: boolean; allowed?: boolean } = {},
) {
  return {
    location: { href },
    navigator: {
      userAgent: overrides.userAgent ?? DESKTOP_UA,
      userAgentData: { mobile: overrides.mobile },
    },
    sessionStorage: {
      getItem: (key: string) => (overrides.allowed && key === HANDOFF_ALLOW_KEY ? '1' : null),
    },
  };
}

function decision(href: string, env: Partial<Parameters<typeof needsHandoff>[0]> = {}): boolean {
  return needsHandoff({
    inShell: false,
    href,
    mobile: false,
    automation: false,
    allowed: false,
    ...env,
  });
}

beforeEach(() => {
  delete window.nodusDesktop;
});

afterEach(() => {
  delete window.nodusDesktop;
  vi.useRealTimers();
  document.body.replaceChildren();
});

describe('needsHandoff', () => {
  it('ссылка на портал в обычном браузере уходит приложению', () => {
    expect(decision(MESSAGE)).toBe(true);
    expect(decision('https://nodus.by/')).toBe(true);
    expect(decision('https://nodus.by/tasks?cards=task:11111111-1111-4111-8111-111111111111')).toBe(
      true,
    );
    // Адрес в локальной сети — тоже портал, а не петля.
    expect(decision('http://192.168.1.5:3000/tasks')).toBe(true);
  });

  it('в оболочке, на телефоне, в автоматизации и после «Открыть в браузере» — нет', () => {
    expect(decision(MESSAGE, { inShell: true })).toBe(false);
    expect(decision(MESSAGE, { mobile: true })).toBe(false);
    expect(decision(MESSAGE, { automation: true })).toBe(false);
    expect(decision(MESSAGE, { allowed: true })).toBe(false);
  });

  it('адреса разработки (петля) — веб-версия как была', () => {
    for (const href of [
      'http://localhost:3000/',
      'http://localhost:5173/tasks',
      'http://127.0.0.1:4173/',
      'http://[::1]:3000/',
      'http://sub.localhost/',
      'http://0.0.0.0:3000/',
    ]) {
      expect(decision(href), href).toBe(false);
    }
  });

  it('вход, приглашение, сброс пароля, API и файлы остаются браузеру', () => {
    for (const path of [
      '/login',
      '/invite/abc123',
      '/reset/abc123',
      '/api/v1/tasks',
      '/desktop/latest.json',
    ]) {
      expect(decision(`https://nodus.by${path}`), path).toBe(false);
    }
  });

  it('не http(s) и мусор — нет', () => {
    expect(decision('file:///C:/portal/index.html')).toBe(false);
    expect(decision('about:blank')).toBe(false);
    expect(decision('not a url')).toBe(false);
  });
});

describe('isMobileBrowser', () => {
  it('флаг Chromium или телефонный User-Agent', () => {
    expect(isMobileBrowser({ userAgent: 'Mozilla/5.0 (Linux; Android 14)' })).toBe(true);
    expect(isMobileBrowser({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0)' })).toBe(true);
    expect(isMobileBrowser({ userAgent: DESKTOP_UA, mobile: true })).toBe(true);
    expect(isMobileBrowser({ userAgent: DESKTOP_UA, mobile: false })).toBe(false);
  });
});

describe('handoffDeepLink', () => {
  it('адрес кодируется целиком и читается обратно без потерь', () => {
    const deepLink = handoffDeepLink(`${MESSAGE}#msg-25&x=1`);
    expect(deepLink.startsWith('nodus://open?url=')).toBe(true);
    expect(new URL(deepLink).searchParams.get('url')).toBe(`${MESSAGE}#msg-25&x=1`);
  });
});

describe('handoffHrefOf', () => {
  it('браузер: возвращает адрес, который надо передать', () => {
    expect(handoffHrefOf(browser(MESSAGE))).toBe(MESSAGE);
  });

  it('оболочка: адрес уже в приложении', () => {
    window.nodusDesktop = {} as typeof window.nodusDesktop;
    expect(handoffHrefOf(browser(MESSAGE))).toBeNull();
  });

  it('«Открыть в браузере» запоминается на вкладку', () => {
    window.sessionStorage.removeItem(HANDOFF_ALLOW_KEY);
    expect(handoffHrefOf(browser('https://nodus.by/tasks'))).toBe('https://nodus.by/tasks');
    allowBrowserSession();
    expect(window.sessionStorage.getItem(HANDOFF_ALLOW_KEY)).toBe('1');
    const nav = window.navigator;
    expect(
      handoffHrefOf({
        location: { href: 'https://nodus.by/tasks' },
        navigator: nav,
        sessionStorage: window.sessionStorage,
      }),
    ).toBeNull();
  });

  it('хранилище недоступно — решение принимается без него', () => {
    const win = browser('https://nodus.by/tasks');
    expect(
      handoffHrefOf({
        ...win,
        sessionStorage: {
          getItem: () => {
            throw new Error('denied');
          },
        },
      }),
    ).toBe('https://nodus.by/tasks');
  });
});

describe('запуск протокола', () => {
  it('launchExternal — скрытый фрейм, страница остаётся на месте', () => {
    vi.useFakeTimers();
    launchExternal('nodus://open?url=https%3A%2F%2Fnodus.by%2Ftasks');

    const frame = document.querySelector('iframe');
    expect(frame?.getAttribute('src')).toBe('nodus://open?url=https%3A%2F%2Fnodus.by%2Ftasks');
    expect(frame?.getAttribute('aria-hidden')).toBe('true');
    expect(frame?.style.position).toBe('fixed');
    expect(window.location.href).not.toContain('nodus://');

    vi.advanceTimersByTime(10_000);
    expect(document.querySelector('iframe')).toBeNull();
  });

  it('launchExternalOnce — один автозапуск на адрес, другой адрес запускается', () => {
    const first = handoffDeepLink('https://nodus.by/tasks?once=1');
    const second = handoffDeepLink('https://nodus.by/tasks?once=2');

    launchExternalOnce(first);
    launchExternalOnce(first);
    expect(document.querySelectorAll('iframe')).toHaveLength(1);

    launchExternalOnce(second);
    expect(document.querySelectorAll('iframe')).toHaveLength(2);
  });
});
