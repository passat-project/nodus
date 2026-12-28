import { lazy, Suspense } from 'react';

import type { ModuleAccessMatrixProps } from './module-access-matrix-view.js';

/** Ленивая загрузка матрицы прав доступа и диалогов управления ролями вне стартового бандла (#1961). */
const LazyModuleAccessMatrixView = lazy(() => import('./module-access-matrix-view.js'));

/**
 * Тело вкладки «Права доступа» раздела (#379, ADR-0034): срез каталога прав
 * по разделу против всех ролей портала. Подгружается отдельным чанком только при
 * открытии `?tab=access`, чтобы не утяжелять стартовый бандл SPA.
 */
export function ModuleAccessMatrix(props: ModuleAccessMatrixProps) {
  return (
    <Suspense fallback={<div className="h-full w-full" aria-busy="true" />}>
      <LazyModuleAccessMatrixView {...props} />
    </Suspense>
  );
}
