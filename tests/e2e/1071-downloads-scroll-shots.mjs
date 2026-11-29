/* global window, getComputedStyle */
import { chromium } from '@playwright/test';
import { mkdirSync, readFileSync } from 'node:fs';

/**
 * Кадры и замеры поповера «Загрузки» панели оболочки (#1071, НЕ тест):
 * видимая полоса прокрутки и «Показать в папке» / бейдж по центру высоты
 * строки. Панель существует только в настольной оболочке, поэтому в браузер
 * инжектируется стаб моста (window.nodusDesktop) с реестром из восьми
 * записей; сам интерфейс — реальный код песочницы.
 *
 *   NODUS_BASE_URL=http://127.0.0.1:4173 SHOT_PREFIX=before node 1071-downloads-scroll-shots.mjs
 *   NODUS_BASE_URL=http://127.0.0.1:4173 SHOT_PREFIX=after EXPECT_FIX=1 node 1071-downloads-scroll-shots.mjs
 *
 * Браузер — HEADED (по умолчанию): приложение живёт в WebView2 и рисует
 * классическую полосу прокрутки, а headless Chromium — ОВЕРЛЕЙНУЮ (в покое
 * не видна, offsetWidth не растёт), поэтому проверка видимости полосы
 * в headless — ложный красный. HEADLESS=1 — только для геометрии: проверка
 * «полоса занимает место» в нём не судит о видимости.
 *
 * EXPECT_FIX=1 включает проверки «после»: полоса прокрутки не скрыта,
 * список переполнен, действие выровнено по центру строки, низ поповера в окне.
 */
const base = (process.env.NODUS_BASE_URL ?? 'http://127.0.0.1:4173').replace(/\/$/, '');
const out = process.argv[2] ?? 'docs/pr-assets/1071';
const prefix = process.env.SHOT_PREFIX ?? 'after';
const expectFix = process.env.EXPECT_FIX === '1';
const headless = process.env.HEADLESS === '1';
const VIEW = { width: 1280, height: 800 };
mkdirSync(out, { recursive: true });

const admin = JSON.parse(readFileSync(new URL('./e2e-users.json', import.meta.url), 'utf8')).admin;
const now = Date.now();
const ENTRIES = [
  { fileName: 'Чертеж1 (1).dwg', success: true, path: 'C:\\Users\\k\\Downloads\\Чертеж1 (1).dwg' },
  {
    fileName: 'EBC043BA7844D1A6CE13F55730C58EDC (12).step',
    success: true,
    path: 'C:\\Users\\k\\Downloads\\EBC043BA7844D1A6CE13F55730C58EDC (12).step',
  },
  {
    fileName: 'EBC043BA7844D1A6CE13F55730C58EDC (11).step',
    success: true,
    path: 'C:\\Users\\k\\Downloads\\EBC043BA7844D1A6CE13F55730C58EDC (11).step',
  },
  {
    fileName: 'EBC043BA7844D1A6CE13F55730C58EDC (10).step',
    success: true,
    path: 'C:\\Users\\k\\Downloads\\EBC043BA7844D1A6CE13F55730C58EDC (10).step',
  },
  {
    fileName: 'EBC043BA7844D1A6CE13F55730C58EDC (9).step',
    success: true,
    path: 'C:\\Users\\k\\Downloads\\EBC043BA7844D1A6CE13F55730C58EDC (9).step',
  },
  {
    fileName: 'EBC043BA7844D1A6CE13F55730C58EDC (8).step',
    success: true,
    path: 'C:\\Users\\k\\Downloads\\EBC043BA7844D1A6CE13F55730C58EDC (8).step',
  },
  { fileName: 'Смета объекта 774.pdf', success: true, path: 'C:\\Users\\k\\Downloads\\Смета.pdf' },
  { fileName: 'Архив проекта.zip', success: false, path: '' },
].map((entry, i) => ({
  ...entry,
  id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
  finishedAtMs: now - i * 60_000,
}));

const browser = await chromium.launch({ headless });
const ctx = await browser.newContext({ viewport: VIEW });
await ctx.addInitScript((entries) => {
  const listeners = new Map();
  const bridge = {
    shellVersion: '1.0.23',
    platform: 'windows',
    downloadsList: async () => entries,
    downloadReveal: async () => undefined,
    onEvent: (type, fn) => {
      const arr = listeners.get(type) ?? [];
      arr.push(fn);
      listeners.set(type, arr);
      return () => undefined;
    },
    setUiTheme: async () => undefined,
    getShellInfo: async () => ({ version: '1.0.23', platform: 'windows' }),
    getUpdateState: async () => ({ status: 'idle', version: null }),
  };
  window.nodusDesktop = new Proxy(bridge, {
    get(target, prop) {
      if (prop in target) return target[prop];
      return () => undefined;
    },
  });
  window.__nodusDesktopInvoke = () => {};
}, ENTRIES);

const page = await ctx.newPage();
await page.goto(`${base}/`);
await page.waitForURL(/\/(home|login)$/, { timeout: 30_000 });
if (page.url().includes('/login')) {
  await page.getByLabel('Рабочая почта').fill(admin.email);
  await page.getByLabel('Пароль').fill(admin.password);
  await page.getByRole('button', { name: 'Войти' }).click();
  await page.waitForURL(/\/home$/, { timeout: 30_000 });
}

const panel = page.locator('[data-shell-panel]');
await panel.waitFor({ timeout: 10_000 });
const trigger = panel.getByRole('button', { name: 'Загрузки' });
const popover = page.locator('[data-slot="popover-content"]');
const scrollList = () => popover.locator('[data-downloads-scroll], div.overflow-y-auto').first();

async function open() {
  await trigger.click();
  await popover.waitFor({ state: 'visible', timeout: 5_000 });
  await page.waitForTimeout(200);
}

async function measure() {
  const list = scrollList();
  const pop = await popover.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return {
      top: Math.round(r.top),
      bottom: Math.round(r.bottom),
      left: Math.round(r.left),
      right: Math.round(r.right),
      height: Math.round(r.height),
    };
  });
  const data = await list.evaluate((el) => {
    const rows = [...el.children].map((row) => {
      const rr = row.getBoundingClientRect();
      const action = row.querySelector('button, [data-slot="badge"]');
      if (!action) return null;
      const ar = action.getBoundingClientRect();
      return Math.round(ar.top + ar.height / 2 - (rr.top + rr.height / 2));
    });
    return {
      rows: el.children.length,
      clientHeight: el.clientHeight,
      scrollHeight: el.scrollHeight,
      scrollbarPx: el.offsetWidth - el.clientWidth,
      scrollbarWidth: getComputedStyle(el).scrollbarWidth,
      noScrollbarAttr: el.hasAttribute('data-no-scrollbar'),
      actionOffsetFromRowCenter: rows.filter((v) => v !== null),
    };
  });
  const m = { popover: pop, list: data, viewportHeight: VIEW.height };
  console.log(JSON.stringify(m));
  return m;
}

/** Кроп вокруг поповера: панель окна сверху + весь список (ширина 340 +
 *  запас на полосу прокрутки и скругления). */
function clipOf(m) {
  const x = Math.max(0, m.popover.left - 16);
  const right = Math.min(VIEW.width, m.popover.right + 16);
  return {
    x,
    y: 0,
    width: right - x,
    height: Math.min(m.viewportHeight, m.popover.bottom + 24),
  };
}

async function shots(theme, m) {
  await page.screenshot({ path: `${out}/${prefix}-${theme}-popover.png`, clip: clipOf(m) });
  await page.screenshot({ path: `${out}/${prefix}-${theme}-full.png` });
}

async function scrollToBottom() {
  await scrollList().evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await page.waitForTimeout(200);
}

// Светлая тема.
await open();
const light = await measure();
await shots('light', light);
await scrollToBottom();
await page.screenshot({ path: `${out}/${prefix}-light-scrolled.png`, clip: clipOf(light) });

// Тёмная тема.
await page.keyboard.press('Escape');
await page.waitForTimeout(250);
await page.getByRole('button', { name: 'Тёмная тема' }).click();
await page.waitForTimeout(400);
await open();
const dark = await measure();
await shots('dark', dark);
await scrollToBottom();
await page.screenshot({ path: `${out}/${prefix}-dark-scrolled.png`, clip: clipOf(dark) });

await browser.close();

if (expectFix) {
  const problems = [];
  for (const [theme, m] of [
    ['light', light],
    ['dark', dark],
  ]) {
    if (m.list.noScrollbarAttr) problems.push(`${theme}: скрыт data-no-scrollbar`);
    if (m.list.scrollHeight <= m.list.clientHeight) problems.push(`${theme}: список не переполнен`);
    // В headless полоса оверлейная — место в layout не занимает (см. шапку файла).
    if (!headless && m.list.scrollbarPx <= 0)
      problems.push(`${theme}: полоса прокрутки не занимает место`);
    if (m.list.scrollbarWidth === 'none') problems.push(`${theme}: scrollbar-width none`);
    const offCenter = m.list.actionOffsetFromRowCenter.filter((v) => Math.abs(v) > 1);
    if (offCenter.length > 0) problems.push(`${theme}: действие не по центру (${offCenter})`);
    if (m.popover.bottom > m.viewportHeight) problems.push(`${theme}: поповер ниже окна`);
  }
  if (problems.length > 0) {
    console.error('ОТКЛОНЕНИЯ:', problems);
    process.exit(1);
  }
  console.log('Проверки #1071 пройдены');
}
console.log('done');
