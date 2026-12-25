import { classifyCiChanges } from './ci-changes.mjs';
import { isCoverageSource } from './diff-coverage.mjs';

/**
 * Чистая логика быстрого локального гейта Nodus (`pnpm gate:verify`).
 *
 * По списку изменённых файлов вычисляет минимально достаточный, но полный
 * по требованиям DoD/CI набор проверок (только затронутые слои и пакеты):
 * - в обычном (`scoped`) режиме локально гоняет только затронутые тесты
 *   по обратному графу импортов с V8-coverage изменённых файлов (`scoped-coverage.mjs`)
 *   + строгий гейт `diff-coverage ≥ 80%` (секунды вместо 10–15 минут);
 * - полный прогон всех 15 000+ тестов и глобальных порогов остаётся в CI и `--full`.
 */

/** Версия схемы штампа `nodus-gate-stamp.json`. */
export const GATE_STAMP_VERSION = 2;

/** Конфиги, правка которых требует полного `pnpm lint` по всему монорепо. */
const FULL_LINT_PATTERNS = [/^eslint\.config\./, /^packages\/config\//, /^pnpm-lock\.yaml$/];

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
  // В обычном scoped-режиме гоняем только затронутые тесты с V8-coverage изменённых файлов
  // (`scripts/scoped-coverage.mjs` — секунды вместо 10–15 минут); полный прогон всех тестов
  // и глобальные пороги пакета выполняются в GitHub Actions CI и при явном `--full` (#1884).
  if (!fast) {
    const coverageFilters = turboFilters.filter(
      (f) =>
        f !== '--filter=@nodus/desktop' &&
        f !== '--filter=@nodus/ui' &&
        f !== '--filter=@nodus/tests-lint',
    );
    const hasCoverageSourceDiff = files.some((f) => isCoverageSource(f));
    if (full) {
      steps.push({
        id: 'test:coverage',
        label: 'pnpm test:coverage (full)',
        cmd: 'pnpm',
        args: ['exec', 'turbo', 'test:coverage', '--concurrency=1'],
      });
      if (hasCoverageSourceDiff) {
        steps.push({
          id: 'diff-coverage',
          label: `diff-coverage (--base ${base})`,
          cmd: 'node',
          args: ['scripts/diff-coverage.mjs', '--base', base, '--threshold', '80'],
        });
      }
    } else if (flags.has_coverage && coverageFilters.length > 0) {
      const pkgNames = coverageFilters.map((f) => f.replace('--filter=', ''));
      steps.push({
        id: 'test:coverage',
        label: `scoped test:coverage (${pkgNames.join(', ')})`,
        cmd: 'node',
        args: ['scripts/scoped-coverage.mjs', '--base', base, ...coverageFilters],
        supportsWorkingFlag: true,
      });
      if (hasCoverageSourceDiff) {
        steps.push({
          id: 'diff-coverage',
          label: `diff-coverage (--base ${base})`,
          cmd: 'node',
          args: ['scripts/diff-coverage.mjs', '--base', base, '--threshold', '80'],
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

/** Проверяет, валиден ли сохранённый штамп для текущего коммита, базы и плана проверок. */
export function validateGateStamp(stamp, { headSha, treeSha, isClean, expectedPlan }) {
  const errors = [];
  if (!stamp || typeof stamp !== 'object') {
    return {
      valid: false,
      errors: ['Штамп проверок не найден — выполни `pnpm gate:verify` после коммита.'],
    };
  }
  if (stamp.version !== GATE_STAMP_VERSION) {
    errors.push(`Устаревшая версия штампа (${stamp.version}), ожидается ${GATE_STAMP_VERSION}.`);
  }
  if (!isClean) {
    errors.push('В рабочем дереве есть незакоммиченные изменения поверх проверенного коммита.');
  }
  if (stamp.commitSha !== headSha || stamp.treeSha !== treeSha) {
    errors.push(
      `Штамп относится к другому коммиту (${String(stamp.commitSha).slice(0, 9)}), текущий HEAD: ${String(headSha).slice(0, 9)}.`,
    );
  }
  if (stamp.baseRef !== expectedPlan.base) {
    errors.push(`Штамп собран для базы "${stamp.baseRef}", ожидается "${expectedPlan.base}".`);
  }
  if (expectedPlan.mode === 'full' && stamp.mode !== 'full') {
    errors.push(`Ожидается полный штамп ("full"), но записан "${stamp.mode}".`);
  }
  if (!stamp.allPassed) {
    errors.push('В штампе зафиксированы проваленные проверки (`allPassed !== true`).');
  }

  const stampChecks = new Map((stamp.checks ?? []).map((c) => [c.id, c]));
  for (const step of expectedPlan.steps) {
    const check = stampChecks.get(step.id);
    if (!check) {
      errors.push(`В штампе отсутствует обязательная проверка: ${step.id}.`);
    } else if (
      check.status !== 'pass' &&
      !(check.status === 'skip' && check.skipReason === 'live-stack-active')
    ) {
      errors.push(`Проверка ${step.id} в штампе имеет статус "${check.status}".`);
    } else if (stamp.mode !== 'full' && check.label !== step.label) {
      errors.push(
        `Охват проверки ${step.id} в штампе ("${check.label}") не совпадает с текущим планом ("${step.label}").`,
      );
    }
  }

  return { valid: errors.length === 0, errors };
}

/** Форматирует валидный штамп в готовую Markdown-таблицу для вердикта `code-reviewer`. */
export function formatStampMarkdown(stamp) {
  const lines = [
    `Штамп \`pnpm gate:verify\` валиден: commit \`${String(stamp.commitSha).slice(0, 9)}\` (${stamp.mode}, ${stamp.createdAt})`,
    '',
    '| Проверка | Статус | Время | Комментарий |',
    '|---|---|---|---|',
  ];
  const skipped = [];
  for (const c of stamp.checks ?? []) {
    const statusLabel = c.status === 'pass' ? 'PASS' : c.status === 'skip' ? 'SKIP' : 'FAIL';
    const sec = typeof c.durationSec === 'number' ? `${c.durationSec.toFixed(1)}s` : '—';
    lines.push(`| \`${c.label}\` | ${statusLabel} | ${sec} | ${c.note || ''} |`);
    if (c.status === 'skip') skipped.push(`${c.id} (${c.note || c.skipReason})`);
  }
  lines.push(
    '',
    skipped.length > 0 ? `Не прогнано: ${skipped.join('; ')}.` : 'Не прогнано: ничего.',
  );
  return lines.join('\n');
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
