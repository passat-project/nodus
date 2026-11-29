/* global window */
import { chromium } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import users from './e2e-users.json' with { type: 'json' };

/**
 * Кадры #863 на полноценной песочнице :4173 (non-mock, night-БД): «Создать
 * задачу» из сообщения — меню, окно с чистой цитатой и компактной ссылкой
 * «Открыть сообщение в чате», создание, переход по ссылке. Обе темы.
 *   NODUS_BASE_URL=http://127.0.0.1:4173 node tests/e2e/863-shots.mjs
 */
const base = (process.env.NODUS_BASE_URL ?? 'http://127.0.0.1:4173').replace(/\/$/, '');
const out = process.argv[2] ?? 'docs/pr-assets/863';
const USER = users.nightA;
mkdirSync(out, { recursive: true });

// Беседа и живое сообщение — из night-БД через REST (без UI-поиска по списку).
const login = await fetch(`${base}/api/v1/auth/login`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ email: USER.email, password: USER.password }),
}).then((r) => r.json());
const auth = { authorization: `Bearer ${login.accessToken}` };
const list = await fetch(`${base}/api/v1/chat/conversations?limit=30`, { headers: auth }).then(
  (r) => r.json(),
);
let conversation;
let message;
for (const item of list.items) {
  const page = await fetch(`${base}/api/v1/chat/conversations/${item.id}/messages?limit=30`, {
    headers: auth,
  }).then((r) => r.json());
  const found = page.items.find((m) => m.text?.trim() && !m.deletedAt);
  if (found) {
    conversation = item;
    message = found;
    break;
  }
}
if (!conversation || !message) throw new Error('в night-БД нет беседы с текстовым сообщением');
console.log(`conversation ${conversation.id} (${conversation.type}), message ${message.id}`);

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
    await page.goto(`${base}/login`);
    await page.getByLabel('Рабочая почта').fill(USER.email);
    await page.getByLabel('Пароль').fill(USER.password);
    await page.getByRole('button', { name: 'Войти' }).click();
    await page.waitForURL(/\/home/, { timeout: 30_000 });
    await page.goto(`${base}/chat/${conversation.id}`);
    const row = page.locator(`[data-message-key="${message.clientMessageId}"]`);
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
    const sourceLink = dialog.getByRole('link', { name: 'Открыть сообщение в чате' });
    await sourceLink.waitFor({ timeout: 10_000 });
    const createdToast = page.locator('[data-sonner-toast]', { hasText: 'Задача создана' });
    await page.waitForTimeout(400);
    if ((await createdToast.count()) > 0) {
      throw new Error(`[${theme}] задача создана ДО нажатия «Создать»`);
    }
    await page.screenshot({ path: `${out}/window-${theme}.png` });

    const value = await description.inputValue();
    console.log(`[${theme}] description:\n${value}`);
    if (!value.includes('Задача создана на основе сообщения:')) {
      throw new Error(`[${theme}] нет шапки описания`);
    }
    if (/https?:\/\//.test(value)) throw new Error(`[${theme}] в поле описания остался URL`);

    const url = await sourceLink.getAttribute('href');
    if (!url || !url.includes(message.id)) throw new Error(`[${theme}] нет ссылки на сообщение`);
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

    const jump = await ctx.newPage();
    await jump.route('**/version.json', (route) => route.fulfill({ json: { version: '0.0.0' } }));
    await jump.goto(url);
    const target = jump.locator(`[data-message-id="${message.id}"]`).first();
    await target.waitFor({ timeout: 20_000 });
    await jump.waitForTimeout(600);
    await jump.screenshot({ path: `${out}/jump-${theme}.png` });
    await jump.close();
    await ctx.close();
  }
} finally {
  await browser.close();
}
