import { expect, test, type Page } from '@playwright/test';
import { ADMIN } from '../e2e-users.js';

/**
 * Живой регрессионный E2E горизонтального скролла таблиц (#1883, #1836):
 * проверяет в настоящем Chromium (с реальным `pointer-events` и hit-testing),
 * что наведение курсора ровно в центр кликабельной кнопки-стрелки `EdgeHints`
 * запускает плавный горизонтальный скролл, уход мыши его останавливает,
 * а клик по стрелке плавно пролистывает таблицу на ~75% ширины.
 *
 * Требует песочницу live-stack (:4173, non-mock):
 *   E2E_LIVE_API=1 NODUS_BASE_URL=http://127.0.0.1:4173
 *   npx playwright test specs/table-edge-scroll-live.spec.ts
 */

const LIVE = Boolean(process.env.E2E_LIVE_API);

test.skip(!LIVE, 'Пропущено: задай E2E_LIVE_API=1 и NODUS_BASE_URL на живую сборку (без моков)');

/** Выполняет вход в портал под учёткой администратора песочницы. */
async function loginUi(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByLabel('Рабочая почта').fill(ADMIN.email);
  await page.getByLabel('Пароль').fill(ADMIN.password);
  await page.getByRole('button', { name: 'Войти' }).click();
  await expect(page).toHaveURL(/\/home$/);
}

test('таблица: наведение на кнопку-стрелку запускает плавный hover-скролл, клик листает, уход останавливает (#1883)', async ({
  page,
}) => {
  test.setTimeout(60_000);
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  // Узкий десктопный viewport гарантирует горизонтальное переполнение таблицы проектов.
  await page.setViewportSize({ width: 1024, height: 768 });
  await loginUi(page);
  await page.goto('/projects');

  const table = page.getByRole('table').first();
  await expect(table).toBeVisible({ timeout: 15_000 });

  // Убеждаемся, что у таблицы действительно есть горизонтальное переполнение (при необходимости расширяем колонку).
  const ensureOverflow = await table.evaluate((el) => {
    const sheet = el.querySelector<HTMLElement>('[data-table-sheet]');
    if (el.scrollWidth <= el.clientWidth + 40 && sheet) {
      sheet.style.minWidth = `${el.clientWidth + 900}px`;
    }
    el.dispatchEvent(new Event('scroll'));
    return { clientWidth: el.clientWidth, scrollWidth: el.scrollWidth };
  });
  expect(ensureOverflow.scrollWidth).toBeGreaterThan(ensureOverflow.clientWidth + 40);

  // Заходим курсором в область таблицы, чтобы проявились кнопки-стрелки `EdgeHints`.
  const tableBox = await table.boundingBox();
  expect(tableBox).not.toBeNull();
  await page.mouse.move(tableBox!.x + tableBox!.width / 2, tableBox!.y + tableBox!.height / 2);

  const rightBtn = page.locator('[data-edge-hint="right"] button').first();
  await expect(rightBtn).toBeVisible({ timeout: 5_000 });
  const rightBox = await rightBtn.boundingBox();
  expect(rightBox).not.toBeNull();

  // 1. Наводим курсор ровно в геометрический центр правой круглой кнопки-стрелки БЕЗ клика.
  const cx = rightBox!.x + rightBox!.width / 2;
  const cy = rightBox!.y + rightBox!.height / 2;
  await page.mouse.move(cx, cy);
  await page.mouse.move(cx + 1, cy);

  // После паузы EDGE_DELAY_MS (200 мс) rAF обязан сдвинуть scrollLeft вправо.
  await expect
    .poll(() => table.evaluate((el) => el.scrollLeft), { timeout: 3_000 })
    .toBeGreaterThan(20);

  // 2. Уводим мышь за пределы таблицы — скролл немедленно останавливается.
  await page.mouse.move(2, 2);
  await page.waitForTimeout(150);
  const afterLeave = await table.evaluate((el) => el.scrollLeft);
  await page.waitForTimeout(300);
  const settled = await table.evaluate((el) => el.scrollLeft);
  expect(Math.abs(settled - afterLeave)).toBeLessThanOrEqual(2);

  // 3. Клик по правой кнопке-стрелке плавно пролистывает таблицу дальше вправо.
  await page.mouse.move(tableBox!.x + tableBox!.width / 2, tableBox!.y + tableBox!.height / 2);
  await rightBtn.click();
  await expect
    .poll(() => table.evaluate((el) => el.scrollLeft), { timeout: 3_000 })
    .toBeGreaterThan(settled + 80);

  // 4. Наведение ровно в центр левой кнопки-стрелки прокручивает таблицу обратно влево.
  const beforeLeftHover = await table.evaluate((el) => el.scrollLeft);
  const leftBtn = page.locator('[data-edge-hint="left"] button').first();
  await expect(leftBtn).toBeVisible({ timeout: 5_000 });
  const leftBox = await leftBtn.boundingBox();
  expect(leftBox).not.toBeNull();
  const lx = leftBox!.x + leftBox!.width / 2;
  const ly = leftBox!.y + leftBox!.height / 2;
  await page.mouse.move(lx, ly);
  await page.mouse.move(lx - 1, ly);

  await expect
    .poll(() => table.evaluate((el) => el.scrollLeft), { timeout: 3_000 })
    .toBeLessThan(beforeLeftHover - 20);

  // 5. Прежний сценарий рядом: в /tasks?view=list таблица задач (`TaskList`) тоже реагирует на hover по кнопке-стрелке.
  await page.goto('/tasks?view=list');
  const tasksTable = page.getByRole('table').first();
  await expect(tasksTable).toBeVisible({ timeout: 15_000 });
  await tasksTable.evaluate((el) => {
    const sheet = el.querySelector<HTMLElement>('[data-table-sheet]');
    if (el.scrollWidth <= el.clientWidth + 40 && sheet) {
      sheet.style.minWidth = `${el.clientWidth + 900}px`;
    }
    el.dispatchEvent(new Event('scroll'));
  });
  const tasksBox = await tasksTable.boundingBox();
  expect(tasksBox).not.toBeNull();
  await page.mouse.move(tasksBox!.x + tasksBox!.width / 2, tasksBox!.y + tasksBox!.height / 2);
  const tasksRightBtn = page.locator('[data-edge-hint="right"] button').first();
  await expect(tasksRightBtn).toBeVisible({ timeout: 5_000 });
  const trBox = await tasksRightBtn.boundingBox();
  expect(trBox).not.toBeNull();
  await page.mouse.move(trBox!.x + trBox!.width / 2, trBox!.y + trBox!.height / 2);
  await page.mouse.move(trBox!.x + trBox!.width / 2 + 1, trBox!.y + trBox!.height / 2);
  await expect
    .poll(() => tasksTable.evaluate((el) => el.scrollLeft), { timeout: 3_000 })
    .toBeGreaterThan(20);

  expect(pageErrors, 'Ошибки JS на странице при hover/click по стрелкам').toEqual([]);
});
