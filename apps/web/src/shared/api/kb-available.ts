import { useAuthStore } from '../auth-store.js';
import { isDomainMocked } from './api-mock-config.js';

/**
 * Проверяет доступность модуля «База знаний» по переданному списку активных модулей
 * из `/auth/me` (для реактивных селекторов в `NodeRail`, `ProjectCard`, `router`).
 */
export function kbAvailableForModules(modules: readonly string[] | undefined): boolean {
  if (isDomainMocked('kb')) return true;
  return modules?.includes('kb') ?? false;
}

/**
 * Доступен ли модуль «База знаний» (#1208, I10): либо флаг `kb` пришёл в `/auth/me`,
 * либо домен `kb` запущен в режиме MSW-моков.
 */
export function kbAvailable(): boolean {
  return kbAvailableForModules(useAuthStore.getState().user?.modules);
}
