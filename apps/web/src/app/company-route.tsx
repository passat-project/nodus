import { lazy, Suspense, useMemo } from 'react';
import { useRouterState, useSearch } from '@tanstack/react-router';
import { Permission, ui } from '@nodus/contracts';

import { EmployeesPage } from '../features/directory/pages/employees-page.js';
import { ModuleAccessMatrix } from '../shared/access/module-access-matrix.js';
import { absencesAvailableForModules } from '../shared/api/absences-available.js';
import { kbAvailableForModules } from '../shared/api/kb-available.js';
import { useAuthStore } from '../shared/auth-store.js';
import { useIsMobile } from '../shared/lib/use-mobile.js';
import { DesktopOnlyPlaceholder } from '../shared/ui/desktop-only-placeholder.js';
import { isCompanyKbPath } from './shell/nav-registry.js';
import { NotFoundScreen } from './shell/system-screens.js';

/** График отсутствий — своим чанком: вход в «Компанию» его не грузит. */
const AbsencesPage = lazy(() =>
  import('../features/absences/pages/absences-page.js').then((m) => ({ default: m.AbsencesPage })),
);

/** База знаний — своим чанком (тяжёлый редактор Tiptap): не утяжеляет «Сотрудников». */
const KbPage = lazy(() =>
  import('../features/kb/pages/kb-page.js').then((m) => ({ default: m.KbPage })),
);

/**
 * Раздел «Компания» — единая композиция фич на уровне `app` (#1239, I6/I10):
 * - `/company/kb*` — «База знаний» (при выключенном флаге `kb` рендерит `NotFoundScreen`);
 * - `/company?tab=access` — единая матрица прав раздела (`company`) со скрытием прав
 *   модулей, отключённых фичефлагами (`absences`, `kb`);
 * - `/company?view=absences` — график отсутствий при включённом флаге `absences`;
 * - `/company` и `/company?view=structure` — список сотрудников и управленческая структура.
 */
export function CompanyRoute() {
  const isMobile = useIsMobile();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const search = useSearch({ strict: false }) as { view?: unknown; tab?: unknown };
  const modules = useAuthStore((s) => s.user?.modules);
  const kbOn = kbAvailableForModules(modules);
  const absencesOn = absencesAvailableForModules(modules);

  const hiddenPermissions = useMemo<ReadonlySet<Permission> | undefined>(() => {
    if (kbOn && absencesOn) return undefined;
    const hidden = new Set<Permission>();
    if (!absencesOn) {
      hidden.add(Permission.ABSENCE_MANAGE);
      hidden.add(Permission.ABSENCE_MANAGE_SUBORDINATES);
      hidden.add(Permission.ABSENCE_APPROVE);
    }
    if (!kbOn) {
      hidden.add(Permission.KB_SPACE_CREATE);
      hidden.add(Permission.KB_MANAGE_ALL);
    }
    return hidden;
  }, [kbOn, absencesOn]);

  if (isCompanyKbPath(pathname)) {
    if (!kbOn) return <NotFoundScreen />;
    return (
      <Suspense fallback={null}>
        <KbPage />
      </Suspense>
    );
  }
  if (search.tab === 'access') {
    if (isMobile) return <DesktopOnlyPlaceholder sectionTitle={ui.access.tab} />;
    return <ModuleAccessMatrix module="company" hiddenPermissions={hiddenPermissions} />;
  }
  if (search.view === 'absences' && absencesOn) {
    return (
      <Suspense fallback={null}>
        <AbsencesPage />
      </Suspense>
    );
  }
  return <EmployeesPage />;
}
