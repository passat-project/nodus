/* global window, PopStateEvent */
import { chromium } from '@playwright/test';
import users from './e2e-users.json' with { type: 'json' };

/**
 * Кадры второй пачки (#1092 скрытые чаты в поиске и подсказка после «Скрыть»,
 * #1095 предпросмотр стикера) на песочнице :4173 (non-mock, night-БД), обе
 * темы. Данные — настоящие беседы night-a: скрывается и возвращается одна.
 * Не тест — предпросмотр для владельца.
 */
const base = 'http://127.0.0.1:4173';
const out = 'docs/pr-assets/1092';
const USER = users.nightA;

const login = await fetch(`${base}/api/v1/auth/login`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ email: USER.email, password: USER.password }),
}).then((r) => r.json());
const auth = { authorization: `Bearer ${login.accessToken}`, 'content-type': 'application/json' };
const api = (path, init = {}) =>
  fetch(`${base}/api/v1${path}`, { ...init, headers: { ...auth, ...init.headers } }).then((r) =>
    r.ok ? r.json().catch(() => ({})) : Promise.reject(new Error(`${r.status} ${path}`)),
  );
const patchHidden = (id, hidden) =>
  api(`/chat/conversations/${id}`, {
    method: 'PATCH',
    headers: { 'idempotency-key': crypto.randomUUID() },
    body: JSON.stringify({ hidden }),
  });

const list = await api('/chat/conversations?limit=50');
const group = list.items.find((c) => c.type === 'group' && c.title);
const other = list.items.find((c) => c.id !== group?.id && c.type === 'group' && c.title);
if (!group) throw new Error('нет группы у night-a');
await patchHidden(group.id, true);

const browser = await chromium.launch();
try {
  for (const theme of ['light', 'dark']) {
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
    await page.evaluate(() => {
      window.history.pushState({}, '', '/chat');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    const search = page.getByPlaceholder(/Найти|Поиск/).first();
    await search.waitFor({ timeout: 20_000 });
    await search.fill(group.title.slice(0, 12));
    await page.getByText(group.title).first().waitFor({ timeout: 15_000 });
    await page.waitForTimeout(400);
    await page.screenshot({
      path: `${out}/hidden-search-${theme}.png`,
      clip: { x: 0, y: 0, width: 760, height: 520 },
    });
    if (other) {
      await search.fill(other.title.slice(0, 20));
      await page.getByText(other.title).first().click({ button: 'right' });
      await page.getByRole('menuitem', { name: 'Скрыть' }).click({ timeout: 5000 });
      const toast = page.locator('[data-sonner-toast]').filter({ hasText: /Чат скрыт/ });
      await toast.waitFor({ timeout: 8000 });
      await page.waitForTimeout(600);
      const box = await toast.boundingBox();
      await page.screenshot({
        path: `${out}/hide-toast-${theme}.png`,
        clip: box
          ? {
              x: Math.max(0, box.x - 24),
              y: Math.max(0, box.y - 24),
              width: box.width + 48,
              height: box.height + 48,
            }
          : undefined,
      });
      await page
        .getByRole('button', { name: 'Отменить' })
        .click({ timeout: 5000 })
        .catch(() => undefined);
    }
    await ctx.close();
  }
} finally {
  await browser.close();
  await patchHidden(group.id, false).catch(() => undefined);
  if (other) await patchHidden(other.id, false).catch(() => undefined);
}
console.log('ok', group.title);
