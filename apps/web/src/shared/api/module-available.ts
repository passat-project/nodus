import { useAuthStore } from '../auth-store.js';
import { isDomainMocked, type ApiMockDomain } from './api-mock-config.js';

/**
 * Проверяет доступность отключаемого модуля (I10, BIZ-15) по списку активных флагов
 * из `/auth/me.modules` и режиму MSW-моков.
 *
 * Если `modules === undefined` (до загрузки профиля или в изолированных тестах без
 * поля `modules`), возвращает `true` (fail-open для базовых разделов); когда сервер
 * вернул массив `modules` — строго `modules.includes(flag)`.
 */
export function isModuleEnabledFor(
  flag: string,
  mockDomain: ApiMockDomain,
  modules: readonly string[] | undefined,
): boolean {
  if (isDomainMocked(mockDomain)) return true;
  if (modules === undefined) return true;
  return modules.includes(flag);
}

/** Реактивный хук доступности отключаемого модуля (для `GlobalUtilities`, `chat-queries`). */
export function useModuleEnabled(flag: string, mockDomain: ApiMockDomain): boolean {
  const modules = useAuthStore((s) => s.user?.modules);
  return isModuleEnabledFor(flag, mockDomain, modules);
}
