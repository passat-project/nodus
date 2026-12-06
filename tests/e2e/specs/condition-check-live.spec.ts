import { expect, test, type Page } from '@playwright/test';
import { ADMIN } from '../e2e-users.js';

/**
 * Живой e2e проверки кнопки (#635, окно настроек — #1076): проверка по
 * записям «хотя бы одна подзадача» с запретом обхода на кнопке из «В работе»
 * маршрута «Стандартный» → в редакторе строка «Проверки» несёт причину, окно
 * по центру показывает карточку проверки → в карточке задачи без подзадач
 * кнопка не пускает и называет причину, статус не меняется → маршрут
 * возвращается к исходному документу.
 *
 *   E2E_LIVE_API=1 NODUS_BASE_URL=http://127.0.0.1:4173
 *   npx playwright test specs/condition-check-live.spec.ts
 */

const LIVE = Boolean(process.env.E2E_LIVE_API);
const BASE = process.env.NODUS_BASE_URL ?? 'http://127.0.0.1:4173';
const API = `${BASE}/api/v1`;

interface Transition {
  id: string;
  name: string;
  fromStageId: string | null;
  rules: { validators: { kind: string; title?: string }[] };
}
interface RouteDetail {
  version: number;
  document: { stages: { id: string; name: string }[]; transitions: Transition[] };
}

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

test.describe('проверка кнопки: окно настроек → карточка задачи (#635, #1076)', () => {
  test.skip(!LIVE, 'Пропущено: задай E2E_LIVE_API=1 и NODUS_BASE_URL на живую сборку');

  test('проверка не пускает и называет причину; статус не меняется', async ({ page }) => {
    test.setTimeout(180_000);
    const token = await apiLogin();
    const types = await call<{ id: string; code: string | null; workflowId: string }[]>(
      token,
      'GET',
      '/workflows/types',
    );
    const standard = types.find((type) => type.code === 'task')!;
    const detail = await call<RouteDetail>(token, 'GET', `/workflows/${standard.workflowId}`);
    const inProgress = detail.document.stages.find((stage) => stage.name === 'В работе')!;
    const button = detail.document.transitions.find((t) => t.fromStageId === inProgress.id)!;
    const reason = `E2E: нет подзадач ${Date.now() % 100_000}`;
    const check = {
      kind: 'records',
      title: reason,
      query: { subject: { kind: 'subtasks' }, where: [], quantifier: 'any' },
      override: { mode: 'forbidden', extraUserIds: [] },
    };
    await call(token, 'POST', `/workflows/${standard.workflowId}/publish`, {
      baseVersion: detail.version,
      document: {
        ...detail.document,
        transitions: detail.document.transitions.map((t) =>
          t.id === button.id
            ? { ...t, rules: { ...t.rules, validators: [...t.rules.validators, check] } }
            : t,
        ),
      },
      migrations: [],
    });

    try {
      await loginUi(page);
      // 1. Редактор: панель кнопки — навигация, строка «Проверки» со сводкой;
      //    окно по центру показывает карточку проверки с причиной.
      await page.goto(`/automation?tab=processes&type=${standard.id}`);
      await page.locator('.react-flow').getByText(button.name, { exact: true }).first().click();
      const row = page.getByRole('button', { name: new RegExp(`^Проверки.*${reason}`) });
      await expect(row).toBeVisible({ timeout: 20_000 });
      await row.click();
      const settings = page.getByRole('dialog', { name: `Кнопка «${button.name}»` });
      await expect(settings).toBeVisible();
      await expect(settings.getByRole('textbox', { name: 'Подпись причины' })).toHaveValue(reason);
      await settings.getByRole('button', { name: 'Закрыть' }).click();
      await expect(settings).toBeHidden();

      // 2. Задача без подзадач в «В работе»: кнопка не пускает и называет причину.
      const me = await call<{ id: string }>(token, 'GET', '/auth/me');
      const title = `E2E проверка ${Date.now() % 100_000}`;
      const task = await call<{ id: string }>(token, 'POST', '/tasks', {
        title,
        stageId: inProgress.id,
        assigneeId: me.id,
      });
      await page.goto('/tasks?view=list');
      await page.getByText('Все доступные').click();
      await page.getByText(title).click();
      const press = page.getByRole('button', { name: button.name }).first();
      await expect(press).toBeVisible({ timeout: 20_000 });
      await press.click();
      await expect(page.getByText(reason).first()).toBeVisible({ timeout: 20_000 });
      const after = await call<{ stage: { name: string } }>(token, 'GET', `/tasks/${task.id}`);
      expect(after.stage.name).toBe('В работе');
    } finally {
      // 3. Маршрут — к исходному: снимаем только свою проверку (по причине).
      const fresh = await call<RouteDetail>(token, 'GET', `/workflows/${standard.workflowId}`);
      await call(token, 'POST', `/workflows/${standard.workflowId}/publish`, {
        baseVersion: fresh.version,
        document: {
          ...fresh.document,
          transitions: fresh.document.transitions.map((t) => ({
            ...t,
            rules: {
              ...t.rules,
              validators: t.rules.validators.filter((v) => v.title !== reason),
            },
          })),
        },
        migrations: [],
      });
    }
  });
});
