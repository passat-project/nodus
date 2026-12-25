#!/usr/bin/env node
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  DEFAULT_BASE,
  chunkItems,
  mergeChangedFiles,
  parseChangedArgs,
  pickLintTargets,
  pickPrettierTargets,
  planChangedTests,
} from './lib/changed-checks.mjs';
import {
  buildReverseImportGraph,
  collectPackageFiles,
  findAffectedTests,
} from './lib/import-graph.mjs';
import { resolveLintHeapLimitMb } from './lint-monorepo.mjs';
import { COVERAGE_PACKAGES, selectPackageGuardTests } from './scoped-coverage.mjs';

/**
 * Быстрые команды проверки только изменённых файлов/пакетов (#1401):
 *   node scripts/changed.mjs format   [--base origin/main]  → pnpm format:changed
 *   node scripts/changed.mjs lint     [--base origin/main]  → pnpm lint:changed
 *   node scripts/changed.mjs test     [--base origin/main]  → pnpm test:changed
 *   node scripts/changed.mjs typecheck [--base origin/main] → pnpm typecheck:affected
 *
 * Задуманы для петли итераций (обратная связь за секунды): в сравнение входят
 * коммиты ветки относительно базы, незакоммиченные правки и untracked-файлы.
 * Финальный полный прогон перед PR — по-прежнему `pnpm gate:verify`/CI.
 * Запускать из корня репозитория (pnpm-скрипты так и делают).
 */

/** Предел файлов на один запуск CLI — защита от переполнения командной строки Windows. */
const CHUNK_SIZE = 200;

/** Корень репозитория, где лежат node_modules (скрипт может запускаться из другого cwd в тестах). */
const SCRIPT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PRETTIER_BIN = path.join(SCRIPT_ROOT, 'node_modules/prettier/bin/prettier.cjs');
const ESLINT_BIN = path.join(SCRIPT_ROOT, 'node_modules/eslint/bin/eslint.js');
const TURBO_BIN = path.join(SCRIPT_ROOT, 'node_modules/turbo/bin/turbo');

function git(args) {
  return execFileSync('git', ['-c', 'core.quotepath=false', ...args], {
    encoding: 'utf8',
    maxBuffer: 20 * 1024 * 1024,
  });
}

function tryGit(args) {
  try {
    return git(args);
  } catch {
    return null;
  }
}

/** База сравнения: `origin/main`; нет remote-ветки — локальный `main`. */
function resolveBase(requested) {
  if (tryGit(['rev-parse', '--verify', '--quiet', `${requested}^{commit}`])) return requested;
  if (requested === DEFAULT_BASE && tryGit(['rev-parse', '--verify', '--quiet', 'main^{commit}'])) {
    return 'main';
  }
  throw new Error(`База сравнения «${requested}» не найдена в git.`);
}

/** Изменённые файлы: коммиты ветки от merge-base базы + рабочее дерево + untracked. */
function collectChangedFiles(base) {
  const committed = git([
    'diff',
    '-z',
    '--name-only',
    '--diff-filter=ACMR',
    `${base}...HEAD`,
  ]).split('\0');
  const working = git(['diff', '-z', '--name-only', '--diff-filter=ACMR', 'HEAD']).split('\0');
  const untracked = git(['ls-files', '-z', '--others', '--exclude-standard']).split('\0');
  return mergeChangedFiles(committed, working, untracked);
}

function runFormat(base) {
  const files = pickPrettierTargets(collectChangedFiles(base), (f) => fs.existsSync(f));
  if (files.length === 0) {
    console.log('format:changed — изменённых файлов для Prettier нет.');
    return 0;
  }
  console.log(`format:changed — Prettier по ${files.length} ф.`);
  let status = 0;
  for (const part of chunkItems(files, CHUNK_SIZE)) {
    // `--` отделяет пути от опций: файл с именем «--plugin=...» не станет флагом Prettier.
    const res = spawnSync(process.execPath, [PRETTIER_BIN, '--write', '--', ...part], {
      stdio: 'inherit',
    });
    if (res.status !== 0) status = res.status ?? 1;
  }
  return status;
}

function runLint(base) {
  const files = pickLintTargets(collectChangedFiles(base), (f) => fs.existsSync(f));
  if (files.length === 0) {
    console.log('lint:changed — изменённых JS/TS-файлов нет.');
    return 0;
  }
  const heapMb = resolveLintHeapLimitMb();
  const heapArgs = heapMb === null ? [] : [`--max-old-space-size=${heapMb}`];
  console.log(`lint:changed — ESLint по ${files.length} ф.`);
  let status = 0;
  for (const part of chunkItems(files, CHUNK_SIZE)) {
    // `--` отделяет пути от опций (файл «--ignore-pattern=...» не станет флагом ESLint).
    const res = spawnSync(
      process.execPath,
      [...heapArgs, ESLINT_BIN, '--max-warnings', '0', '--no-warn-ignored', '--', ...part],
      { stdio: 'inherit' },
    );
    if (res.status !== 0) status = res.status ?? 1;
  }
  return status;
}

/** Workspace-пакеты для графа затронутости (apps/*, packages/* с package.json). */
function readWorkspacePackages() {
  const packages = [];
  for (const root of ['apps', 'packages']) {
    if (!fs.existsSync(root)) continue;
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const dir = path.posix.join(root, entry.name);
      const manifest = path.join(dir, 'package.json');
      if (!fs.existsSync(manifest)) continue;
      const pkg = JSON.parse(fs.readFileSync(manifest, 'utf8'));
      const deps = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).filter((dep) =>
        dep.startsWith('@nodus/'),
      );
      packages.push({
        name: pkg.name,
        dir,
        deps,
        vitest: /(?:^|\s)vitest(?:\s|$)/.test(pkg.scripts?.test ?? ''),
      });
    }
  }
  return packages;
}

function runTest(base) {
  const files = collectChangedFiles(base);
  const plan = planChangedTests(files, readWorkspacePackages());
  if (plan.length === 0) {
    console.log('test:changed — затронутых vitest-пакетов нет.');
    return 0;
  }
  let status = 0;
  for (const item of plan) {
    if (item.mode === 'full') {
      // Потребитель затронут через зависимость: turbo сам поднимает `^build`
      // (свежий dist workspace-библиотек) перед `test` пакета.
      console.log(`test:changed — ${item.name} (полный прогон пакета, turbo)`);
      const res = spawnSync(process.execPath, [TURBO_BIN, 'run', 'test', '--filter', item.name], {
        stdio: 'inherit',
      });
      if (res.status !== 0) status = res.status ?? 1;
      continue;
    }
    const packageDir = path.resolve(item.dir);
    const vitestBin = path.resolve(packageDir, 'node_modules/vitest/vitest.mjs');
    const prefix = `${item.dir}/`;
    const pkgChanged = files
      .filter((f) => f.startsWith(prefix))
      .map((f) => f.slice(prefix.length))
      .filter((rel) => fs.existsSync(path.join(packageDir, rel)));
    const pkgSpec = COVERAGE_PACKAGES[item.name];
    const allFiles = collectPackageFiles(packageDir, {
      roots: pkgSpec?.roots ?? ['src'],
      extraFiles: pkgSpec?.extraFiles ?? [],
    });
    const reverseGraph = buildReverseImportGraph(allFiles, (rel) =>
      fs.readFileSync(path.join(packageDir, rel), 'utf8'),
    );
    const extraTests = selectPackageGuardTests(item.name, pkgChanged, packageDir);
    const { tests, truncated, totalReachable } = findAffectedTests(pkgChanged, reverseGraph, {
      extraTests,
    });
    if (tests.length === 0) {
      console.log(`test:changed — ${item.name} (затронутых тестов не найдено)`);
      continue;
    }
    const note = truncated ? ` (из ${totalReachable} транзитивных)` : '';
    console.log(`test:changed — ${item.name} (${tests.length} затронутых тест-ф.${note})`);
    const res = spawnSync(
      process.execPath,
      ['--max-old-space-size=6144', vitestBin, 'run', ...tests],
      { stdio: 'inherit', cwd: packageDir },
    );
    if (res.status !== 0) status = res.status ?? 1;
  }
  return status;
}

function runTypecheck(base) {
  // `...[base]` — изменённые с базы пакеты и их потребители (то же, что
  // `--affected`, но с явной базой сравнения — origin/main, а не локальный main).
  const res = spawnSync(
    process.execPath,
    [TURBO_BIN, 'run', 'typecheck', '--continue', `--filter=...[${base}]`],
    { stdio: 'inherit' },
  );
  return res.status ?? 1;
}

function main() {
  let opts;
  try {
    opts = parseChangedArgs(process.argv.slice(2));
  } catch (err) {
    console.error(err.message);
    console.error(
      'Использование: node scripts/changed.mjs <format|lint|test|typecheck> [--base <ref>]',
    );
    process.exit(2);
  }

  let status;
  try {
    const base = resolveBase(opts.base);
    status =
      opts.command === 'format'
        ? runFormat(base)
        : opts.command === 'lint'
          ? runLint(base)
          : opts.command === 'test'
            ? runTest(base)
            : runTypecheck(base);
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(2);
  }
  process.exit(status);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
