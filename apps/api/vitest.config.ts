import { resolveLocalMaxWorkers } from '@nodus/config/test-env';
import { defineConfig } from 'vitest/config';

/** Локальный потолок воркеров Vitest (#1986): 4 по умолчанию, в CI — без лимита. */
const localMaxWorkers = resolveLocalMaxWorkers();

/**
 * Unit-тесты (Vitest): рядом с кодом, без инфраструктуры.
 * Интеграционные (test/integration, Nest-приложение через SWC, реальные
 * PG/Redis) — отдельный конфиг `vitest.integration.config.ts`.
 */
export default defineConfig({
  test: {
    ...(localMaxWorkers !== undefined ? { maxWorkers: localMaxWorkers } : {}),
    include: ['src/**/*.test.ts'],
    // Покрытие (#593): пороги — храповик на замерах 03.11.2026, ниже — CI красный.
    // Интеграционный набор (test/integration) считается отдельным слоем и сюда не входит.
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: [
        'src/generated/**',
        'src/**/*.test.ts',
        'src/**/*.d.ts',
        // Обслуживающие скрипты (бэкфилл-CLI, perf-харнесс) не входят в
        // рантайм API: запускаются руками против живой БД, юнит-покрытия
        // by design нет — гейт качества не должен их требовать.
        'src/modules/search/cli/**',
        'src/modules/search/perf/**',
      ],
      reporter: ['text-summary', 'json-summary', 'lcov'],
      thresholds: {
        statements: 53,
        branches: 49,
        functions: 40,
        lines: 55,
      },
    },
  },
});
