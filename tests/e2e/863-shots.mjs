/* global window */
import { chromium } from '@playwright/test';
import { mkdirSync } from 'node:fs';

/**
 * Кадры #863: «Создать задачу» из сообщения — пункт меню и окно создания с
 * заполненным описанием (шапка + цитата + ссылка). Контур — dev :5173 (моки
 * chat/tasks из .env); non-mock :4173 занят чужим процессом, поэтому UI-срез
 * снят на моковом контуре владельца. Обе темы.
 */
const base = 'http://localhost:5173';
const out = process.argv[2] ?? 'docs/pr-assets/863';
const MESSAGE_ID = 'b0000000-0000-4000-8000-000000000004';
mkdirSync(out, { recursive: true });

const browser = await chromium.launch();
try {
  for (const theme of process.env.THEME ? [process.env.THEME] : ['light', 'dark']) {
    const ctx = await browser.newContext({ viewport: { width: 1400, height: 860 } });
    await ctx.addInitScript((t) => {
      window.localStorage.setItem(
        'nodus-shell-v1',
        JSON.stringify({ state: { theme: t, menuCollapsed: false }, version: 1 }),
      );
    }, theme);
    const page = await ctx.newPage();
    await page.route('**/version.json', (route) => route.fulfill({ json: { version: '0.0.0' } }));

    await page.goto(`${base}/`);
    if (page.url().includes('/login')) {
      await page.getByLabel('Рабочая почта').fill('demo@passatproekt.by');
      await page.getByLabel('Пароль').fill('demo');
      await page.getByRole('button', { name: 'Войти' }).click();
      await page.waitForURL(/\/$/);
    }
    await page.goto(`${base}/chat`);
    await page.getByText('BIM-команда', { exact: true }).first().click();
    const row = page.locator('[data-message-key="demo-4"]');
    await row.waitFor({ timeout: 20_000 });
    await row.click({ button: 'right' });
    const item = page.getByRole('menuitem', { name: 'Создать задачу' });
    await item.waitFor({ timeout: 10_000 });
    await page.screenshot({ path: `${out}/menu-${theme}.png` });

    await item.click();
    const dialog = page.locator('[data-slot="dialog-content"]');
    await dialog.waitFor({ timeout: 10_000 });
    const description = dialog.locator('textarea').first();
    await description.waitFor({ timeout: 10_000 });
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${out}/window-${theme}.png` });

    // Окно открыто — задачи ещё нет: мгновенного создания не случилось.
    const createdToast = page.locator('[data-sonner-toast]', { hasText: 'Задача создана' });
    await page.waitForTimeout(400);
    if ((await createdToast.count()) > 0) {
      throw new Error(`[${theme}] задача создана ДО нажатия «Создать»`);
    }
    const value = await description.inputValue();
    console.log(`[${theme}] description:\n${value}`);
    if (!value.includes('Задача создана на основе сообщения:')) {
      throw new Error(`[${theme}] нет шапки описания`);
    }
    if (!value.includes('> Кто тестировал SmartCon на 2026-м Revit? Есть нюансы с API.')) {
      throw new Error(`[${theme}] нет цитаты сообщения`);
    }
    const url = value.match(/https?:\/\/\S+/)?.[0];
    if (!url || !url.includes(MESSAGE_ID)) {
      throw new Error(`[${theme}] нет ссылки на сообщение`);
    }
    console.log(`[${theme}] link: ${url}`);

    const createdResponse = page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        new URL(response.url()).pathname.endsWith('/tasks'),
      { timeout: 10_000 },
    );
    await dialog.getByRole('button', { name: 'Создать', exact: true }).click();
    await createdResponse;
    await createdToast.first().waitFor({ timeout: 10_000 });
    await dialog.waitFor({ state: 'hidden', timeout: 10_000 });
    await page.screenshot({ path: `${out}/created-${theme}.png` });

    // Ссылка-связка: открыть в том же контексте и убедиться, что лента
    // докрутилась к сообщению и подсветила его.
    const jump = await ctx.newPage();
    await jump.route('**/version.json', (route) => route.fulfill({ json: { version: '0.0.0' } }));
    await jump.goto(url);
    const target = jump.locator('[data-message-key="demo-4"]');
    await target.waitFor({ timeout: 20_000 });
    await jump.waitForTimeout(600);
    await jump.screenshot({ path: `${out}/jump-${theme}.png` });
    await jump.close();
    await ctx.close();
  }
} finally {
  await browser.close();
}
