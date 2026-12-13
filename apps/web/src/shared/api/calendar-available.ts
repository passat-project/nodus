import { useAuthStore } from '../auth-store.js';
import { isDomainMocked } from './api-mock-config.js';

/** Проверка доступности модуля «Календарь и ресурсы» по списку включённых модулей (I10). */
export function calendarAvailableForModules(modules: readonly string[] | undefined): boolean {
  if (isDomainMocked('calendar')) return true;
  return modules?.includes('calendar') ?? false;
}

/**
 * Доступен ли модуль `calendar` (#470, Р1):
 * флаг `calendar` пришёл в `/auth/me` (I10) либо домен включён в `VITE_API_MOCK`.
 */
export function calendarAvailable(): boolean {
  return calendarAvailableForModules(useAuthStore.getState().user?.modules);
}
