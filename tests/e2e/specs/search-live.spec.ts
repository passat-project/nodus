import { expect, test, type Page } from '@playwright/test';
import { ADMIN } from '../e2e-users.js';

/**
 * Живой e2e поиска (#952, критичный путь): Ctrl+K → запрос → строка выдачи →
 * открытие результата. Идёт против песочницы без моков; индекс должен быть
 * наполнен — перед прогоном `pnpm search:reindex` (DATABASE_URL песочницы
 * `nodus_night`, план P4).
 *
 *   E2E_LIVE_API=1 NODUS_BASE_URL=http://127.0.0.1:4173 \
 *     npx playwright test specs/search-live.spec.ts
 *
 * Запрос — имя сидового администратора: сотрудник есть в любой чистой БД,
 * выдача не зависит от демо-контента задач/писем.
 */
const LIVE = Boolean(process.env.E2E_LIVE_API);

test.skip(!LIVE, 'Пропущено: задай E2E_LIVE_API=1 и NODUS_BASE_URL на живую сборку (без моков)');

async function loginUi(page: Page, email: string, password: string): Promise<void> {
  await page.goto('/');
  await expect(page).toHaveURL(/\/login$/);
  await page.getByLabel('Рабочая почта').fill(email);
  await page.getByLabel('Пароль').fill(password);
  await page.getByRole('button', { name: 'Войти' }).click();
  await expect(page).toHaveURL(/\/home$/);
  // Дожидаемся монтирования оболочки AppShell (иначе Ctrl+K уйдёт до регистрации
  // глобального слушателя keydown в useEffect оболочки).
  await expect(page.locator('[data-topbar]')).toBeVisible();
}

test.describe('живой поиск по порталу (#952)', () => {
  test('Ctrl+K находит сотрудника, открывает карточку, Esc закрывает окно', async ({ page }) => {
    await loginUi(page, ADMIN.email, ADMIN.password);
    await page.keyboard.press('Control+k');
    // Якорь окна — команда cmdk: у карточки результата тоже role=dialog
    // (data-card-surface), поэтому страничный getByRole('dialog') неоднозначен.
    const search = page.locator('[data-slot="command"]');
    await expect(search).toBeVisible();

    // Поле поиска — якорь слота command-input внутри окна Ctrl+K.
    const input = search.locator('[data-slot="command-input"]');
    await input.fill('Администратор');

    // Строка выдачи: заголовок результата-сотрудника (ФИО сидового админа).
    const firstRow = search.getByRole('option').first();
    await expect(firstRow).toBeVisible({ timeout: 10_000 });

    // Esc закрывает окно и не теряет фокус со страницы.
    await page.keyboard.press('Escape');
    await expect(search).toBeHidden();

    // Esc закрывает окно; повторное открытие — чистое поле (вердикт
    // владельца 18.11.2026: запрос не переживает закрытие) → вводим снова
    // и кликаем первый результат: карточка открывается, окно закрывается.
    await page.keyboard.press('Control+k');
    const reopened = page.locator('[data-slot="command"]');
    await expect(reopened).toBeVisible();
    const reopenedInput = reopened.locator('[data-slot="command-input"]');
    await expect(reopenedInput).toHaveValue('');
    await reopenedInput.fill('Администратор');
    await expect(reopened.getByRole('option').first()).toBeVisible({ timeout: 10_000 });
    await reopened.getByRole('option').first().click();
    await expect(reopened).toBeHidden();
    await expect(page.locator('[data-card-surface]')).toBeVisible();
  });

  test('крестик очищает запрос, сбрасывает серые фасеты, Escape закрывает окно', async ({
    page,
  }) => {
    await loginUi(page, ADMIN.email, ADMIN.password);
    await page.keyboard.press('Control+k');
    // Единый якорь окна Ctrl+K: data-slot="command" не конфликтует с role="dialog" карточек (#1264).
    const search = page.locator('[data-slot="command"]');
    await expect(search).toBeVisible();

    const input = search.locator('[data-slot="command-input"]');
    await input.fill('Админ');
    // Дожидаемся реальной выдачи и фасетов до очистки, чтобы проверить сброс серых пилюль (#1264).
    await expect(search.getByRole('option').first()).toBeVisible({ timeout: 10_000 });
    const pills = search.getByRole('checkbox');
    await expect(pills.first()).toBeVisible();

    await search.getByRole('button', { name: 'Очистить запрос' }).click();
    await expect(input).toHaveValue('');
    // Окно осталось открытым — очистка не закрывает поиск; выдача и приглушённые фасеты сброшены.
    await expect(search).toBeVisible();
    await expect(search.getByRole('option')).toHaveCount(0);
    const pillCount = await pills.count();
    expect(pillCount).toBeGreaterThan(0);
    for (let i = 0; i < pillCount; i += 1) {
      await expect(pills.nth(i)).not.toHaveClass(/text-muted-foreground\/55/);
    }

    await page.keyboard.press('Escape');
    await expect(search).toBeHidden();
  });
});
