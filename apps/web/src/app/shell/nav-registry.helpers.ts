import { BarChart3, CalendarDays } from 'lucide-react';
import { permissionsOfModule, ui, type AccessModule, type Permission } from '@nodus/contracts';

import { resolveEmployeesTab } from '../../features/directory/lib/employees-tab.js';
import { absencesAvailable } from '../../shared/api/absences-available.js';
import { calendarAvailableForModules } from '../../shared/api/calendar-available.js';
import { reportsAvailableForModules } from '../../shared/api/reports-available.js';
import type { NavModuleDef, NavTabDef } from './nav-registry.types.js';

/** Дескриптор раздела «Отчёты» для единого реестра навигации (#1466). */
export const REPORTS_NAV_MODULE: NavModuleDef = {
  id: 'reports',
  page: 'reports',
  to: '/reports',
  label: ui.reports.title,
  icon: BarChart3,
  // Ось контура на всю ширину на всех вкладках (включая «Права доступа»).
  splitWindow: true,
  enabled: reportsAvailableForModules,
  tabs: [
    {
      id: 'shared',
      label: ui.reports.tabs.shared,
      to: '/reports/shared',
      search: {},
      splitWindow: true,
      isActive: (_s, _p, pathname) =>
        pathname === '/reports' ||
        pathname === '/reports/shared' ||
        (pathname?.startsWith('/reports/shared/') ?? false),
    },
    {
      id: 'personal',
      label: ui.reports.tabs.personal,
      to: '/reports/my',
      search: {},
      splitWindow: true,
      isActive: (_s, _p, pathname) =>
        pathname === '/reports/my' || (pathname?.startsWith('/reports/my/') ?? false),
    },
    {
      id: 'templates',
      label: ui.reports.tabs.templates,
      to: '/reports/templates',
      search: {},
      splitWindow: true,
      isActive: (_s, _p, pathname) =>
        pathname === '/reports/templates' || (pathname?.startsWith('/reports/templates/') ?? false),
    },
    {
      id: 'access',
      label: ui.reports.tabs.access,
      to: '/reports/access',
      search: {},
      isActive: (_s, _p, pathname) =>
        pathname === '/reports/access' || (pathname?.startsWith('/reports/access/') ?? false),
    },
  ],
};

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

/** Дескриптор раздела «Календарь» для единого реестра навигации (#470). */
export const CALENDAR_NAV_MODULE: NavModuleDef = {
  id: 'calendar',
  page: 'calendar',
  to: '/calendar',
  label: ui.nav.calendar,
  icon: CalendarDays,
  badge: 'calendar',
  enabled: calendarAvailableForModules,
  tabs: [
    {
      id: 'calendar',
      label: ui.calendar.tabs.calendar,
      search: {},
      isActive: (s) => !['resources', 'access'].includes(s.get('tab') ?? ''),
    },
    {
      id: 'resources',
      label: ui.calendar.tabs.resources,
      search: { tab: 'resources' },
      isActive: (s) => s.get('tab') === 'resources',
    },
    ...accessTab('calendar'),
  ],
};

/**
 * Работает ли текущая страница с осью контура на всю ширину рамы (`axisFull`).
 * Единое правило владельца (13.12.2026): если сам модуль либо хотя бы одна его вкладка
 * требует верхнюю границу во всю ширину (окно-сплит или табличная вкладка «Права доступа»),
 * то ВЕСЬ модуль на всех своих вкладках держит линию-рейку на всю ширину без скачков длины.
 */
export function isSplitWindowPathIn(modules: readonly NavModuleDef[], pathname: string): boolean {
  const module = modules.find((m) => (m.exact ? pathname === m.to : pathname.startsWith(m.to)));
  if (!module) return false;
  if (module.splitWindow) return true;
  return module.tabs.some((tab) => tab.splitWindow === true || tab.id === 'access');
}
