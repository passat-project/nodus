import { permissionsOfModule, ui, type AccessModule, type Permission } from '@nodus/contracts';

import { resolveEmployeesTab } from '../../features/directory/lib/employees-tab.js';
import { absencesAvailable } from '../../shared/api/absences-available.js';
import type { NavTabDef } from './nav-registry.types.js';

/** Является ли путь вложенным маршрутом Базы знаний внутри «Компании». */
export function isCompanyKbPath(pathname: string | undefined): boolean {
  return pathname === '/company/kb' || (pathname?.startsWith('/company/kb/') ?? false);
}

/**
 * Какая вкладка «Компании» открыта: Базу знаний задаёт вложенный путь
 * `/company/kb*`, «Права доступа» и «Отсутствия» — search-параметры
 * (рендерит `app/company-route.tsx`), остальное — правило `directory`.
 */
export function companyTab(
  search: URLSearchParams,
  pathname?: string,
): 'employees' | 'structure' | 'absences' | 'kb' | 'access' {
  if (isCompanyKbPath(pathname)) return 'kb';
  if (search.get('tab') === 'access') return 'access';
  if (search.get('view') === 'absences' && absencesAvailable()) return 'absences';
  return resolveEmployeesTab(search.get('view') ?? undefined) === 'structure'
    ? 'structure'
    : 'employees';
}

/**
 * Вкладка «Права доступа» раздела (#379, ADR-0034): срез каталога прав по
 * модулю. У раздела без прав вкладки НЕТ по построению — модуль получает её
 * одной строкой `...accessTab('<раздел>')` в своём `tabs` (всегда последней).
 * `permission` — для страниц, целиком закрытых правом (Настройки портала, #558).
 */
export function accessTab(module: AccessModule, permission?: Permission): NavTabDef[] {
  if (permissionsOfModule(module).length === 0) return [];
  return [
    {
      id: 'access',
      label: ui.access.tab,
      search: { tab: 'access' },
      permission,
      isActive: (s, _p, pathname) => !isCompanyKbPath(pathname) && s.get('tab') === 'access',
    },
  ];
}
