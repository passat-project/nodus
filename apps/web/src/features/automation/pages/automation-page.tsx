import type { ReactNode } from 'react';
import { useSearch } from '@tanstack/react-router';
import { Permission } from '@nodus/contracts';

import { ModuleAccessMatrix } from '../../../shared/access/module-access-matrix.js';
import { calendarAvailable } from '../../../shared/api/calendar-available.js';
import { useAuthStore } from '../../../shared/auth-store.js';
import { FieldsTab } from '../components/fields/fields-tab.js';
import {
  ProcessesScreen,
  type ProcessesScreenSlots,
} from '../components/processes/processes-screen.js';
import { RegistriesTab } from '../components/registries/registries-tab.js';

/** Слоты раздела «Автоматизация» (включая вкладку «Ресурсы» для изоляции фич I6). */
export interface AutomationPageSlots extends ProcessesScreenSlots {
  renderResourcesTab?: () => ReactNode;
}

/**
 * Раздел «Автоматизация» (эпик #377): единый дом настройки. Вкладки — в
 * топбаре шелла (`nav-registry`): «Процессы», «Атрибуты», «Реестры», «Ресурсы»
 * (#470) и «Права доступа» (ADR-0034).
 */
export function AutomationPage({ renderResourcesTab, ...slots }: AutomationPageSlots) {
  const search = useSearch({ strict: false }) as { tab?: string };
  const user = useAuthStore((s) => s.user);
  const canManageResources =
    calendarAvailable() &&
    Boolean(
      user?.permissions.includes(Permission.WORKFLOW_MANAGE) ||
      user?.permissions.includes(Permission.CORE_ADMIN),
    );
  if (search.tab === 'access') return <ModuleAccessMatrix module="automation" />;
  if (search.tab === 'registries') return <RegistriesTab />;
  if (search.tab === 'resources' && canManageResources && renderResourcesTab) {
    return <>{renderResourcesTab()}</>;
  }
  return search.tab === 'fields' ? <FieldsTab /> : <ProcessesScreen {...slots} />;
}
