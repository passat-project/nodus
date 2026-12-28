import { resolveLocalMaxWorkers } from '@nodus/config/test-env';
import { defineConfig } from 'vitest/config';

/** Локальный потолок воркеров Vitest (#1986): 4 по умолчанию, в CI — без лимита. */
const localMaxWorkers = resolveLocalMaxWorkers();

/** Unit-тесты контрактов; покрытие — храповик на замерах 03.11.2026 (#593). */
export default defineConfig({
  test: {
    ...(localMaxWorkers !== undefined ? { maxWorkers: localMaxWorkers } : {}),
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.test.ts', 'src/**/*.d.ts'],
      reporter: ['text-summary', 'json-summary', 'lcov'],
      thresholds: {
        statements: 72,
        branches: 80,
        functions: 78,
        lines: 71,
      },
    },
  },
});
