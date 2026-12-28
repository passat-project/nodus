import {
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
import { Permission, ui } from '@nodus/contracts';

import { resolveLettersTab } from '../../features/correspondence/lib/letters-tab.js';
import { employeesTabSearch } from '../../features/directory/lib/employees-tab.js';
import { absencesAvailable } from '../../shared/api/absences-available.js';
import { assistantAvailable } from '../../shared/api/assistant-available.js';
import { calendarAvailable } from '../../shared/api/calendar-available.js';
import { kbAvailable } from '../../shared/api/kb-available.js';
import { isModuleEnabledFor } from '../../shared/api/module-available.js';
import { registriesAvailable } from '../../shared/api/registries-available.js';
import {
  CALENDAR_NAV_MODULE,
  REPORTS_NAV_MODULE,
  accessTab,
  companyTab,
  isSplitWindowPathIn,
} from './nav-registry.helpers.js';
import type { NavModuleDef } from './nav-registry.types.js';

export { isCompanyKbPath } from './nav-registry.helpers.js';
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
        preserveSearchKeys: ['type', 'q', 'mode', 'role', 'f', 'preset', 'viewId', 'ft', 'cards'],
        isActive: (s) => s.get('tab') !== 'access' && (s.get('view') ?? 'kanban') === 'kanban',
      },
      {
        id: 'list',
        label: ui.tasks.viewList,
        search: { view: 'list' },
        preserveSearchKeys: ['type', 'q', 'mode', 'role', 'f', 'preset', 'viewId', 'ft', 'cards'],
        isActive: (s) => s.get('tab') !== 'access' && s.get('view') === 'list',
      },
      ...accessTab('tasks'),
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
    tabs: [
      {
        id: 'list',
        label: ui.tasks.viewList,
        search: {},
        isActive: (s) => s.get('tab') !== 'access',
      },
      ...accessTab('projects'),
    ],
  },
  CALENDAR_NAV_MODULE,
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
        isActive: (s) => {
          const tab = s.get('tab');
          return tab === 'projects' || tab === 'tasks' || tab === 'letters';
        },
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
    badge: 'company',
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
  REPORTS_NAV_MODULE,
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
      {
        id: 'resources',
        label: ui.automation.tabResources,
        search: { tab: 'resources' },
        enabled: calendarAvailable,
        permission: Permission.WORKFLOW_MANAGE,
        isActive: (s) => s.get('tab') === 'resources',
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
    // Техническая страница «Настройки портала» (#558, #869): вне рейки, вкладки в топбаре.
    rail: false,
    tabs: [
      {
        id: 'storage',
        label: ui.portalSettings.sections.storage,
        search: { tab: 'storage' },
        permission: Permission.PORTAL_SETTINGS_MANAGE,
        isActive: (s) => (s.get('tab') ?? 'storage') === 'storage',
      },
      {
        id: 'ai',
        label: ui.portalSettings.sections.ai,
        search: { tab: 'ai' },
        permission: Permission.PORTAL_SETTINGS_MANAGE,
        enabled: assistantAvailable,
        isActive: (s) => s.get('tab') === 'ai',
      },
      {
        id: 'file-servers',
        label: ui.portalSettings.sections.fileServers,
        search: { tab: 'file-servers' },
        permission: Permission.PORTAL_SETTINGS_MANAGE,
        isActive: (s) => s.get('tab') === 'file-servers',
      },
      ...accessTab('settings', Permission.PORTAL_SETTINGS_MANAGE),
    ],
  },
];

/** Модули левой рейки: технические страницы (`rail: false`) в порядке и
 *  «Скрытом» не участвуют — их вкладки живут только в топбаре. */
export const RAIL_MODULES: NavModuleDef[] = NAV_MODULES.filter((m) => m.rail !== false);

/** Модуль по pathname (префикс маршрута; Главная — точное совпадение). */
export function navModuleForPath(pathname: string): NavModuleDef | undefined {
  return NAV_MODULES.find((m) => (m.exact ? pathname === m.to : pathname.startsWith(m.to)));
}

/** Работает ли текущая страница в режиме окна-сплита (ось контура во всю ширину). */
export function isSplitWindowPath(pathname: string): boolean {
  return isSplitWindowPathIn(NAV_MODULES, pathname);
}
