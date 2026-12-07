// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { isValidShellTabUrl } from '../features/portal-tabs/model/use-tabs-controller.js';
import { router } from './router.js';

/**
 * Dev-галерея `/dev/ui` (#257): маршрут есть в dev-режиме и в сборке песочницы
 * (`VITE_SANDBOX_DEV_UI=1`), в прод-сборке его нет — флаг статичен, чанк
 * вырезается (доказательство — grep по `apps/web/dist` в гейтах задачи).
 *
 * Ветки проверяются подменой env + сбросом модулей: условие в router.tsx —
 * инлайн-выражение (вызов функции свернуть нельзя, иначе чанк остаётся в
 * проде), поэтому проверяем именно его, а не отдельный хелпер.
 *
 * Флаг песочницы стабится ЯВНО в каждом кейсе (включая первый): иначе тест
 * зависел бы от окружения машины/CI, где переменная может быть выставлена.
 */
describe('router: dev-галерея', () => {
  beforeEach(() => {
    vi.stubEnv('VITE_SANDBOX_DEV_UI', '0');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it('dev-режим (DEV=true): маршрут зарегистрирован', () => {
    expect(import.meta.env.DEV).toBe(true);
    expect(import.meta.env.VITE_SANDBOX_DEV_UI).toBe('0');
    expect(Object.keys(router.routesByPath)).toContain('/dev/ui');
  });

  it('без dev-режима и без флага: маршрут НЕ регистрируется', async () => {
    vi.resetModules();
    vi.stubEnv('DEV', false);
    vi.stubEnv('VITE_SANDBOX_DEV_UI', '0');
    const { router: prodRouter } = await import('./router.js');
    expect(Object.keys(prodRouter.routesByPath)).not.toContain('/dev/ui');
  });

  it('без dev-режима, но с флагом песочницы: маршрут зарегистрирован', async () => {
    vi.resetModules();
    vi.stubEnv('DEV', false);
    vi.stubEnv('VITE_SANDBOX_DEV_UI', '1');
    const { router: sandboxRouter } = await import('./router.js');
    expect(Object.keys(sandboxRouter.routesByPath)).toContain('/dev/ui');
  });

  it('флаг песочницы строгий: «0» и «true» маршрут не включают', async () => {
    for (const value of ['0', 'true']) {
      vi.resetModules();
      vi.stubEnv('DEV', false);
      vi.stubEnv('VITE_SANDBOX_DEV_UI', value);
      const { router: offRouter } = await import('./router.js');
      expect(Object.keys(offRouter.routesByPath), value).not.toContain('/dev/ui');
    }
  });

  it('маршруты Базы знаний вложены под единый родительский /company, legacy /kb и /employees удалены (#1239)', () => {
    const kbRoute = router.routesByPath['/company/kb'];
    const spacesRoute = router.routesByPath['/company/kb/spaces/$spaceId'];
    const pagesRoute = router.routesByPath['/company/kb/pages/$pageId'];
    expect(kbRoute).toBeDefined();
    expect(spacesRoute).toBeDefined();
    expect(pagesRoute).toBeDefined();
    expect(kbRoute?.parentRoute.fullPath).toBe('/company');
    expect(spacesRoute?.parentRoute.fullPath).toBe('/company');
    expect(pagesRoute?.parentRoute.fullPath).toBe('/company');
    expect(Object.keys(router.routesByPath)).not.toContain('/kb');
    expect(Object.keys(router.routesByPath)).not.toContain('/employees');
  });

  it('isValidShellTabUrl на реальном роутере допускает разделы shell и отклоняет удалённые /employees, /kb и вне-shell (#1290)', () => {
    expect(isValidShellTabUrl(router, '/home')).toBe(true);
    expect(isValidShellTabUrl(router, '/tasks?view=kanban')).toBe(true);
    expect(isValidShellTabUrl(router, '/company')).toBe(true);
    expect(isValidShellTabUrl(router, '/company?view=structure')).toBe(true);
    expect(isValidShellTabUrl(router, '/company/kb')).toBe(true);
    expect(isValidShellTabUrl(router, '/company/kb/pages/page-1')).toBe(true);
    expect(isValidShellTabUrl(router, '/chat/conv-1?thread=t-1')).toBe(true);

    expect(isValidShellTabUrl(router, '/employees')).toBe(false);
    expect(isValidShellTabUrl(router, '/employees?view=structure')).toBe(false);
    expect(isValidShellTabUrl(router, '/kb')).toBe(false);
    expect(isValidShellTabUrl(router, '/kb/spaces/s-1')).toBe(false);
    expect(isValidShellTabUrl(router, '/deleted-section')).toBe(false);
    // Несуществующие вложенные пути под живыми разделами (fuzzy-хвост `rawParams['**']`).
    expect(isValidShellTabUrl(router, '/tasks/deleted')).toBe(false);
    expect(isValidShellTabUrl(router, '/company/deleted')).toBe(false);
    expect(isValidShellTabUrl(router, '/company/kb/deleted')).toBe(false);
    expect(isValidShellTabUrl(router, '/company/kb/pages/p1/extra')).toBe(false);
    expect(isValidShellTabUrl(router, '/chat/1/2')).toBe(false);
    expect(isValidShellTabUrl(router, '/login')).toBe(false);
    expect(isValidShellTabUrl(router, '/invite/tok-1')).toBe(false);
    expect(isValidShellTabUrl(router, '/reset/tok-1')).toBe(false);
  });
});
