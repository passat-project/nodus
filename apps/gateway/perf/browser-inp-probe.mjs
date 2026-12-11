#!/usr/bin/env node
/* global window */
/**
 * Браузерный слой гибридного нагрузочного тестирования (#1432):
 * запускает BROWSERS (по умолчанию 3) параллельных реальных Chromium-сессий
 * через Playwright на фоне k6-шторма, выполняет реалистичный маршрут сотрудника
 * по порталу и замеряет реальный пользовательский опыт:
 * - INP (Interaction to Next Paint) — p50 / p95 / max (цель p95 < 200 мс);
 * - LCP (Largest Contentful Paint);
 * - CLS (Cumulative Layout Shift);
 * - Long Tasks (> 50 мс) — количество и суммарное время блокировки главного потока;
 * - Ошибки консоли и HTTP 5xx.
 *
 * Запуск:
 *   BASE_URL=https://nodus.passatproekt.by BROWSERS=3 \
 *     BOT_PASSWORD='...' WORLD_FILE=apps/gateway/perf/run/world.json \
 *     node apps/gateway/perf/browser-inp-probe.mjs
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
/** Подгружаем установленный в монорепо или контейнере playwright. */
function loadPlaywright() {
  for (const candidate of [
    'playwright',
    'playwright-core',
    '../../../apps/e2e/node_modules/playwright',
  ]) {
    try {
      return require(candidate);
    } catch {
      /* пробуем следующий путь */
    }
  }
  throw new Error(
    'Playwright не найден. Установите playwright или запускайте в образе mcr.microsoft.com/playwright.',
  );
}

const BASE_URL = (process.env.BASE_URL ?? 'https://nodus.passatproekt.by').replace(/\/+$/, '');
const BROWSERS = Number(process.env.BROWSERS ?? 3);
const ROUNDS = Number(process.env.ROUNDS ?? 2);
const INP_P95_BUDGET_MS = Number(process.env.INP_P95_BUDGET_MS ?? 200);
const WORLD_FILE = process.env.WORLD_FILE ?? new URL('./run/world.json', import.meta.url);
const BOT_PASSWORD = process.env.BOT_PASSWORD ?? '';

/** Считает перцентиль (0..100) по массиву чисел. */
function percentile(values, p) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Math.round(sorted[idx] * 10) / 10;
}

/** Скрипт сбора Web Vitals + Long Tasks, инжектируемый до загрузки страницы. */
const VITALS_INIT_SCRIPT = () => {
  window.__nodusPerf = {
    interactions: [],
    lcpMs: 0,
    cls: 0,
    longTasks: [],
  };
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        if (e.interactionId) {
          window.__nodusPerf.interactions.push({
            name: e.name,
            duration: e.duration,
            interactionId: e.interactionId,
          });
        }
      }
    }).observe({ type: 'event', buffered: true, durationThreshold: 16 });
  } catch {
    /* браузер без event timing */
  }
  try {
    new PerformanceObserver((list) => {
      const entries = list.getEntries();
      const last = entries[entries.length - 1];
      if (last) window.__nodusPerf.lcpMs = Math.max(window.__nodusPerf.lcpMs, last.startTime);
    }).observe({ type: 'largest-contentful-paint', buffered: true });
  } catch {
    /* браузер без LCP */
  }
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        if (!e.hadRecentInput) window.__nodusPerf.cls += e.value;
      }
    }).observe({ type: 'layout-shift', buffered: true });
  } catch {
    /* браузер без CLS */
  }
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        window.__nodusPerf.longTasks.push(Math.round(e.duration));
      }
    }).observe({ type: 'longtask', buffered: true });
  } catch {
    /* браузер без longtask */
  }
};

/** Выполняет один пользовательский сеанс браузера на фоне нагрузки. */
async function runBrowserWorker(playwright, bot, password, workerIndex) {
  const browser = await playwright.chromium.launch({ headless: true });
  const context = await browser.newContext({
    ignoreHTTPSErrors: true,
    viewport: { width: 1440, height: 900 },
  });
  await context.addInitScript(VITALS_INIT_SCRIPT);
  const page = await context.newPage();

  const consoleErrors = [];
  const serverErrors = [];
  page.on('pageerror', (err) => consoleErrors.push(String(err.message ?? err)));
  page.on('response', (res) => {
    if (res.status() >= 500) {
      serverErrors.push(`${res.status()} ${res.url()}`);
    }
  });

  try {
    await page.goto(`${BASE_URL}/login`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    await page.locator('input[type="email"], input[name="email"]').first().fill(bot.email);
    await page.locator('input[type="password"], input[name="password"]').first().fill(password);
    await page.locator('button[type="submit"]').first().click();
    await page.waitForURL((url) => !url.pathname.includes('/login'), { timeout: 25_000 });
    await page.waitForTimeout(1500);

    const routes = ['/tasks', '/letters', '/projects', '/chat', '/'];
    for (let round = 0; round < ROUNDS; round += 1) {
      for (const route of routes) {
        const navLink = page.locator(`a[href="${route}"]`).first();
        if ((await navLink.count()) > 0 && (await navLink.isVisible())) {
          await navLink.click();
        } else {
          await page.goto(`${BASE_URL}${route}`, {
            waitUntil: 'domcontentloaded',
            timeout: 20_000,
          });
        }
        await page.waitForTimeout(1000);

        // В каждом разделе совершаем живое взаимодействие (клик по кнопке/табу или поиск Ctrl+K).
        if (route === '/tasks') {
          const btn = page
            .locator('button')
            .filter({ hasText: /Канбан|Список|Требует внимания/i })
            .first();
          if ((await btn.count()) > 0 && (await btn.isVisible())) {
            await btn.click().catch(() => undefined);
            await page.waitForTimeout(500);
          }
        } else if (route === '/chat') {
          const convBtn = page
            .locator('[role="button"], button')
            .filter({ hasText: /k6-team-|k6-common/i })
            .first();
          if ((await convBtn.count()) > 0 && (await convBtn.isVisible())) {
            await convBtn.click().catch(() => undefined);
            await page.waitForTimeout(500);
          }
        }
      }

      // Живая проверка окна общего поиска Ctrl+K.
      await page.keyboard.press('Control+k').catch(() => undefined);
      await page.waitForTimeout(300);
      await page.keyboard.type('проект', { delay: 30 }).catch(() => undefined);
      await page.waitForTimeout(800);
      await page.keyboard.press('Escape').catch(() => undefined);
      await page.waitForTimeout(400);
    }

    const perf = await page.evaluate(
      () => window.__nodusPerf ?? { interactions: [], lcpMs: 0, cls: 0, longTasks: [] },
    );
    // По спецификации INP берём максимум duration внутри каждого interactionId.
    const byInteraction = new Map();
    for (const item of perf.interactions) {
      const prev = byInteraction.get(item.interactionId) ?? 0;
      if (item.duration > prev) byInteraction.set(item.interactionId, item.duration);
    }
    return {
      worker: workerIndex,
      email: bot.email,
      inpValues: [...byInteraction.values()],
      lcpMs: Math.round(perf.lcpMs),
      cls: Math.round(perf.cls * 1000) / 1000,
      longTaskCount: perf.longTasks.length,
      longTaskTotalMs: perf.longTasks.reduce((a, b) => a + b, 0),
      consoleErrors,
      serverErrors,
    };
  } finally {
    await context.close();
    await browser.close();
  }
}

async function main() {
  const world = JSON.parse(readFileSync(WORLD_FILE, 'utf8'));
  const password = BOT_PASSWORD || world.botPassword;
  if (!password) {
    throw new Error('Задайте BOT_PASSWORD или сгенерируйте world.json с BOT_PASSWORD');
  }
  const playwright = loadPlaywright();
  const selectedBots = world.bots.slice(0, Math.min(BROWSERS, world.bots.length));
  console.log(
    `[browser-inp] Запуск ${selectedBots.length} параллельных браузеров против ${BASE_URL} (раундов: ${ROUNDS})...`,
  );

  const results = await Promise.all(
    selectedBots.map((bot, idx) => runBrowserWorker(playwright, bot, password, idx + 1)),
  );

  const allInp = results.flatMap((r) => r.inpValues);
  const allLcp = results.map((r) => r.lcpMs).filter((v) => v > 0);
  const maxCls = Math.max(0, ...results.map((r) => r.cls));
  const totalLongTasks = results.reduce((sum, r) => sum + r.longTaskCount, 0);
  const totalLongTaskMs = results.reduce((sum, r) => sum + r.longTaskTotalMs, 0);
  const totalServerErrors = results.flatMap((r) => r.serverErrors);
  const totalConsoleErrors = results.flatMap((r) => r.consoleErrors);

  const summary = {
    browsers: selectedBots.length,
    interactionsMeasured: allInp.length,
    inpP50Ms: percentile(allInp, 50),
    inpP95Ms: percentile(allInp, 95),
    inpMaxMs: percentile(allInp, 100),
    lcpP95Ms: percentile(allLcp, 95),
    maxCls,
    totalLongTasks,
    totalLongTaskMs,
    serverErrors5xx: totalServerErrors.length,
    consoleErrors: totalConsoleErrors.length,
    budgetInpP95Ms: INP_P95_BUDGET_MS,
    passed: percentile(allInp, 95) <= INP_P95_BUDGET_MS && totalServerErrors.length === 0,
  };

  console.log('\n=== ИТОГ БРАУЗЕРНОГО СЛОЯ (Real UX под нагрузкой) ===');
  console.log(JSON.stringify(summary, null, 2));
  if (totalServerErrors.length > 0) {
    console.error('5xx ошибки:', totalServerErrors.slice(0, 10));
  }
  if (totalConsoleErrors.length > 0) {
    console.error('Ошибки консоли:', totalConsoleErrors.slice(0, 10));
  }

  if (!summary.passed) {
    console.error(
      `[browser-inp] FAIL: INP p95=${summary.inpP95Ms} мс (лимит ${INP_P95_BUDGET_MS} мс), 5xx=${summary.serverErrors5xx}`,
    );
    process.exit(1);
  }
  console.log(`[browser-inp] PASS: INP p95=${summary.inpP95Ms} мс <= ${INP_P95_BUDGET_MS} мс.`);
}

main().catch((err) => {
  console.error('[browser-inp] Ошибка пробы:', err);
  process.exit(1);
});
