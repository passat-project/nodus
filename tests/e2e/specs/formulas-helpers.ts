import { readFileSync } from 'node:fs';

import { expect, type Locator, type Page } from '@playwright/test';

/**
 * Общие шаги e2e формул (#632, пакет 2c): вход, карточка проекта на вкладке
 * «Структура», шестерёнка атрибутных колонок, карточка задачи, ячейка-формула.
 *
 * Данные — `tests/e2e/formula-demo.json` (единый источник с сидом песочницы
 * `apps/api/prisma/seed-formulas.ts`): спека не выдумывает id и ожидаемые
 * значения, а читает их оттуда. Файл не является спекой — Playwright берёт
 * только `*.spec.ts`, поэтому хелпер импортируется, а не запускается.
 */

export interface DemoUser {
  email: string;
  password: string;
}

export interface FormulaDemo {
  project: { id: string; name: string; cipher: string };
  secretProject: { id: string; name: string; cipher: string };
  buildings: Record<'one' | 'two' | 'secret', { id: string; name: string; gp: string }>;
  tasks: Record<
    'komplektA' | 'komplektB' | 'confidential' | 'secret',
    {
      id: string;
      title: string;
      number: number;
      mark: string;
      cipher: string;
      movedCipher?: string;
    }
  >;
  fields: Record<
    'cipher' | 'number' | 'marka' | 'buildingGp' | 'issue' | 'coefficient',
    { id: string; name: string; prefill?: string }
  >;
  typeName: string;
  transitionName: string;
}

export const DEMO: FormulaDemo = JSON.parse(
  readFileSync(new URL('../formula-demo.json', import.meta.url), 'utf8'),
) as FormulaDemo;

/** Живой стек обязателен: спеки бьют по песочнице, не по мокам и не по проду. */
export const LIVE = Boolean(process.env.E2E_LIVE_API);
export const SKIP_LIVE =
  'Пропущено: задай E2E_LIVE_API=1 и NODUS_BASE_URL на песочницу live-stack (non-mock)';

/** Вход тестовым пользователем (поля формы входа — русские подписи). */
export async function login(page: Page, user: DemoUser): Promise<void> {
  await page.goto('/');
  await page.getByLabel('Рабочая почта').fill(user.email);
  await page.getByLabel('Пароль').fill(user.password);
  await page.getByRole('button', { name: 'Войти' }).click();
  await expect(page).toHaveURL(/\/home$/);
}

/**
 * Включает временный «Режим администратора» через меню профиля (#2018):
 * демо-мир формул создан от `admin@nodus.by`, поэтому `NIGHT_A` нужны
 * административные права для переноса чужих комплектов и переходов маршрута.
 */
export async function enableAdminModeUi(page: Page, user: DemoUser): Promise<void> {
  const pill = page.getByTestId('admin-mode-pill');
  if (await pill.isVisible()) return;
  await page.getByRole('button', { name: 'Профиль' }).click();
  await page.getByRole('menuitem', { name: 'Режим администратора' }).click();
  const passwordInput = page.getByLabel('Текущий пароль');
  await expect(passwordInput).toBeVisible({ timeout: 10_000 });
  await passwordInput.fill(user.password);
  await page.getByRole('button', { name: 'Включить', exact: true }).click();
  await expect(pill).toBeVisible({ timeout: 15_000 });
}

/** Карточка проекта, открытая deep-link'ом на первичной вкладке «Структура». */
export async function openProjectStructure(page: Page, projectId: string): Promise<Locator> {
  await page.goto(`/projects?cards=project:${projectId}`);
  const card = page.getByRole('dialog').first();
  await expect(card).toBeVisible();
  await expect(card.getByRole('table', { name: 'Структура' })).toBeVisible({ timeout: 20_000 });
  return card;
}

/** Дерево структуры (таблица) внутри карточки проекта. */
export function structureTable(card: Locator): Locator {
  return card.getByRole('table', { name: 'Структура' });
}

/**
 * Включить атрибутную колонку шестерёнкой вида (В5 #632): группа «Атрибуты»
 * с поиском, пункт — имя атрибута. Меню живёт в портале — кликаем по странице.
 */
export async function enableAttributeColumn(
  page: Page,
  card: Locator,
  name: string,
): Promise<void> {
  await card.getByRole('button', { name: 'Настроить вид' }).click();
  const item = page.getByRole('menuitemcheckbox', { name });
  await expect(item).toBeVisible();
  await item.click();
  await page.keyboard.press('Escape');
  await expect(card.getByRole('columnheader', { name })).toBeVisible();
}

/** Строка дерева по названию записи (задача или папка). */
export function rowByName(card: Locator, name: string): Locator {
  return structureTable(card).getByRole('row').filter({ hasText: name });
}

/** Ячейка колонки строки по id атрибута (`cf.<uuid>`). */
export function cellOf(row: Locator, fieldId: string): Locator {
  return row.locator(`[data-cell-field="cf.${fieldId}"]`);
}

/** Карточка задачи по deep-link'у (`?cards=task:<id>`). */
export async function openTaskCard(page: Page, taskId: string): Promise<Locator> {
  await page.goto(`/projects?cards=task:${taskId}`);
  const card = page.getByRole('dialog').first();
  await expect(card).toBeVisible();
  await expect(card.getByText('Атрибуты').first()).toBeVisible({ timeout: 20_000 });
  await waitForCardSettled(page);
  return card;
}

/**
 * Оседание геометрии карточки после открытия (#1356): панель данных раскрывается
 * переходом `transition-[width]` уже ПОСЛЕ появления «Атрибутов», и клик по
 * кнопкам нижнего бара на неустоявшейся ширине перехватывался соседней колонкой.
 * Ждём трёх подряд кадров с одной шириной панели (rAF-петля, без магических пауз).
 */
async function waitForCardSettled(page: Page, timeoutMs = 3000): Promise<void> {
  await page.evaluate(async (budget) => {
    const start = performance.now();
    const width = () =>
      document
        .querySelector<HTMLElement>('[role="dialog"] [style*="min-width"]')
        ?.getBoundingClientRect().width ?? 0;
    let prev = -1;
    let stableFrames = 0;
    while (performance.now() - start < budget) {
      await new Promise((resolve) => requestAnimationFrame(resolve));
      const current = width();
      if (current > 0 && current === prev) {
        stableFrames += 1;
        if (stableFrames >= 2) return;
      } else {
        stableFrames = 0;
        prev = current;
      }
    }
  }, timeoutMs);
}

/** Ячейка-формула карточки по id атрибута (`data-testid` в formula-cell.tsx). */
export function formulaCell(card: Locator, fieldId: string): Locator {
  return card.locator(`[data-testid="formula-cell"][data-field-id="${fieldId}"]`);
}

/**
 * Дождаться загрузки бара переходов карточки: на исходной стадии появляется
 * «Выдать в печать», на выданной — «Вернуть в разработку» или слот «Ещё действия».
 */
async function waitForActionBar(card: Locator): Promise<void> {
  const issueButton = card.getByRole('button', { name: 'Выдать в печать' });
  const backButton = card.getByRole('button', { name: 'Вернуть в разработку' });
  const moreButton = card.getByRole('button', { name: 'Ещё действия' });
  await expect(issueButton.or(backButton).or(moreButton).first()).toBeVisible({
    timeout: 15_000,
  });
}

/**
 * Вернуть комплект в начальную стадию (кнопка/меню «Вернуть в разработку»):
 * критерий 3 должен воспроизводиться на тех же данных повторно, а окно выдачи
 * живёт на начальной стадии.
 *
 * Гейт — кнопка «Выдать в печать» (#1356): на маршруте «Разработка комплекта»
 * это переход ПУСКА, доступный только в исходной стадии, — её наличие и есть
 * признак «комплект в работе». Если переходы пришли устаревшими — карточка один
 * раз перезагружается и попытка повторяется на свежем состоянии.
 */
export async function ensureInitialStage(page: Page, card: Locator): Promise<void> {
  const issueButton = card.getByRole('button', { name: 'Выдать в печать' });
  await waitForActionBar(card);
  if (await issueButton.isVisible()) return;
  await returnIssuedKit(page, card, issueButton);
  if (await issueButton.isVisible()) return;
  // Устаревшие переходы (смена стадии по сокету не успела): свежая загрузка.
  await page.reload();
  await expect(card.getByText('Атрибуты').first()).toBeVisible({ timeout: 20_000 });
  await waitForCardSettled(page);
  await waitForActionBar(card);
  if (await issueButton.isVisible()) return;
  await returnIssuedKit(page, card, issueButton);
  await expect(issueButton).toBeVisible({ timeout: 10_000 });
}

/** Возврат выданного комплекта: «Вернуть в разработку» — переход display:menu,
 *  после редизайна слотов (16.11.2026) он стоит ВЕРХНЕЙ кнопкой слота «Ещё
 *  действия» (в меню уходят остальные); резерв — пункт меню. После клика ждём
 *  появления кнопки «Выдать в печать», чтобы не делать лишний reload (#1356). */
async function returnIssuedKit(page: Page, card: Locator, issueButton: Locator): Promise<void> {
  const back = card.getByRole('button', { name: 'Вернуть в разработку' });
  if (await back.isVisible()) {
    await back.click();
    await issueButton.waitFor({ state: 'visible', timeout: 8_000 }).catch(() => {});
    await waitForCardSettled(page);
    return;
  }
  const more = card.getByRole('button', { name: 'Ещё действия' });
  if ((await more.count()) === 0) return;
  await more.first().click();
  const menuItem = page.getByRole('menuitem', { name: 'Вернуть в разработку' });
  const visible = await menuItem
    .waitFor({ state: 'visible', timeout: 5_000 })
    .then(() => true)
    .catch(() => false);
  if (!visible) {
    await page.keyboard.press('Escape');
    return;
  }
  await menuItem.click();
  await issueButton.waitFor({ state: 'visible', timeout: 8_000 }).catch(() => {});
  await waitForCardSettled(page);
}

/**
 * Подтвердить окно превью переноса, если оно появилось (критерий 1:
 * «перенос изменит значения»). Диалог показывается только при непустом диффе
 * и только на путях с превью (DnD/папки) — меню задачи может переносить без
 * него, поэтому ожидание короткое и необязательное.
 */
export async function confirmMovePreview(page: Page, expected?: string): Promise<void> {
  const preview = page.getByRole('dialog').filter({ hasText: 'Перенос изменит значения' });
  const shown = await preview
    .waitFor({ state: 'visible', timeout: 2000 })
    .then(() => true)
    .catch(() => false);
  if (!shown) return;
  if (expected) await expect(preview).toContainText(expected);
  await preview.getByRole('button', { name: 'Перенести' }).click();
}
