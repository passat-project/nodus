#!/usr/bin/env node
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

import {
  GATE_STAMP_VERSION,
  buildGatePlan,
  formatStampMarkdown,
  parseLiveStackRunning,
  validateGateStamp,
} from './lib/gate-verify.mjs';
import { resolveLintHeapLimitMb } from './lint-monorepo.mjs';

/**
 * Единый быстрый локальный гейт Nodus (`pnpm gate:verify`).
 *
 * Запускается исполнителем ОДИН раз перед валидацией субагентами: гоняет
 * оптимальный набор проверок только по затронутым слоям (включая `diff-coverage`
 * и `format:check`) и ставит штамп на точный `HEAD` в `.git/nodus-gate-stamp.json`.
 * Субагент `code-reviewer` за 1 секунду проверяет штамп через `pnpm gate:verify --check`
 * вместо повторного многоминутного прогона тех же команд.
 */

const STAMP_FILENAME = 'nodus-gate-stamp.json';
const IS_WIN = process.platform === 'win32';

/** Выполняет read-only команду git и возвращает обрезанный stdout. */
function git(args) {
  return execFileSync('git', ['-c', 'core.quotepath=false', ...args], {
    encoding: 'utf8',
    maxBuffer: 20 * 1024 * 1024,
  }).trim();
}

/** Возвращает путь к файлу штампа внутри `git-dir` (изолирован для каждого worktree). */
function getStampPath() {
  const gitDir = git(['rev-parse', '--git-dir']);
  return path.resolve(gitDir, STAMP_FILENAME);
}

/** Проверяет, активна ли живая песочница live-stack в текущем рабочем дереве. */
function isLiveStackActive() {
  try {
    const out = execFileSync(process.execPath, ['scripts/live-stack.mjs', 'status'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 8000,
    });
    return parseLiveStackRunning(out);
  } catch {
    return false;
  }
}

/** Собирает список изменённых файлов относительно `base` (учитывая и рабочее дерево при `--working`). */
function collectChangedFiles(base, includeWorking) {
  const diffArgs = includeWorking
    ? ['diff', '-z', '--no-renames', '--name-only', base]
    : ['diff', '-z', '--no-renames', '--name-only', `${base}...HEAD`];
  const raw = execFileSync('git', ['-c', 'core.quotepath=false', ...diffArgs], {
    encoding: 'utf8',
    maxBuffer: 20 * 1024 * 1024,
  });
  return raw.split('\0').filter(Boolean);
}

/** Сопоставление `pnpm exec <bin>` с прямыми JS-точками входа, чтобы не использовать `shell: true`. */
const DIRECT_NODE_BINS = {
  prettier: 'node_modules/prettier/bin/prettier.cjs',
  eslint: 'node_modules/eslint/bin/eslint.js',
};

/** Запускает один шаг плана синхронно без `shell: true` (защита от DEP0190 и экранирования на Windows). */
function runCommand(cmd, args) {
  let execCmd = cmd;
  let execArgs = args;

  if (cmd === 'pnpm' && args[0] === 'exec' && DIRECT_NODE_BINS[args[1]]) {
    const binPath = path.resolve(DIRECT_NODE_BINS[args[1]]);
    if (fs.existsSync(binPath)) {
      const heapLimitMb = args[1] === 'eslint' ? resolveLintHeapLimitMb() : null;
      const heapArgs = heapLimitMb === null ? [] : [`--max-old-space-size=${heapLimitMb}`];
      execCmd = process.execPath;
      execArgs = [...heapArgs, binPath, ...args.slice(2)];
    }
  }
  if (execCmd === 'pnpm' && IS_WIN) {
    execCmd = process.env.ComSpec || 'cmd.exe';
    execArgs = ['/d', '/s', '/c', 'pnpm', ...execArgs];
  }

  const res = spawnSync(execCmd, execArgs, {
    stdio: 'inherit',
    shell: false,
  });
  return res.status ?? 1;
}

/** Выполняет шаг плана; для точечного ESLint при предупреждении в легаси-файле допроверяет общий храповик `pnpm lint`. */
function runStep(step) {
  const startedAt = Date.now();
  let exitCode = runCommand(step.cmd, step.args);
  let note = exitCode === 0 ? 'OK' : `exit ${exitCode}`;

  if (exitCode !== 0 && step.escalateWarningsToFullLint) {
    // Проверяем: это реальная error или только warning в легаси-файле >300 строк?
    const noCapArgs = step.args.filter(
      (a, idx, arr) => a !== '--max-warnings' && arr[idx - 1] !== '--max-warnings',
    );
    const errorOnlyExit = runCommand(step.cmd, noCapArgs);
    if (errorOnlyExit === 0) {
      console.log(
        '⚠️  Точечный eslint нашёл warning — проверяем общий храповик I5 через `pnpm lint`...',
      );
      exitCode = runCommand('pnpm', ['lint']);
      note =
        exitCode === 0
          ? 'OK (храповик I5 подтверждён pnpm lint)'
          : `exit ${exitCode} (нарушен храповик I5)`;
    }
  }

  const durationSec = (Date.now() - startedAt) / 1000;
  return {
    id: step.id,
    label: step.label,
    status: exitCode === 0 ? 'pass' : 'fail',
    exitCode,
    durationSec,
    note,
  };
}

/** Разбирает аргументы CLI (`--check`, `--plan`, `--full`, `--base <ref>`). */
function parseArgs(argv) {
  const opts = { base: 'main', check: false, plan: false, full: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--check') opts.check = true;
    else if (arg === '--plan') opts.plan = true;
    else if (arg === '--full') opts.full = true;
    else if (arg === '--base' && argv[i + 1]) opts.base = argv[++i];
  }
  return opts;
}

/** Точка входа CLI. */
function main() {
  const opts = parseArgs(process.argv.slice(2));
  const headSha = git(['rev-parse', 'HEAD']);
  const treeSha = git(['rev-parse', 'HEAD^{tree}']);
  const isClean = git(['status', '--porcelain']) === '';
  const changedFiles = collectChangedFiles(opts.base, !opts.check && !isClean);
  const existingFiles = new Set(changedFiles.filter((f) => fs.existsSync(f)));
  const plan = buildGatePlan(changedFiles, { base: opts.base, full: opts.full, existingFiles });
  const stampPath = getStampPath();

  if (opts.plan) {
    console.log(
      `План pnpm gate:verify (${plan.mode}, base=${opts.base}, файлов=${plan.fileCount}):`,
    );
    if (plan.steps.length === 0) console.log('  - проверок не требуется');
    for (const s of plan.steps) console.log(`  - [${s.id}] ${s.label}`);
    return;
  }

  if (opts.check) {
    let stamp = null;
    if (fs.existsSync(stampPath)) {
      try {
        stamp = JSON.parse(fs.readFileSync(stampPath, 'utf8'));
      } catch {
        stamp = null;
      }
    }
    const validation = validateGateStamp(stamp, { headSha, treeSha, isClean, expectedPlan: plan });
    if (!validation.valid) {
      console.error('Штамп pnpm gate:verify НЕ ВАЛИДЕН:');
      for (const err of validation.errors) console.error(`  - ${err}`);
      process.exit(1);
    }
    console.log(formatStampMarkdown(stamp));
    return;
  }

  const liveStackActive = plan.steps.some((s) => s.affectsDist) && isLiveStackActive();
  const checks = [];
  let allPassed = true;

  console.log(
    `=== pnpm gate:verify (${plan.mode}, ${headSha.slice(0, 9)}, шагов: ${plan.steps.length}) ===`,
  );
  for (const step of plan.steps) {
    // Быстрые статические шаги (`format:check`, `lint`, `typecheck`) добегают ВСЕ,
    // чтобы за один прогон показать все ошибки; перед тяжёлыми шагами останавливаемся.
    if (!allPassed && step.phase !== 'static') break;
    if (step.affectsDist && liveStackActive) {
      checks.push({
        id: step.id,
        label: step.label,
        status: 'skip',
        exitCode: 0,
        durationSec: 0,
        skipReason: 'live-stack-active',
        note: 'пропущено: активна песочница live-stack (защита dist)',
      });
      console.log(`⏭️  [${step.id}] пропущено (активна песочница live-stack)`);
      continue;
    }
    console.log(`\n▶ [${step.id}] ${step.label}`);
    const result = runStep(step);
    checks.push(result);
    if (result.status !== 'pass') {
      allPassed = false;
      if (step.phase !== 'static') break;
    }
  }

  if (!allPassed) {
    const failedIds = checks.filter((c) => c.status === 'fail').map((c) => c.id);
    console.error(`\n❌ pnpm gate:verify провален (${failedIds.join(', ')}) — штамп не записан.`);
    process.exit(1);
  }

  if (!isClean) {
    console.warn(
      '\n⚠️  Все проверки зелёные, но в рабочем дереве есть незакоммиченные правки: штамп не записан. Закоммить изменения и повтори `pnpm gate:verify`.',
    );
    return;
  }

  const stamp = {
    version: GATE_STAMP_VERSION,
    commitSha: headSha,
    treeSha,
    baseRef: opts.base,
    mode: plan.mode,
    createdAt: new Date().toISOString(),
    allPassed: true,
    checks,
  };
  fs.writeFileSync(stampPath, `${JSON.stringify(stamp, null, 2)}\n`, 'utf8');
  console.log(`\n✅ Штамп записан (${stampPath})\n`);
  console.log(formatStampMarkdown(stamp));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
