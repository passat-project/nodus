import type { LucideIcon } from 'lucide-react';
import type { Permission } from '@nodus/contracts';

import type { PageImportKey } from '../page-imports.js';

/**
 * Типы и хелперы видимости вкладок единого реестра навигации портала (#4, #1208).
 * Вынесены из `nav-registry.ts` по правилу I5 (≤ 300 строк).
 */

/** Вкладка модуля топбара (подмодуль): путь/search-параметр + предикат активности. */
export interface NavTabDef {
  id: string;
  label: string;
  /** Собственный путь вкладки (например, `/company/kb`); по умолчанию — `module.to`. */
  to?: string;
  search: Record<string, string>;
  /** Ключи search-параметров, сохраняемые при переключении вкладки внутри раздела (#1970). */
  preserveSearchKeys?: readonly string[];
  /** Вкладка-сплит (например, «База знаний» внутри «Компании»): ось контура во всю ширину. */
  splitWindow?: boolean;
  permission?: Permission;
  /** Вкладка только при включённом модуле (реестры, отсутствия, база знаний — I10). */
  enabled?: () => boolean;
  isActive: (search: URLSearchParams, permissions: readonly string[], pathname?: string) => boolean;
}

/** Модуль левой рейки: id — ключ персонализации порядка (UiPreferences). */
export interface NavModuleDef {
  id: string;
  to: string;
  label: string;
  icon: LucideIcon;
  /** Активен по точному совпадению пути (Главная) или по префиксу. */
  exact?: boolean;
  /** Страница раздела (`app/page-imports.ts`): её чанк грузится заранее. */
  page: PageImportKey;
  /** Источник счётчика-значка (считается в рейке по живым данным). */
  badge?: 'tasks' | 'letters' | 'projects' | 'chat' | 'calendar' | 'company';
  /** Окно-сплит (мессенджер, Автоматизация, База знаний). */
  splitWindow?: boolean;
  /** `false` — техническая страница вне левой рейки (Настройки портала, #558). */
  rail?: boolean;
  /** Предикат доступности модуля по списку активных флагов из `/auth/me` (I10, #1208). */
  enabled?: (modules?: readonly string[]) => boolean;
  tabs: NavTabDef[];
}

/** Вкладки модуля, видимые сотруднику с этими правами. */
export function visibleNavTabs(module: NavModuleDef, permissions: readonly string[]): NavTabDef[] {
  return module.tabs.filter(
    (tab) =>
      (!tab.permission || permissions.includes(tab.permission)) && (!tab.enabled || tab.enabled()),
  );
}
