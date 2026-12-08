/* global window */
import { chromium } from '@playwright/test';
import { mkdirSync } from 'node:fs';

import users from './e2e-users.json' with { type: 'json' };

/**
 * Кадры #1325: строка «Обновить приложение» в мобильном «Меню» установленного
 * PWA (обе темы). Не тест — предпросмотр для владельца на песочнице.
 *   NODUS_BASE_URL=http://127.0.0.1:4173 node 1325-pwa-menu-shots.mjs
 */
const base = (process.env.NODUS_BASE_URL ?? '').replace(/\/$/, '');
if (!base)
  throw new Error('задайте NODUS_BASE_URL — адрес песочницы, например http://127.0.0.1:4173');
const out = 'docs/pr-assets/1325';
const USER = users.nightA;
mkdirSync(out, { recursive: true });

const browser = await chromium.launch();
try {
  for (const theme of ['light', 'dark']) {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    await ctx.addInitScript((t) => {
      window.localStorage.setItem(
        'nodus-shell-v1',
        JSON.stringify({ state: { theme: t, menuCollapsed: false }, version: 1 }),
      );
      // Установленное PWA: isStandalonePwa() включает строку ручного обновления.
      const nativeMatchMedia = window.matchMedia.bind(window);
      window.matchMedia = (query) => {
        if (
          query.includes('display-mode: standalone') ||
          query.includes('display-mode: minimal-ui')
        ) {
          return {
            matches: true,
            media: query,
            onchange: null,
            addListener() {},
            removeListener() {},
            addEventListener() {},
            removeEventListener() {},
            dispatchEvent: () => false,
          };
        }
        return nativeMatchMedia(query);
      };
    }, theme);
    const page = await ctx.newPage();
    await page.route('**/version.json', (route) => route.fulfill({ json: { version: '0.0.0' } }));
    await page.goto(`${base}/login`);
    await page.getByLabel('Рабочая почта').fill(USER.email);
    await page.getByLabel('Пароль').fill(USER.password);
    await page.getByRole('button', { name: 'Войти' }).click();
    await page.waitForURL(/\/home/, { timeout: 30_000 });
    await page.goto(`${base}/menu`);
    const row = page.getByText('Обновить приложение').first();
    await row.waitFor({ timeout: 20_000 });
    await row.scrollIntoViewIfNeeded();
    await page.waitForTimeout(500);
    await page.screenshot({ path: `${out}/menu-${theme}.png` });

    const section = page.locator('section', { hasText: 'Приложение' }).last();
    const box = await section.boundingBox();
    await page.screenshot({
      path: `${out}/app-section-${theme}.png`,
      clip: box
        ? {
            x: 0,
            y: Math.max(0, box.y - 12),
            width: 390,
            height: Math.min(844 - Math.max(0, box.y - 12), box.height + 24),
          }
        : undefined,
    });
    console.log('shot', theme);
    await ctx.close();
  }
} finally {
  await browser.close();
}
