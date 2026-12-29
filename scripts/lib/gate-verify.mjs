import { classifyCiChanges } from './ci-changes.mjs';
import { isCoverageSource } from './diff-coverage.mjs';

export { GATE_STAMP_VERSION, formatStampMarkdown, validateGateStamp } from './gate-stamp.mjs';

/**
 * Чистая логика быстрого локального гейта Nodus (`pnpm gate:verify`).
 *
 * По списку изменённых файлов вычисляет минимально достаточный, но полный
 * по требованиям DoD/CI набор проверок (только затронутые слои и пакеты):
 * - в обычном (`scoped`) режиме локально гоняет только затронутые тесты
 *   по обратному графу импортов с V8-coverage изменённых файлов (`scoped-coverage.mjs`)
 *   + строгий гейт `diff-coverage ≥ 80%` (секунды вместо 10–15 минут);
 * - при `--full`, правках глобальных/пакетных конфигов, зависимостей и общих библиотек
 *   с потребителями запускает полный `turbo test:coverage`.
 */

/** Конфиги, правка которых требует полного `pnpm lint` по всему монорепо. */
const FULL_LINT_PATTERNS = [/^eslint\.config\./, /^packages\/config\//, /^pnpm-lock\.yaml$/];

/**
 * Файлы, правка которых требует полного `turbo test:coverage` по затронутым пакетам
 * (глобальные конфиги, зависимости, конфиги Vitest/Vite/package.json и базовые
 * не-доменные ядра общих библиотек), а не быстрого `scoped-coverage.mjs` (#1884).
 *
 * Исключение (#1986, #2017): доменные модули внутри `packages/contracts/src/<domain>/*`
 * (включая `i18n/ru*.ts`, схемы, события и их тесты; кроме корневого `src/index.ts` и
 * сквозных `src/errors/*`, `src/pagination/*`) проверяются полным `turbo typecheck` +
 * `turbo build` по всем потребителям и быстрым `scoped-coverage.mjs` (30 с вместо 18 мин),
 * а полный прогон всех 15 000+ тестов выполняет GitHub Actions CI.
 */
const FULL_COVERAGE_PATTERNS = [
  /^pnpm-lock\.yaml$/,
  /^pnpm-workspace\.yaml$/,
  /^package\.json$/,
  /^turbo\.json$/,
  /^tsconfig(?:\.[^/]+)?\.json$/,
  /^(?:apps|packages)\/[^/]+\/tsconfig(?:\.[^/]+)?\.json$/,
  /^packages\/(?:config|contracts|formula-engine|ui)\//,
  /^\.github\/workflows\//,
  /^(?:apps|packages)\/[^/]+\/(?:vite|vitest(?:\.[^/]+)?)\.config\./,
  /^(?:apps|packages)\/[^/]+\/package\.json$/,
];

/** Доменные модули `packages/contracts/src/<domain>/*` (кроме сквозных `errors`/`pagination`) —
 *  не эскалируют в 18-минутный полный `turbo test:coverage` (#1986, #2017). */
const CONTRACTS_SCOPED_MODULE_RE =
  /^packages\/contracts\/src\/(?!errors\/|pagination\/)[^/]+\/.+\.ts$/;

/** Определяет, требует ли изменение конкретного файла полного `turbo test:coverage`. */
export function requiresFullCoverage(file) {
  if (CONTRACTS_SCOPED_MODULE_RE.test(file)) return false;
  return FULL_COVERAGE_PATTERNS.some((re) => re.test(file));
}

/** Расширения файлов, проверяемых ESLint. */
const LINTABLE_EXT_RE = /\.(?:[cm]?[jt]sx?)$/;

/** Расширения файлов, которые может форматировать Prettier. */
const PRETTIER_EXT_RE = /\.(?:[cm]?[jt]sx?|json|md|ya?ml|css|scss|html)$/;

/** Паттерн файлов с автотестом каталога ИИ-ассистента. */
const ASSISTANT_CATALOG_RE = /^apps\/api\/src\/modules\/assistant\/tools\/definitions\//;

/** Строки сервисов песочницы в выводе `pnpm live-stack status` (строка `dev-owner` игнорируется). */
const LIVE_STACK_SERVICE_RUNNING_RE = /^(?:api|gateway|web)\s+:\d+\s+running\b/m;

/** Проверяет по выводу `pnpm live-stack status`, запущена ли песочница текущего дерева. */
export function parseLiveStackRunning(stdout) {
  return LIVE_STACK_SERVICE_RUNNING_RE.test(String(stdout ?? ''));
}

/** Определяет фильтры Turborepo по флагам `classifyCiChanges` и списку файлов. */
function resolveTurboFilters(flags, changedFiles) {
  const filters = new Set();
  if (flags.packages) {
    filters.add('--filter=@nodus/contracts');
    filters.add('--filter=@nodus/formula-engine');
    filters.add('--filter=@nodus/ui');
    filters.add('--filter=@nodus/tests-lint');
  }
  if (changedFiles.some((f) => f.startsWith('packages/ui/'))) {
    filters.add('--filter=@nodus/ui');
  }
  if (flags.api) filters.add('--filter=@nodus/api');
  if (flags.gateway) filters.add('--filter=@nodus/gateway');
  if (flags.web) filters.add('--filter=@nodus/web');
  if (changedFiles.some((f) => f.startsWith('apps/desktop/'))) {
    filters.add('--filter=@nodus/desktop');
  }
  return [...filters];
}

/**
 * Строит оптимальный план проверок для ветки (быстрый scoped-режим по умолчанию,
 * либо полный прогон при `--full` или правке глобальных конфигов/зависимостей).
 */
export function buildGatePlan(
  changedFiles,
  { base = 'main', full = false, fast = false, existingFiles = null } = {},
) {
  const files = [...new Set(changedFiles.filter(Boolean))].sort();
  const exists = (f) => (existingFiles ? existingFiles.has(f) : true);

  // Корневой `package.json` без правки `pnpm-lock.yaml` и без кода `apps/`/`packages/`
  // (например, добавление npm-скрипта) не должен запускать 13 000 тестов приложений локально.
  const onlyScriptsOrDocsWithRootPkg =
    !full &&
    files.includes('package.json') &&
    files.every(
      (f) => f === 'package.json' || /^scripts\//.test(f) || /^docs\//.test(f) || /\.md$/.test(f),
    );
  const filesForCi = onlyScriptsOrDocsWithRootPkg
    ? files.filter((f) => f !== 'package.json')
    : files;
  const flags = classifyCiChanges(filesForCi, { eventName: full ? 'push' : 'pull_request' });

  const prettierFiles = files.filter((f) => PRETTIER_EXT_RE.test(f) && exists(f));
  const lintFiles = files.filter((f) => LINTABLE_EXT_RE.test(f) && exists(f));
  const needFullLint = full || files.some((f) => FULL_LINT_PATTERNS.some((re) => re.test(f)));
  const turboFilters = resolveTurboFilters(flags, files);

  const steps = [];

  // 1. Форматирование: полное при правке конфигов/full, иначе точечное (~0.5 сек).
  if (flags.prettier_full || full) {
    steps.push({
      id: 'format:check',
      label: 'pnpm format:check (full)',
      cmd: 'pnpm',
      args: ['format:check'],
      phase: 'static',
    });
  } else if (prettierFiles.length > 0) {
    steps.push({
      id: 'format:check',
      label: `prettier --check (${prettierFiles.length} изменённых ф.)`,
      cmd: 'pnpm',
      args: ['exec', 'prettier', '--check', ...prettierFiles],
      phase: 'static',
    });
  }

  // 2. ESLint: полный при правке конфигов/full, иначе быстрый точечный с `--max-warnings 0`
  // и авто-эскалацией в полный `pnpm lint` (храповик I5), если в затронутом файле есть warning.
  if (needFullLint) {
    steps.push({
      id: 'lint',
      label: 'pnpm lint (full)',
      cmd: 'pnpm',
      args: ['lint'],
      phase: 'static',
    });
  } else if (lintFiles.length > 0) {
    steps.push({
      id: 'lint',
      label: `eslint (${lintFiles.length} изменённых ф.)`,
      cmd: 'pnpm',
      args: ['exec', 'eslint', '--max-warnings', '0', ...lintFiles],
      escalateWarningsToFullLint: true,
      phase: 'static',
    });
  }

  // 3. Typecheck: `--continue` показывает ошибки сразу во всех пакетах за 1 прогон.
  if (full) {
    steps.push({
      id: 'typecheck',
      label: 'pnpm typecheck (full)',
      cmd: 'pnpm',
      args: ['exec', 'turbo', 'typecheck', '--continue'],
      phase: 'static',
    });
  } else if (turboFilters.length > 0) {
    steps.push({
      id: 'typecheck',
      label: `turbo typecheck (${turboFilters.map((f) => f.replace('--filter=', '')).join(', ')})`,
      cmd: 'pnpm',
      args: ['exec', 'turbo', 'typecheck', '--continue', ...turboFilters],
      phase: 'static',
    });
  }

  // 4. Юнит-тесты скриптов (`scripts/*.mjs`).
  if (flags.scripts || full) {
    steps.push({
      id: 'test:scripts',
      label: 'pnpm test:scripts',
      cmd: 'pnpm',
      args: ['test:scripts'],
    });
  }

  // 5. Сборка и быстрый контроль бюджета бандла — ДО тяжёлого test:coverage (#495):
  // поломка сборки или перебор бандла ловится за ~5–20 с, а не через 6 минут тестов.
  if (full) {
    steps.push({
      id: 'build',
      label: 'pnpm build (full)',
      cmd: 'pnpm',
      args: ['build'],
      affectsDist: true,
    });
  } else if (turboFilters.length > 0) {
    steps.push({
      id: 'build',
      label: `turbo build (${turboFilters.map((f) => f.replace('--filter=', '')).join(', ')})`,
      cmd: 'pnpm',
      args: ['exec', 'turbo', 'build', ...turboFilters],
      affectsDist: true,
    });
  }

  // 5.1. Контроль бюджета стартового JS-чанка web (только после build и не при активном live-stack).
  if (flags.web || full) {
    steps.push({
      id: 'bundle:check',
      label: 'pnpm bundle:check',
      cmd: 'pnpm',
      args: ['bundle:check'],
      affectsDist: true,
    });
  }

  // 6. Профильные быстрые стражи репозитория.
  if (flags.compose) {
    steps.push({
      id: 'compose:check',
      label: 'pnpm compose:check',
      cmd: 'pnpm',
      args: ['compose:check'],
    });
  }
  if (files.some((f) => f.startsWith('docs/gotchas/'))) {
    steps.push({
      id: 'gotchas:check',
      label: 'pnpm gotchas:check',
      cmd: 'pnpm',
      args: ['gotchas:check'],
    });
  }
  if (files.some((f) => f.startsWith('docs/product/incubator'))) {
    steps.push({
      id: 'incubator:check',
      label: 'pnpm incubator:check',
      cmd: 'pnpm',
      args: ['incubator:check'],
    });
  }
  if (files.some((f) => ASSISTANT_CATALOG_RE.test(f))) {
    steps.push({
      id: 'assistant:catalog',
      label: 'pnpm assistant:catalog',
      cmd: 'pnpm',
      args: ['assistant:catalog'],
    });
  }

  // 7. Тесты с покрытием и diff-coverage (в --fast пропускаются для 30-секундного префлайта).
  // В обычном scoped-режиме для локальных правок внутри `apps/*` гоняем только затронутые тесты
  // с V8-coverage изменённых файлов (`scripts/scoped-coverage.mjs` — секунды вместо 10–15 минут).
  // При `--full`, правках глобальных/пакетных конфигов, зависимостей или общих библиотек
  // с потребителями (`packages/{contracts,formula-engine,ui,config}`) запускается полный
  // `turbo test:coverage` по затронутым пакетам (#1884).
  if (!fast) {
    const coverageFilters = turboFilters.filter(
      (f) =>
        f !== '--filter=@nodus/desktop' &&
        f !== '--filter=@nodus/ui' &&
        f !== '--filter=@nodus/tests-lint',
    );
    const hasCoverageSourceDiff = files.some((f) => isCoverageSource(f));
    const needFullCoverage =
      full || flags.prettier_full || filesForCi.some((f) => requiresFullCoverage(f));
    if (full) {
      steps.push({
        id: 'test:coverage',
        label: 'pnpm test:coverage (full)',
        cmd: 'pnpm',
        args: ['exec', 'turbo', 'test:coverage', '--concurrency=1'],
        requiresSlot: true,
      });
      if (hasCoverageSourceDiff) {
        steps.push({
          id: 'diff-coverage',
          label: `diff-coverage (--base ${base})`,
          cmd: 'node',
          args: ['scripts/diff-coverage.mjs', '--base', base, '--threshold', '80', '--unit-only'],
        });
      }
    } else if (flags.has_coverage && coverageFilters.length > 0) {
      const pkgNames = coverageFilters.map((f) => f.replace('--filter=', ''));
      if (needFullCoverage) {
        steps.push({
          id: 'test:coverage',
          label: `turbo test:coverage (${pkgNames.join(', ')})`,
          cmd: 'pnpm',
          args: ['exec', 'turbo', 'test:coverage', '--concurrency=1', ...coverageFilters],
          requiresSlot: true,
        });
      } else {
        steps.push({
          id: 'test:coverage',
          label: `scoped test:coverage (${pkgNames.join(', ')})`,
          cmd: 'node',
          args: ['scripts/scoped-coverage.mjs', '--base', base, ...coverageFilters],
          supportsWorkingFlag: true,
        });
      }
      if (hasCoverageSourceDiff) {
        steps.push({
          id: 'diff-coverage',
          label: `diff-coverage (--base ${base})`,
          cmd: 'node',
          args: ['scripts/diff-coverage.mjs', '--base', base, '--threshold', '80', '--unit-only'],
        });
      }
    }
  }

  return {
    mode: full ? 'full' : 'scoped',
    base,
    flags,
    fileCount: files.length,
    steps,
  };
}

/**
 * Проверяет, что JSON-отчёт ESLint по изменённым файлам содержит 0 ошибок,
 * а все warning-и — это исключительно `nodus-internal/max-lines-warn` в файлах,
 * которые УЖЕ превышали порог в базовой ветке `base` (легаси I5).
 * Если это так, храповик I5 гарантированно не нарушен и 2.5-минутный полный
 * `pnpm lint` по всему монорепозиторию не требуется (#495).
 */
export function isOnlyLegacyMaxLinesWarnings(eslintResults, isLegacyInBase) {
  if (!Array.isArray(eslintResults) || eslintResults.length === 0) return false;
  let totalWarnings = 0;
  for (const fileResult of eslintResults) {
    if ((fileResult.errorCount ?? 0) > 0 || (fileResult.fatalErrorCount ?? 0) > 0) return false;
    const messages = fileResult.messages ?? [];
    for (const msg of messages) {
      if (msg.severity === 2) return false;
      if (msg.ruleId !== 'nodus-internal/max-lines-warn') return false;
      totalWarnings += 1;
    }
    if (messages.length > 0 && !isLegacyInBase(fileResult.filePath)) return false;
  }
  return totalWarnings > 0;
}
