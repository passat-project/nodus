import { useAuthStore } from '../auth-store.js';
import { isDomainMocked } from './api-mock-config.js';

/** Проверяет доступность модуля «Отчёты» по списку активных модулей из `/auth/me`. */
export function reportsAvailableForModules(modules: readonly string[] | undefined): boolean {
  if (isDomainMocked('reports')) return true;
  return modules?.includes('reports') ?? false;
}

/** Доступен ли модуль «Отчёты» (#1466, I10): флаг `reports` в `/auth/me` или мок-режим. */
export function reportsAvailable(): boolean {
  return reportsAvailableForModules(useAuthStore.getState().user?.modules);
}
