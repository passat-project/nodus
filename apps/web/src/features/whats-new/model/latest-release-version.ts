/**
 * Лёгкая версия последнего выпуска «Что нового» (#386, #1038) без
 * включения всей истории `releases/*.json` (~200+ КБ) в стартовый бандл SPA.
 * Источник — build-time define `__PORTAL_VERSION__` (максимум semver имён
 * файлов в `releases/`, либо `VITE_PORTAL_VERSION`).
 */
export const LATEST_RELEASE_VERSION: string | undefined =
  __PORTAL_VERSION__ === '0.0.0' ? undefined : __PORTAL_VERSION__;
