import {
  Building2,
  FolderOpen,
  House,
  ListTodo,
  Mail,
  MessageSquare,
  SlidersHorizontal,
  Users,
  Workflow,
  type LucideIcon,
} from 'lucide-react';
import { Permission, permissionsOfModule, ui, type AccessModule } from '@nodus/contracts';

import { resolveLettersTab } from '../../features/correspondence/lib/letters-tab.js';
import {
  employeesTabSearch,
  resolveEmployeesTab,
} from '../../features/directory/lib/employees-tab.js';
import { absencesAvailable } from '../../shared/api/absences-available.js';
import { assistantAvailable } from '../../shared/api/assistant-available.js';
import { registriesAvailable } from '../../shared/api/registries-available.js';
import type { PageImportKey } from '../page-imports.js';

/** Вкладка модуля топбара (подмодуль): search-параметр + предикат активности.
 *  `permission` — вкладка видна только держателю права (#55: «Новые» — у
 *  канцелярии); сервер — истина (I8), топбар лишь не показывает лишнее.
 *  Активность может зависеть от прав (вкладка по умолчанию — «Новые» у
 *  канцелярии, «Входящие» у остальных). */
export interface NavTabDef {
  id: string;
  label: string;
  search: Record<string, string>;
  permission?: Permission;
  /** Вкладка только при включённом модуле (реестры, #496). */
  enabled?: () => boolean;
  isActive: (search: URLSearchParams, permissions: readonly string[]) => boolean;
}

/** Вкладки модуля, видимые сотруднику с этими правами. */
export function visibleNavTabs(module: NavModuleDef, permissions: readonly string[]): NavTabDef[] {
  return module.tabs.filter(
    (tab) =>
      (!tab.permission || permissions.includes(tab.permission)) && (!tab.enabled || tab.enabled()),
  );
}

/** Модуль левой рейки: id — ключ персонализации порядка (UiPreferences). */
export interface NavModuleDef {
  id: string;
  to: string;
  label: string;
  icon: LucideIcon;
  /** Активен по точному совпадению пути (Главная) или по префиксу. */
  exact?: boolean;
  /** Страница раздела (`app/page-imports.ts`): её чанк грузится заранее —
   *  при обновлении страницы и в свободное время (`module-warmup.ts`). */
  page: PageImportKey;
  /** Источник счётчика-значка (считается в рейке по живым данным). */
  badge?: 'tasks' | 'letters' | 'chat' | 'notifications';
  /** Окно-сплит (мессенджер, Автоматизация): ось контура идёт до правого
   *  края рамы — она же верхняя граница окна (канон `references/circuit.md`). */
  splitWindow?: boolean;
  /** `false` — техническая страница вне левой рейки: вкладки живут в топбаре
   *  (Настройки портала, #558), в персональном порядке и «Скрытом» не участвует. */
  rail?: boolean;
  tabs: NavTabDef[];
}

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
    badge: 'notifications',
    tabs: [],
  },
  {
    id: 'tasks',
    page: 'tasks',
    to: '/tasks',
    label: ui.nav.tasks,
    icon: ListTodo,
    badge: 'tasks',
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
    icon: Building2,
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
    tabs: [
      {
        id: 'chats',
        label: ui.chat.tabChats,
        search: {},
        isActive: (s) => {
          const tab = s.get('tab');
          return tab !== 'tasks' && tab !== 'settings';
        },
      },
      {
        id: 'tasks',
        label: ui.chat.tabTaskChats,
        search: { tab: 'tasks' },
        isActive: (s) => s.get('tab') === 'tasks',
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
    id: 'employees',
    page: 'employees',
    to: '/employees',
    label: ui.nav.employees,
    icon: Users,
    tabs: [
      // #768: две вкладки — «Список» (дефолт) и «Структура» (управленческая).
      // Старые адреса нормализует страница (divisions/subordination → structure).
      {
        id: 'list',
        label: ui.employees.viewList,
        search: {},
        isActive: (s) => employeesView(s) === 'list',
      },
      {
        id: 'structure',
        label: ui.employees.structure,
        search: employeesTabSearch('structure'),
        isActive: (s) => employeesView(s) === 'structure',
      },
      // График отсутствий (#1097): вкладка есть, пока модуль включён флагом.
      {
        id: 'absences',
        label: ui.absences.tab,
        search: { view: 'absences' },
        enabled: absencesAvailable,
        isActive: (s) => employeesView(s) === 'absences',
      },
      ...accessTab('directory'),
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
    // «Атрибуты» — реестр кастомных полей (#431), «Права доступа» — матрица
    // прав раздела (#379, ADR-0034) — последняя, появляется по каталогу,
    // «Схемы проектов» — #38 (V2).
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
        id: 'project-schemas',
        label: ui.projects.schemasTitle,
        search: { tab: 'project-schemas' },
        permission: Permission.PROJECT_SETUP_MANAGE,
        isActive: (s) => s.get('tab') === 'project-schemas',
      },
      {
        id: 'registries',
        label: ui.forms.registries.tab,
        search: { tab: 'registries' },
        permission: Permission.WORKFLOW_MANAGE,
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

/** Какая вкладка «Сотрудников» открыта: «Права доступа» и «Отсутствия»
 *  различает оболочка (их рендерит `app/employees-route.tsx`), остальное —
 *  правило страницы (#768). Выключенный модуль отсутствий — это «Список». */
function employeesView(search: URLSearchParams): 'list' | 'structure' | 'absences' | 'access' {
  if (search.get('tab') === 'access') return 'access';
  if (search.get('view') === 'absences' && absencesAvailable()) return 'absences';
  return resolveEmployeesTab(search.get('view') ?? undefined);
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
      isActive: (s) => s.get('tab') === 'access',
    },
  ];
}

/** Модуль по pathname (префикс маршрута; Главная — точное совпадение). */
export function navModuleForPath(pathname: string): NavModuleDef | undefined {
  return NAV_MODULES.find((m) => (m.exact ? pathname === m.to : pathname.startsWith(m.to)));
}
