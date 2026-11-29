import { lazy, Suspense } from 'react';
import { useSearch } from '@tanstack/react-router';

import { EmployeesPage } from '../features/directory/pages/employees-page.js';
import { ModuleAccessMatrix } from '../shared/access/module-access-matrix.js';
import { absencesAvailable } from '../shared/api/absences-available.js';

/** График отсутствий — своим чанком: вход в «Сотрудники» его не грузит. */
const AbsencesPage = lazy(() =>
  import('../features/absences/pages/absences-page.js').then((m) => ({ default: m.AbsencesPage })),
);

/**
 * Раздел «Сотрудники» — композиция фич на уровне app (cross-feature импорт
 * запрещён, I6): «Список» и «Структура» живут в фиче directory, «Отсутствия»
 * (#1097) — в фиче absences, «Права доступа» — общая матрица раздела
 * (ADR-0034). Роутер отдаёт один раздел. Модуль отсутствий выключен флагом —
 * адрес `?view=absences` попадает на страницу сотрудников, и она снимает
 * параметр сама (неизвестный вид → «Список»).
 */
export function EmployeesRoute() {
  const search = useSearch({ strict: false }) as { view?: unknown; tab?: unknown };
  if (search.tab === 'access') return <ModuleAccessMatrix module="directory" />;
  if (search.view === 'absences' && absencesAvailable()) {
    return (
      <Suspense fallback={null}>
        <AbsencesPage />
      </Suspense>
    );
  }
  return <EmployeesPage />;
}
