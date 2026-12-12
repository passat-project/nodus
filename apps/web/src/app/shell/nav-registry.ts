import {
  BarChart3,
  BriefcaseBusiness,
  Building2,
  FolderOpen,
  House,
  ListTodo,
  Mail,
  MessageSquare,
  SlidersHorizontal,
  Workflow,
} from 'lucide-react';
import { Permission, permissionsOfModule, ui, type AccessModule } from '@nodus/contracts';

import { resolveLettersTab } from '../../features/correspondence/lib/letters-tab.js';
import {
  employeesTabSearch,
  resolveEmployeesTab,
} from '../../features/directory/lib/employees-tab.js';
import { absencesAvailable } from '../../shared/api/absences-available.js';
import { assistantAvailable } from '../../shared/api/assistant-available.js';
import { kbAvailable } from '../../shared/api/kb-available.js';
import { isModuleEnabledFor } from '../../shared/api/module-available.js';
import { registriesAvailable } from '../../shared/api/registries-available.js';
import { reportsAvailableForModules } from '../../shared/api/reports-available.js';
import type { NavModuleDef, NavTabDef } from './nav-registry.types.js';

export { visibleNavTabs, type NavModuleDef, type NavTabDef } from './nav-registry.types.js';

/**
 * ЕДИНЫЙ реестр навигации портала (концепт «Персональный порядок», #4):
 * и левая рейка, и топбар читают модули и вкладки ОТСЮДА — раньше списки
 * жили разрозненно в node-rail.tsx и top-bar.tsx. Порядок в массиве —
 * СИСТЕМНЫЙ дефолт (нижний слой разрешения: личный ?? общий ?? системный).
 * Точка расширения (I13): после MVP реестр сможет приходить манифестом
 * от бэкенда (фичефлаги модулей, I10) — замена в одном месте.
 * Главная — модуль с каноническим адресом '/home': корень '/' — стартовая
 * переадресация на ПЕРВЫЙ модуль личного порядка (best practice: каноничный
 * URL у каждого раздела, redirect на корне — иначе сдвинутая с первого
 * места Главная стала бы недостижимой; подтверждено research, gotchas).
 */
export const NAV_MODULES: NavModuleDef[] = [
  {
    id: 'home',
    page: 'home',
    to: '/home',
    label: ui.nav.home,
    icon: House,
    exact: true,
    tabs: [],
  },
  {
    id: 'tasks',
    page: 'tasks',
    to: '/tasks',
    label: ui.nav.tasks,
    icon: ListTodo,
    badge: 'tasks',
    enabled: (modules) => isModuleEnabledFor('tasks', 'tasks', modules),
    tabs: [
      {
        id: 'kanban',
        label: ui.tasks.viewKanban,
        search: { view: 'kanban' },
        isActive: (s) => (s.get('view') ?? 'kanban') === 'kanban',
      },
      {
        id: 'list',
        label: ui.tasks.viewList,
        search: { view: 'list' },
        isActive: (s) => s.get('view') === 'list',
      },
    ],
  },
  {
    id: 'letters',
    page: 'letters',
    to: '/letters',
    label: ui.nav.letters,
    icon: Mail,
    badge: 'letters',
    enabled: (modules) => isModuleEnabledFor('correspondence', 'letters', modules),
    // Корреспонденция на движке «Процессы» (#55): «Новые» — очередь
    // регистрации канцелярии (по праву), «Входящие»/«Исходящие» — журналы
    // зарегистрированных, «Права доступа» — матрица раздела.
    tabs: [
      {
        id: 'new',
        label: ui.letters.tabs.new,
        search: { tab: 'new' },
        permission: Permission.CORRESPONDENCE_REGISTER,
        isActive: (s, p) => resolveLettersTab(s, p) === 'new',
      },
      {
        id: 'incoming',
        label: ui.letters.tabs.incoming,
        search: { tab: 'incoming' },
        isActive: (s, p) => resolveLettersTab(s, p) === 'incoming',
      },
      {
        id: 'outgoing',
        label: ui.letters.tabs.outgoing,
        search: { tab: 'outgoing' },
        isActive: (s, p) => resolveLettersTab(s, p) === 'outgoing',
      },
      ...accessTab('correspondence'),
    ],
  },
  {
    id: 'crm',
    page: 'crm',
    to: '/crm',
    label: ui.nav.crm,
    icon: BriefcaseBusiness,
    enabled: (modules) => isModuleEnabledFor('crm', 'crm', modules),
    // Дом master-данных внешних организаций (#83, вердикт владельца 23.09):
    // рейка без зоопарка — сегодня одна вкладка, договоры и тендеры нарастут
    // вкладками по вхождению тендерно-договорного контура в план (V2).
    tabs: [
      {
        id: 'counterparties',
        label: ui.nav.counterparties,
        search: {},
        isActive: () => true,
      },
    ],
  },
  {
    id: 'projects',
    page: 'projects',
    to: '/projects',
    label: ui.nav.projects,
    icon: FolderOpen,
    badge: 'projects',
    enabled: (modules) => isModuleEnabledFor('projects', 'projects', modules),
    tabs: [{ id: 'list', label: ui.tasks.viewList, search: {}, isActive: () => true }],
  },
  {
    id: 'chat',
    page: 'chat',
    to: '/chat',
    label: ui.nav.chat,
    icon: MessageSquare,
    badge: 'chat',
    splitWindow: true,
    enabled: (modules) => isModuleEnabledFor('chat', 'chat', modules),
    tabs: [
      {
        id: 'chats',
        label: ui.chat.tabChats,
        search: {},
        isActive: (s) => {
          const tab = s.get('tab');
          return tab !== 'projects' && tab !== 'tasks' && tab !== 'letters' && tab !== 'settings';
        },
      },
      {
        id: 'projects',
        label: ui.chat.tabProjects,
        search: { tab: 'projects' },
        isActive: (s) => s.get('tab') === 'projects',
      },
      {
        id: 'tasks',
        label: ui.chat.tabTasks,
        search: { tab: 'tasks' },
        isActive: (s) => s.get('tab') === 'tasks',
      },
      {
        id: 'letters',
        label: ui.chat.tabLetters,
        search: { tab: 'letters' },
        isActive: (s) => s.get('tab') === 'letters',
      },
      {
        id: 'settings',
        label: ui.chat.tabSettings,
        search: { tab: 'settings' },
        isActive: (s) => s.get('tab') === 'settings',
      },
    ],
  },
  {
    id: 'company',
    page: 'company',
    to: '/company',
    label: ui.nav.company,
    icon: Building2,
    // Единый раздел «Компания» (#1239): сотрудники, оргструктура, график
    // отсутствий (за флагом `absences`), база знаний (за флагом `kb`) и
    // общая вкладка «Права доступа» всего раздела.
    tabs: [
      {
        id: 'employees',
        label: ui.employees.title,
        search: {},
        isActive: (s, _p, pathname) => companyTab(s, pathname) === 'employees',
      },
      {
        id: 'structure',
        label: ui.employees.structure,
        search: employeesTabSearch('structure'),
        isActive: (s, _p, pathname) => companyTab(s, pathname) === 'structure',
      },
      {
        id: 'absences',
        label: ui.absences.tab,
        search: { view: 'absences' },
        enabled: absencesAvailable,
        isActive: (s, _p, pathname) => companyTab(s, pathname) === 'absences',
      },
      {
        id: 'kb',
        label: ui.kb.title,
        to: '/company/kb',
        search: {},
        splitWindow: true,
        enabled: kbAvailable,
        isActive: (s, _p, pathname) => companyTab(s, pathname) === 'kb',
      },
      ...accessTab('company'),
    ],
  },
  {
    id: 'reports',
    page: 'reports',
    to: '/reports',
    label: ui.reports.title,
    icon: BarChart3,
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
          pathname === '/reports/templates' ||
          (pathname?.startsWith('/reports/templates/') ?? false),
      },
      {
        id: 'access',
        label: ui.reports.tabs.access,
        to: '/reports/access',
        search: {},
        splitWindow: false,
        isActive: (_s, _p, pathname) =>
          pathname === '/reports/access' || (pathname?.startsWith('/reports/access/') ?? false),
      },
    ],
  },
  {
    id: 'automation',
    page: 'automation',
    to: '/automation',
    label: ui.nav.automation,
    icon: Workflow,
    // Окно-сплит: колонка типов + холст, ось — верхняя граница окна.
    splitWindow: true,
    // Единый дом настройки (#377): вкладки сверху, не модули в меню;
    // «Процессы» — единый вход типов проектов, задач, писем и папок (#857),
    // «Атрибуты» — реестр кастомных полей (#431), «Права доступа» — матрица
    // прав раздела (#379, ADR-0034) — последняя, появляется по каталогу.
    tabs: [
      {
        id: 'processes',
        label: ui.automation.tabProcesses,
        search: { tab: 'processes' },
        isActive: (s) => (s.get('tab') ?? 'processes') === 'processes',
      },
      {
        id: 'fields',
        label: ui.automation.tabFields,
        search: { tab: 'fields' },
        isActive: (s) => s.get('tab') === 'fields',
      },
      {
        id: 'registries',
        label: ui.registries.tab,
        search: { tab: 'registries' },
        enabled: registriesAvailable,
        isActive: (s) => s.get('tab') === 'registries',
      },
      ...accessTab('automation'),
    ],
  },
  {
    id: 'settings',
    page: 'settings',
    to: '/settings',
    label: ui.nav.settings,
    icon: SlidersHorizontal,
    exact: true,
    // Техническая страница «Настройки портала» (#558, эпик #869): входа в
    // рейке нет (её открывает меню «Настройки»), но разделы — такие же
    // вкладки топбара, как у модулей: «Файловые серверы» и «Права доступа».
    rail: false,
    tabs: [
      {
        id: 'file-servers',
        label: ui.portalSettings.sections.fileServers,
        search: { tab: 'file-servers' },
        permission: Permission.PORTAL_SETTINGS_MANAGE,
        isActive: (s) => (s.get('tab') ?? 'file-servers') === 'file-servers',
      },
      {
        // ИИ-агент (#894): провайдеры моделей, ключи, дефолт и правила.
        // Флаг модуля (I10) скрывает вкладку, когда ассистент выключен.
        id: 'ai',
        label: ui.portalSettings.sections.ai,
        search: { tab: 'ai' },
        permission: Permission.PORTAL_SETTINGS_MANAGE,
        enabled: assistantAvailable,
        isActive: (s) => s.get('tab') === 'ai',
      },
      ...accessTab('settings', Permission.PORTAL_SETTINGS_MANAGE),
    ],
  },
];

/** Является ли путь вложенным маршрутом Базы знаний внутри «Компании». */
export function isCompanyKbPath(pathname: string | undefined): boolean {
  return pathname === '/company/kb' || (pathname?.startsWith('/company/kb/') ?? false);
}

/** Какая вкладка «Компании» открыта: Базу знаний задаёт вложенный путь
 *  `/company/kb*`, «Права доступа» и «Отсутствия» — search-параметры
 *  (рендерит `app/company-route.tsx`), остальное — правило `directory`. */
function companyTab(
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

/** Модули левой рейки: технические страницы (`rail: false`) в порядке и
 *  «Скрытом» не участвуют — их вкладки живут только в топбаре. */
export const RAIL_MODULES: NavModuleDef[] = NAV_MODULES.filter((m) => m.rail !== false);

/**
 * Вкладка «Права доступа» раздела (#379, ADR-0034): срез каталога прав по
 * модулю. У раздела без прав вкладки НЕТ по построению — модуль получает её
 * одной строкой `...accessTab('<раздел>')` в своём `tabs` (всегда последней).
 * `permission` — для страниц, целиком закрытых правом (Настройки портала,
 * #558): вкладка не показывается тем, кто не пройдёт гейт страницы.
 */
function accessTab(module: AccessModule, permission?: Permission): NavTabDef[] {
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

/** Модуль по pathname (префикс маршрута; Главная — точное совпадение). */
export function navModuleForPath(pathname: string): NavModuleDef | undefined {
  return NAV_MODULES.find((m) => (m.exact ? pathname === m.to : pathname.startsWith(m.to)));
}

/** Работает ли текущая страница в режиме окна-сплита (ось контура во всю ширину). */
export function isSplitWindowPath(pathname: string): boolean {
  const module = navModuleForPath(pathname);
  if (!module) return false;
  if (module.splitWindow) return true;
  return module.tabs.some(
    (tab) =>
      tab.splitWindow === true &&
      tab.to !== undefined &&
      (pathname === tab.to || pathname.startsWith(`${tab.to}/`)),
  );
}
