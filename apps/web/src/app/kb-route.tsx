import { useSearch } from '@tanstack/react-router';

import { KbPage } from '../features/kb/pages/kb-page.js';
import { ModuleAccessMatrix } from '../shared/access/module-access-matrix.js';
import { kbAvailableForModules } from '../shared/api/kb-available.js';
import { useAuthStore } from '../shared/auth-store.js';
import { NotFoundScreen } from './shell/system-screens.js';

/**
 * Раздел «База знаний» — композиция на уровне `app` (#1208, I6/I10):
 * - при выключенном фичефлаге `kb` рендерит `NotFoundScreen`;
 * - при `?tab=access` открывает общую матрицу прав модуля (`ModuleAccessMatrix module="kb"`);
 * - иначе рендерит рабочий экран `KbPage`.
 */
export function KbRoute() {
  const modules = useAuthStore((s) => s.user?.modules);
  const search = useSearch({ strict: false }) as { tab?: unknown };

  if (!kbAvailableForModules(modules)) {
    return <NotFoundScreen />;
  }
  if (search.tab === 'access') {
    return <ModuleAccessMatrix module="kb" />;
  }
  return <KbPage />;
}
