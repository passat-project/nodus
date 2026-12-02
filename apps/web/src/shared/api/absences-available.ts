import { useAuthStore } from '../auth-store.js';
import { isDomainMocked } from './api-mock-config.js';

/** Проверка доступности модуля по переданному списку активных модулей (для реактивных хуков). */
export function absencesAvailableForModules(modules: readonly string[] | undefined): boolean {
  if (isDomainMocked('absences')) return isDomainMocked('directory');
  if (isDomainMocked('directory')) return false;
  return modules?.includes('absences') ?? false;
}

/**
 * Доступен ли модуль «Отсутствия» (#1097): флаг `absences` пришёл в
 * `/auth/me` (I10) либо домен объявлен на моках. Отсутствия ссылаются на
 * сотрудников, поэтому оба домена живут в ОДНОМ мире (моки ↔ живой API):
 * живое отсутствие мок-сотрудника не нашло бы своего человека. Потребители:
 * вкладка «Отсутствия» раздела «Сотрудники» и значки отсутствия по порталу.
 */
export function absencesAvailable(): boolean {
  return absencesAvailableForModules(useAuthStore.getState().user?.modules);
}
