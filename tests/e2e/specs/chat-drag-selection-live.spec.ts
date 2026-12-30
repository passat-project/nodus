import { expect, test, type Page } from '@playwright/test';
import { ADMIN, SECOND } from '../e2e-users.js';

/**
 * Короткое выделение мышью в композере чата (#2037): Chromium/WebView2
 * схлопывает протяжку ниже порога «клик или драг» (~10 px) между `mouseup` и
 * `click`. Плагин `NodusKeepDragSelection` возвращает выделение в `click`,
 * поэтому первый введённый символ заменяет выделенный фрагмент.
 *
 * Требует живой стек (api + gateway + non-mock web). Запуск:
 *   E2E_LIVE_API=1 NODUS_BASE_URL=http://127.0.0.1:4173 npx playwright test specs/chat-drag-selection-live.spec.ts
 */

const LIVE = Boolean(process.env.E2E_LIVE_API);
const BASE_URL = process.env.NODUS_BASE_URL ?? 'http://127.0.0.1:4173';
const PEER = SECOND;
const RUN = Date.now().toString(36);
const TITLE = `e2e-drag-${RUN}`;

test.skip(!LIVE, 'Пропущено: задай E2E_LIVE_API=1 и NODUS_BASE_URL на живую сборку (без моков)');

async function apiLogin(email: string, password: string): Promise<string> {
  const res = await fetch(`${BASE_URL}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'Idempotency-Key': `e2e-drag-${RUN}-${email}` },
    body: JSON.stringify({ email, password }),
  });
  expect(res.status, `login ${email}`).toBe(200);
  const body = (await res.json()) as { accessToken: string };
  expect(body.accessToken).toBeTruthy();
  return body.accessToken;
}

async function loginUi(page: Page, email: string, password: string): Promise<void> {
  await page.goto('/');
  await expect(page).toHaveURL(/\/login$/);
  await page.getByLabel('Рабочая почта').fill(email);
  await page.getByLabel('Пароль').fill(password);
  await page.getByRole('button', { name: 'Войти' }).click();
  await expect(page).toHaveURL(/\/home$/);
}

/** Координаты символа с индексом `index` в текстовом узле композера. */
async function charBox(page: Page, index: number) {
  return page.evaluate((charIndex) => {
    const composer = document.querySelector('[role="textbox"][aria-multiline="true"]');
    if (!composer) return null;
    const walker = document.createTreeWalker(composer, NodeFilter.SHOW_TEXT);
    let seen = 0;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.textContent ?? '';
      if (charIndex < seen + text.length) {
        const range = document.createRange();
        const local = charIndex - seen;
        range.setStart(node, local);
        range.setEnd(node, local + 1);
        const rect = range.getBoundingClientRect();
        return {
          left: rect.left,
          right: rect.right,
          top: rect.top,
          bottom: rect.bottom,
          midY: (rect.top + rect.bottom) / 2,
        };
      }
      seen += text.length;
    }
    return null;
  }, index);
}

test.describe('короткое выделение мышью в композере чата (#2037)', () => {
  let adminToken: string;
  let conversationId: string;

  test.beforeAll(async () => {
    adminToken = await apiLogin(ADMIN.email, ADMIN.password);
    const users = await fetch(`${BASE_URL}/api/v1/directory/users?limit=100`, {
      headers: { authorization: `Bearer ${adminToken}` },
    });
    const { items } = (await users.json()) as { items: { id: string; email: string }[] };
    const peer = items.find((u) => u.email === PEER.email);
    expect(peer, 'второй пользователь в справочнике').toBeTruthy();

    const created = await fetch(`${BASE_URL}/api/v1/chat/conversations`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${adminToken}`,
        'Idempotency-Key': `e2e-drag-${RUN}-conv`,
      },
      body: JSON.stringify({ type: 'group', title: TITLE, memberIds: [peer!.id] }),
    });
    expect(created.status).toBe(201);
    conversationId = ((await created.json()) as { id: string }).id;
  });

  test('короткая протяжка по символу сохраняет выделение и заменяется вводом', async ({
    browser,
  }) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await loginUi(page, ADMIN.email, ADMIN.password);
    await page.goto(`/chat/${conversationId}`);

    const composer = page.getByRole('textbox', { name: /Написать сообщение/i });
    await expect(composer).toBeVisible();
    await composer.click();
    await page.keyboard.type('Прив1т');
    await expect(composer).toContainText('Прив1т');

    const box = await charBox(page, 4); // символ «1»
    expect(box, 'прямоугольник символа «1»').not.toBeNull();
    const midY = box!.midY;
    // Короткая протяжка ~4 px внутри символа: Chromium считает это кликом.
    await page.mouse.move(box!.left + 1, midY);
    await page.mouse.down();
    await page.mouse.move(box!.left + 5, midY, { steps: 2 });
    await page.mouse.up();

    await expect.poll(() => page.evaluate(() => window.getSelection()?.toString() ?? '')).toBe('1');
    await page.keyboard.type('е');
    await expect(composer).toContainText('Привет');

    // Обычный клик по тексту без выделения ставит каретку.
    await composer.click();
    await page.keyboard.press('Control+A');
    await page.keyboard.press('Backspace');
    await page.keyboard.type('Привет');
    const firstBox = await charBox(page, 0);
    expect(firstBox).not.toBeNull();
    await page.mouse.click(firstBox!.left + 1, firstBox!.midY);
    await expect
      .poll(() => page.evaluate(() => window.getSelection()?.isCollapsed ?? false))
      .toBe(true);

    // Обычный клик внутри существующего выделения схлопывает его, а не восстанавливает (#2037).
    await page.keyboard.press('Control+A');
    await expect
      .poll(() => page.evaluate(() => (window.getSelection()?.toString() ?? '').length))
      .toBeGreaterThan(1);
    await page.waitForTimeout(600); // не двойной клик
    const midBox = await charBox(page, 2);
    expect(midBox).not.toBeNull();
    await page.mouse.click(midBox!.left + 2, midBox!.midY);
    await expect
      .poll(() => page.evaluate(() => window.getSelection()?.isCollapsed ?? false))
      .toBe(true);
    await page.keyboard.type('X');
    const afterClickText = await composer.innerText();
    expect(afterClickText).toContain('X');
    expect(afterClickText.length).toBeGreaterThan(1);

    await context.close();
  });
});
