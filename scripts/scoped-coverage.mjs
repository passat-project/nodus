#!/usr/bin/env node
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

import { isCoverageSource } from './lib/diff-coverage.mjs';
import {
  buildReverseImportGraph,
  collectPackageFiles,
  findAffectedTests,
} from './lib/import-graph.mjs';

/**
 * Быстрый локальный прогон затронутых unit-тестов с V8-coverage изменённых файлов (#1884).
 *
 * Вызывается из `pnpm gate:verify` в обычном (scoped) режиме вместо полного
 * `turbo test:coverage` на 15 000+ тестов. За 5–45 секунд прогоняет:
 * - все изменённые тест-файлы и все прямые тесты изменённых файлов;
 * - транзитивные тесты потребителей (до лимита `MAX_SCOPED_TESTS`);
 * - охранные тесты API (`rbac-inventory`, `feature-flag-inventory`) при правках контроллеров/гвардов;
 * - точный `lcov.info` по изменённым source-файлам для гейта `diff-coverage ≥ 80%`.
 *
 * Полный прогон всех тестов и глобальных порогов покрытия остаётся в GitHub Actions CI
 * и в локальной команде `pnpm gate:verify --full`.
 */

/** Потолок транзитивных тест-файлов на один пакет в локальном быстром гейте. */
export const MAX_SCOPED_TESTS = 80;
/** Максимальное число явных `--coverage.include` флагов в командной строке Windows. */
const MAX_INCLUDE_FLAGS = 120;

/** Конфигурация workspace-пакетов с Vitest-покрытием. */
export const COVERAGE_PACKAGES = {
  '@nodus/api': {
    dir: 'apps/api',
    heapMb: 4096,
    roots: ['src'],
    extraFiles: [],
  },
  '@nodus/web': {
    dir: 'apps/web',
    heapMb: 6144,
    roots: ['src'],
    extraFiles: [
      'vite-pdfjs-wasm.ts',
      'vite-pdfjs-wasm.test.ts',
      'vite-portal-version.ts',
      'vite-portal-version.test.ts',
    ],
  },
  '@nodus/gateway': {
    dir: 'apps/gateway',
    heapMb: 2048,
    roots: ['src'],
    extraFiles: [],
  },
  '@nodus/contracts': {
    dir: 'packages/contracts',
    heapMb: 2048,
    roots: ['src'],
    extraFiles: [],
  },
  '@nodus/formula-engine': {
    dir: 'packages/formula-engine',
    heapMb: 2048,
    roots: ['src'],
    extraFiles: [],
  },
};

/** Подбирает обязательные охранные тесты для пакета по специфичным файлам (RBAC, фичефлаги, релизные JSON). */
export function selectPackageGuardTests(pkgName, pkgRelChangedFiles, pkgDir) {
  const guards = [];
  if (pkgName === '@nodus/api') {
    const needsRbac = pkgRelChangedFiles.some(
      (f) =>
        f.endsWith('.controller.ts') ||
        f.startsWith('src/core/guards/') ||
        f === 'src/rbac-inventory.test.ts',
    );
    const needsFeatureFlag = pkgRelChangedFiles.some(
      (f) =>
        f.endsWith('.module.ts') ||
        f.includes('feature-flag') ||
        f === 'src/feature-flag-inventory.test.ts',
    );
    if (needsRbac && fs.existsSync(path.join(pkgDir, 'src/rbac-inventory.test.ts'))) {
      guards.push('src/rbac-inventory.test.ts');
    }
    if (
      needsFeatureFlag &&
      fs.existsSync(path.join(pkgDir, 'src/feature-flag-inventory.test.ts'))
    ) {
      guards.push('src/feature-flag-inventory.test.ts');
    }
  }
  if (pkgName === '@nodus/web') {
    const needsWhatsNewGuard = pkgRelChangedFiles.some((f) =>
      /^src\/features\/whats-new\/releases\/[^/]+\.json$/.test(f),
    );
    const releasesTest = 'src/features/whats-new/model/releases.test.ts';
    if (needsWhatsNewGuard && fs.existsSync(path.join(pkgDir, releasesTest))) {
      guards.push(releasesTest);
    }
  }
  return guards;
}

/** Псевдоним для обратной совместимости в тестах API-стражей. */
export function selectApiGuardTests(pkgRelChangedFiles, pkgDir) {
  return selectPackageGuardTests('@nodus/api', pkgRelChangedFiles, pkgDir);
}

/** Собирает список изменённых файлов репозитория относительно `base` (с опциональным рабочим деревом). */
function collectRepoChangedFiles(base, includeWorking) {
  const gitOpts = { encoding: 'utf8', maxBuffer: 20 * 1024 * 1024 };
  const diffArgs = includeWorking
    ? ['diff', '-z', '--no-renames', '--name-only', '--diff-filter=ACMR', base]
    : ['diff', '-z', '--no-renames', '--name-only', '--diff-filter=ACMR', `${base}...HEAD`];
  const files = execFileSync('git', ['-c', 'core.quotepath=false', ...diffArgs], gitOpts)
    .split('\0')
    .filter(Boolean);
  if (includeWorking) {
    const untracked = execFileSync(
      'git',
      ['-c', 'core.quotepath=false', 'ls-files', '-z', '--others', '--exclude-standard'],
      gitOpts,
    )
      .split('\0')
      .filter(Boolean);
    files.push(...untracked);
  }
  return [...new Set(files)].sort();
}

/**
 * Создаёт пустой `coverage/lcov.info` при отсутствии затронутых тестов,
 * чтобы `diff-coverage.mjs` не читал устаревший отчёт прошлого прогона
 * и честно ловил изменённые source-файлы без тестов.
 */
function writeEmptyLcov(pkgDir) {
  const covDir = path.join(pkgDir, 'coverage');
  fs.mkdirSync(covDir, { recursive: true });
  fs.writeFileSync(path.join(covDir, 'lcov.info'), '', 'utf8');
}

/** Собирает аргументы CLI Vitest для быстрого scoped-прогона с V8-coverage по изменённым файлам. */
export function buildVitestScopedArgs(tests, coverageIncludes) {
  const args = ['run', ...tests];
  if (coverageIncludes.length > 0) {
    args.push(
      '--coverage',
      '--coverage.reporter=lcov',
      '--coverage.reporter=text-summary',
      '--coverage.thresholds.lines=0',
      '--coverage.thresholds.branches=0',
      '--coverage.thresholds.functions=0',
      '--coverage.thresholds.statements=0',
    );
    if (coverageIncludes.length <= MAX_INCLUDE_FLAGS) {
      for (const rel of coverageIncludes) {
        args.push(`--coverage.include=${rel}`);
      }
    }
  }
  return args;
}

/**
 * Гарантирует наличие сгенерированного Prisma Client для `@nodus/api` в свежем worktree (#1986),
 * если `scoped-coverage.mjs` вызван напрямую без предварительного `typecheck`/`build`.
 */
function ensurePrismaClientForApi(pkgDir) {
  const clientFile = path.join(pkgDir, 'src/generated/prisma/client.ts');
  if (fs.existsSync(clientFile)) return 0;
  console.log('▶ @nodus/api: Prisma Client не найден — запускаю prisma generate...');
  const bin = path.resolve(pkgDir, 'node_modules/prisma/build/index.js');
  const res = spawnSync(process.execPath, [bin, 'generate'], {
    cwd: pkgDir,
    stdio: 'inherit',
    shell: false,
  });
  return res.status ?? 1;
}

/** Запускает быстрый scoped-прогон тестов и покрытия для одного пакета. */
function runPackageScopedCoverage(pkgName, repoChangedFiles) {
  const spec = COVERAGE_PACKAGES[pkgName];
  if (!spec) {
    console.log(`⏭️  ${pkgName} — пакет не поддерживает Vitest coverage, пропущено.`);
    return 0;
  }
  const pkgDir = path.resolve(spec.dir);
  if (pkgName === '@nodus/api') {
    const genStatus = ensurePrismaClientForApi(pkgDir);
    if (genStatus !== 0) return genStatus;
  }
  const prefix = `${spec.dir}/`;
  const pkgRelChanged = repoChangedFiles
    .filter((f) => f.startsWith(prefix))
    .map((f) => f.slice(prefix.length))
    .filter((rel) => fs.existsSync(path.join(pkgDir, rel)));

  if (pkgRelChanged.length === 0) {
    console.log(
      `⏭️  ${pkgName} — собственных изменённых файлов нет (потребитель проверен typecheck/build; полные тесты прогонит CI).`,
    );
    return 0;
  }

  const coverageIncludes = pkgRelChanged.filter((rel) => isCoverageSource(`${prefix}${rel}`));
  const tGraph = Date.now();
  const allFiles = collectPackageFiles(pkgDir, {
    roots: spec.roots,
    extraFiles: spec.extraFiles,
  });
  const reverseGraph = buildReverseImportGraph(allFiles, (rel) =>
    fs.readFileSync(path.join(pkgDir, rel), 'utf8'),
  );
  const extraTests = selectPackageGuardTests(pkgName, pkgRelChanged, pkgDir);
  const { tests, truncated, totalReachable } = findAffectedTests(pkgRelChanged, reverseGraph, {
    maxTests: MAX_SCOPED_TESTS,
    extraTests,
  });
  const graphMs = Date.now() - tGraph;

  if (tests.length === 0) {
    if (coverageIncludes.length > 0) {
      writeEmptyLcov(pkgDir);
      console.log(
        `⚠️  ${pkgName} — затронутых тестов не найдено (${graphMs} мс), но изменено ${coverageIncludes.length} coverage-ф.: diff-coverage проверит покрытие.`,
      );
    } else {
      console.log(`✓ ${pkgName} — затронутых тестов и coverage-исходников нет (${graphMs} мс).`);
    }
    return 0;
  }

  const vitestBin = path.resolve(pkgDir, 'node_modules/vitest/vitest.mjs');
  const vitestArgs = buildVitestScopedArgs(tests, coverageIncludes);
  const truncNote = truncated
    ? ` (из ${totalReachable} транзитивных; полный прогон выполнит CI)`
    : '';
  const covNote =
    coverageIncludes.length > 0 ? `, coverage по ${coverageIncludes.length} ф.` : ' (без coverage)';
  console.log(
    `\n▶ ${pkgName}: ${tests.length} затронутых тест-ф.${truncNote}${covNote} [граф ${graphMs} мс]`,
  );

  const res = spawnSync(
    process.execPath,
    [`--max-old-space-size=${spec.heapMb}`, vitestBin, ...vitestArgs],
    {
      cwd: pkgDir,
      stdio: 'inherit',
      shell: false,
    },
  );
  return res.status ?? 1;
}

/** Разбирает аргументы CLI (`--base <ref>`, `--working`, `--filter=@nodus/...`). */
function parseArgs(argv) {
  const opts = { base: 'main', working: false, filters: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--working') opts.working = true;
    else if (arg === '--base' && argv[i + 1]) opts.base = argv[++i];
    else if (arg.startsWith('--filter=')) opts.filters.push(arg.slice('--filter='.length));
    else if (arg === '--filter' && argv[i + 1]) opts.filters.push(argv[++i]);
  }
  return opts;
}

/** Точка входа CLI. */
function main() {
  const opts = parseArgs(process.argv.slice(2));
  const filters = opts.filters.length > 0 ? opts.filters : Object.keys(COVERAGE_PACKAGES);
  const changed = collectRepoChangedFiles(opts.base, opts.working);

  for (const pkgName of filters) {
    const status = runPackageScopedCoverage(pkgName, changed);
    if (status !== 0) process.exit(status);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
