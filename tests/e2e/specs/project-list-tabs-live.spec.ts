import { expect, test, type Page } from '@playwright/test';
import { ADMIN } from '../e2e-users.js';

/**
 * Живой e2e вкладки-списка проекта (#435, #1076) — путь пользователя
 * целиком, где ломалось: создать список без настроек → таблица с колонками
 * (не пустые строки) → «Список ▾ → Настроить» и переименовать → после reload
 * на месте → удалить ТОЛЬКО через подтверждение → «Вернуть» из тоста.
 *
 * Требует песочницу live-stack (:4173, non-mock):
 *   E2E_LIVE_API=1 NODUS_BASE_URL=http://127.0.0.1:4173
 *   npx playwright test specs/project-list-tabs-live.spec.ts
 */

const LIVE = Boolean(process.env.E2E_LIVE_API);
const BASE_URL = process.env.NODUS_BASE_URL ?? 'http://127.0.0.1:4173';
const API = `${BASE_URL}/api/v1`;

test.skip(!LIVE, 'Пропущено: задай E2E_LIVE_API=1 и NODUS_BASE_URL на живую сборку (без моков)');

async function apiLogin(): Promise<string> {
  const res = await fetch(`${API}/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: ADMIN.email, password: ADMIN.password }),
  });
  expect(res.status, 'login').toBe(200);
  return ((await res.json()) as { accessToken: string }).accessToken;
}

async function call<T>(token: string, method: string, path: string, data?: unknown): Promise<T> {
  const res = await fetch(`${API}${path}`, {
    method,
    // content-type только с телом: пустое тело с application/json Fastify
    // отклоняет 400 (DELETE).
    headers: {
      authorization: `Bearer ${token}`,
      ...(data === undefined ? {} : { 'content-type': 'application/json' }),
      'Idempotency-Key': crypto.randomUUID(),
    },
    body: data === undefined ? undefined : JSON.stringify(data),
  });
  expect(res.status, `${method} ${path} → ${res.status}`).toBeLessThan(300);
  return (res.status === 204 ? undefined : await res.json()) as T;
}

async function loginUi(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByLabel('Рабочая почта').fill(ADMIN.email);
  await page.getByLabel('Пароль').fill(ADMIN.password);
  await page.getByRole('button', { name: 'Войти' }).click();
  await expect(page).toHaveURL(/\/home$/);
}

test('вкладка-список: создать, колонки, настроить, reload, удалить с подтверждением, вернуть', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const token = await apiLogin();
  await call(token, 'PUT', '/me/preferences', { preferences: {} });
  const projects = await call<{ items: { id: string }[] }>(token, 'GET', '/projects?limit=1');
  const projectId = projects.items[0]!.id;
  const name = `E2E список ${Date.now() % 100_000}`;

  try {
    await loginUi(page);
    await page.goto(`/projects?cards=project:${projectId}`);

    // 1. «+» → «Новый список»: только название, без настроек.
    await page.getByRole('button', { name: 'Вкладки' }).first().click();
    await page.getByRole('menuitem', { name: 'Новый список' }).click();
    const dialog = page.getByRole('dialog', { name: 'Новый список' });
    await dialog.getByPlaceholder('Например, Переработки').fill(name);
    await dialog.getByRole('button', { name: 'Создать список' }).click();
    await expect(dialog).toBeHidden();

    // 2. Вкладка открыта, у таблицы есть колонки (регрессия «пустых строк»).
    const tab = page.getByRole('tab', { name });
    await expect(tab).toBeVisible({ timeout: 15_000 });
    await tab.click();
    await expect(page.getByRole('columnheader').first()).toBeVisible({ timeout: 15_000 });

    // 3. «Список ▾ → Настроить список…»: переименовать.
    await page.getByRole('button', { name: /^Список/ }).click();
    await page.getByRole('menuitem', { name: 'Настроить список…' }).click();
    const edit = page.getByRole('dialog', { name: 'Редактирование списка' });
    await edit.getByPlaceholder('Например, Переработки').fill(`${name} 2`);
    await edit.getByRole('button', { name: 'Сохранить изменения' }).click();
    const renamed = page.getByRole('tab', { name: `${name} 2` });
    await expect(renamed).toBeVisible({ timeout: 15_000 });

    // 4. После reload — на месте.
    await page.reload();
    await expect(page.getByRole('tab', { name: `${name} 2` })).toBeVisible({ timeout: 15_000 });
    await page.getByRole('tab', { name: `${name} 2` }).click();

    // 5. Удаление — только через подтверждение; «Отмена» ничего не удаляет.
    await page.getByRole('button', { name: /^Список/ }).click();
    await page.getByRole('menuitem', { name: 'Удалить список…' }).click();
    const confirm = page.getByRole('dialog', { name: 'Удалить список?' });
    await confirm.getByRole('button', { name: 'Отмена' }).click();
    await expect(page.getByRole('tab', { name: `${name} 2` })).toBeVisible();
    await page.getByRole('button', { name: /^Список/ }).click();
    await page.getByRole('menuitem', { name: 'Удалить список…' }).click();
    await page
      .getByRole('dialog', { name: 'Удалить список?' })
      .getByRole('button', { name: 'Удалить' })
      .click();
    await expect(page.getByRole('tab', { name: `${name} 2` })).toBeHidden({ timeout: 15_000 });

    // 6. «Вернуть» из тоста — список снова на месте.
    await page
      .getByRole('region', { name: /Notifications/ })
      .getByRole('button', { name: 'Вернуть', exact: true })
      .click();
    await expect(page.getByRole('tab', { name: `${name} 2` })).toBeVisible({ timeout: 15_000 });
  } finally {
    const views = await call<{ id: string; name: string }[]>(
      token,
      'GET',
      `/views?projectId=${projectId}`,
    );
    for (const view of views.filter((v) => v.name.startsWith(name))) {
      await call(token, 'DELETE', `/views/${view.id}`);
    }
  }
});
