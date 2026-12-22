#!/usr/bin/env node
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

import {
  DEFAULT_BASE,
  mergeChangedFiles,
  parseChangedArgs,
  pickLintTargets,
  pickPrettierTargets,
  planChangedTests,
} from './lib/changed-checks.mjs';
import { resolveLintHeapLimitMb } from './lint-monorepo.mjs';

/**
 * Быстрые команды проверки только изменённых файлов/пакетов (#1401):
 *   node scripts/changed.mjs format   [--base origin/main]  → pnpm format:changed
 *   node scripts/changed.mjs lint     [--base origin/main]  → pnpm lint:changed
 *   node scripts/changed.mjs test     [--base origin/main]  → pnpm test:changed
 *   node scripts/changed.mjs typecheck                      → pnpm typecheck:affected
 *
 * Задуманы для петли итераций (обратная связь за секунды): в сравнение входят
 * коммиты ветки относительно базы, незакоммиченные правки и untracked-файлы.
 * Финальный полный прогон перед PR — по-прежнему `pnpm gate:verify`/CI.
 */

/** Предел файлов на один запуск CLI — защита от переполнения командной строки Windows. */
const CHUNK_SIZE = 200;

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

function chunk(items, size) {
  const out = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

function runFormat(base) {
  const files = pickPrettierTargets(collectChangedFiles(base), (f) => fs.existsSync(f));
  if (files.length === 0) {
    console.log('format:changed — изменённых файлов для Prettier нет.');
    return 0;
  }
  const bin = path.resolve('node_modules/prettier/bin/prettier.cjs');
  console.log(`format:changed — Prettier по ${files.length} ф.`);
  let status = 0;
  for (const part of chunk(files, CHUNK_SIZE)) {
    const res = spawnSync(process.execPath, [bin, '--write', ...part], { stdio: 'inherit' });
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
  const bin = path.resolve('node_modules/eslint/bin/eslint.js');
  const heapMb = resolveLintHeapLimitMb();
  const heapArgs = heapMb === null ? [] : [`--max-old-space-size=${heapMb}`];
  console.log(`lint:changed — ESLint по ${files.length} ф.`);
  let status = 0;
  for (const part of chunk(files, CHUNK_SIZE)) {
    const res = spawnSync(
      process.execPath,
      [...heapArgs, bin, '--max-warnings', '0', '--no-warn-ignored', ...part],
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
    const vitestBin = path.resolve(item.dir, 'node_modules/vitest/vitest.mjs');
    const args =
      item.mode === 'changed' ? ['run', '--changed', base, '--passWithNoTests'] : ['run'];
    console.log(
      `test:changed — ${item.name} (${item.mode === 'changed' ? `--changed ${base}` : 'полный прогон пакета'})`,
    );
    const res = spawnSync(process.execPath, [vitestBin, ...args], {
      stdio: 'inherit',
      cwd: path.resolve(item.dir),
    });
    if (res.status !== 0) status = res.status ?? 1;
  }
  return status;
}

function runTypecheck() {
  const turboBin = path.resolve('node_modules/turbo/bin/turbo');
  const res = spawnSync(
    process.execPath,
    [turboBin, 'run', 'typecheck', '--affected', '--continue'],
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
  if (opts.command === 'typecheck') {
    status = runTypecheck();
  } else {
    const base = resolveBase(opts.base);
    status =
      opts.command === 'format'
        ? runFormat(base)
        : opts.command === 'lint'
          ? runLint(base)
          : runTest(base);
  }
  process.exit(status);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
