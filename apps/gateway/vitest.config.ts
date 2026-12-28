import { resolveLocalMaxWorkers } from '@nodus/config/test-env';
import { defineConfig } from 'vitest/config';

/** Локальный потолок воркеров Vitest (#1986): 4 по умолчанию, в CI — без лимита. */
const localMaxWorkers = resolveLocalMaxWorkers();

/** Юнит-тесты gateway; интеграционные (живые PG/Redis) — отдельный конфиг. */
export default defineConfig({
  test: {
    ...(localMaxWorkers !== undefined ? { maxWorkers: localMaxWorkers } : {}),
    include: ['src/**/*.test.ts'],
    // Покрытие (#593): пороги — храповик на замерах 03.11.2026, ниже — CI красный.
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.test.ts', 'src/**/*.d.ts'],
      reporter: ['text-summary', 'json-summary', 'lcov'],
      thresholds: {
        statements: 63,
        branches: 64,
        functions: 48,
        lines: 63,
      },
    },
  },
});
