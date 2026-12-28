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
  isOnlyLegacyMaxLinesWarnings,
  parseLiveStackRunning,
  validateGateStamp,
} from './lib/gate-verify.mjs';
import { withSlotLock } from './lib/slot-lock.mjs';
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

/** Возвращает общий каталог очереди слотов внутри `git-common-dir` (единый для всех worktree, #1986). */
function getSlotsDir() {
  const commonDir = git(['rev-parse', '--path-format=absolute', '--git-common-dir']);
  return path.resolve(commonDir, 'nodus-gate-slots');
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

/**
 * Проверяет через настоящий ESLint (`--stdin --stdin-filename`), срабатывал ли
 * `nodus-internal/max-lines-warn` в версии файла из базовой ветки `base` (AST-точный чек,
 * 0% расхождения с `skipComments: true` и JSX-комментариями, #495).
 */
function isLegacyLongFileInBase(absFilePath, base) {
  const rel = path.relative(process.cwd(), absFilePath).replaceAll('\\', '/');
  try {
    const content = execFileSync('git', ['show', `${base}:${rel}`], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer: 5 * 1024 * 1024,
    });
    const eslintBin = path.resolve(DIRECT_NODE_BINS.eslint);
    const heapLimitMb = resolveLintHeapLimitMb();
    const heapArgs = heapLimitMb === null ? [] : [`--max-old-space-size=${heapLimitMb}`];
    const res = spawnSync(
      process.execPath,
      [...heapArgs, eslintBin, '--stdin', '--stdin-filename', absFilePath, '--format', 'json'],
      { input: content, encoding: 'utf8', maxBuffer: 5 * 1024 * 1024, shell: false },
    );
    const results = JSON.parse(res.stdout || '[]');
    return (
      Array.isArray(results) &&
      results.some((entry) =>
        (entry.messages ?? []).some((m) => m.ruleId === 'nodus-internal/max-lines-warn'),
      )
    );
  } catch {
    return false;
  }
}

/** Запускает ESLint в JSON-формате для анализа warning-ов без эскалации при чистом легаси I5. */
function runEslintJson(stepArgs) {
  const noCapArgs = stepArgs.filter(
    (a, idx, arr) => a !== '--max-warnings' && arr[idx - 1] !== '--max-warnings',
  );
  const eslintBin = path.resolve(DIRECT_NODE_BINS.eslint);
  const heapLimitMb = resolveLintHeapLimitMb();
  const heapArgs = heapLimitMb === null ? [] : [`--max-old-space-size=${heapLimitMb}`];
  const res = spawnSync(
    process.execPath,
    [...heapArgs, eslintBin, '--format', 'json', ...noCapArgs.slice(2)],
    { encoding: 'utf8', maxBuffer: 20 * 1024 * 1024, shell: false },
  );
  try {
    return { status: res.status ?? 1, results: JSON.parse(res.stdout || '[]') };
  } catch {
    return { status: res.status ?? 1, results: null };
  }
}

/** Выполняет шаг плана; тяжёлый полный `test:coverage` занимает общий слот очереди между worktree (#1986). */
async function runStep(step, base, { includeWorking = false, slotsDir = null } = {}) {
  const startedAt = Date.now();
  const execute = () => {
    const effectiveArgs =
      includeWorking && step.supportsWorkingFlag ? [...step.args, '--working'] : step.args;
    let exitCode = runCommand(step.cmd, effectiveArgs);
    let note = exitCode === 0 ? 'OK' : `exit ${exitCode}`;

    if (exitCode !== 0 && step.escalateWarningsToFullLint) {
      // Разбираем JSON-вывод точечного ESLint: если ошибок 0 и все warning-и — это
      // `max-lines-warn` в файлах, которые уже были >300 строк в `base`, не тратим 2.5 мин на полный `pnpm lint`.
      const jsonRun = runEslintJson(step.args);
      if (jsonRun.status === 0 && jsonRun.results) {
        if (
          isOnlyLegacyMaxLinesWarnings(jsonRun.results, (fp) => isLegacyLongFileInBase(fp, base))
        ) {
          exitCode = 0;
          note = 'OK (только легаси max-lines-warn из base — полный pnpm lint не нужен)';
          console.log(
            '✓ Все warning-и — легаси max-lines-warn из базовой ветки, храповик I5 не нарушен.',
          );
        } else {
          console.log(
            '⚠️  Точечный eslint нашёл новый warning — проверяем общий храповик I5 через `pnpm lint`...',
          );
          exitCode = runCommand('pnpm', ['lint']);
          note =
            exitCode === 0
              ? 'OK (храповик I5 подтверждён pnpm lint)'
              : `exit ${exitCode} (нарушен храповик I5)`;
        }
      }
    }
    return { exitCode, note };
  };

  const { exitCode, note } = step.requiresSlot
    ? await withSlotLock(slotsDir, step.id, execute)
    : execute();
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

/** Разбирает аргументы CLI (`--check`, `--plan`, `--full`, `--fast`, `--base <ref>`). */
function parseArgs(argv) {
  const opts = { base: 'main', check: false, plan: false, full: false, fast: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--check') opts.check = true;
    else if (arg === '--plan') opts.plan = true;
    else if (arg === '--full') opts.full = true;
    else if (arg === '--fast') opts.fast = true;
    else if (arg === '--base' && argv[i + 1]) opts.base = argv[++i];
  }
  return opts;
}

/** Точка входа CLI. */
async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const headSha = git(['rev-parse', 'HEAD']);
  const treeSha = git(['rev-parse', 'HEAD^{tree}']);
  const isClean = git(['status', '--porcelain']) === '';
  const changedFiles = collectChangedFiles(opts.base, !opts.check && !isClean);
  const existingFiles = new Set(changedFiles.filter((f) => fs.existsSync(f)));
  const plan = buildGatePlan(changedFiles, {
    base: opts.base,
    full: opts.full,
    fast: opts.fast,
    existingFiles,
  });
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
  const slotsDir = plan.steps.some((s) => s.requiresSlot) ? getSlotsDir() : null;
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
    const result = await runStep(step, opts.base, { includeWorking: !isClean, slotsDir });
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

  if (opts.fast) {
    console.log(
      '\n✅ Быстрый префлайт `--fast` зелёный (штамп не записан). Запусти `pnpm gate:verify` для полного прогона со штампом.',
    );
    return;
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
  await main();
}
