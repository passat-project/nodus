import { lazy, Suspense } from 'react';

import { useTypeSettingsStore } from '../shared/ui/type-settings-store.js';

/** Ленивая загрузка диалогов настроек типов процессов, проектов и видов узлов (#1961). */
const LazyTypeSettingsDialogBody = lazy(() => import('./type-settings-dialog-body.js'));

/**
 * Окно настроек типа — лёгкий резидентный хост шелла (#857, #1431).
 * Тело диалогов вынесено в ленивый чанк, чтобы AppShell не затягивал в стартовый
 * бандл SPA редкие административные окна настроек типов и API автоматизации.
 */
export function TypeSettingsHost() {
  const target = useTypeSettingsStore((s) => s.target);
  // Пока окно настроек закрыто, чанк и списки типов не запрашиваем (аудит PERF-15).
  if (!target) return null;
  return (
    <Suspense fallback={null}>
      <LazyTypeSettingsDialogBody target={target} />
    </Suspense>
  );
}
