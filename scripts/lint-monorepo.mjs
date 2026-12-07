import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

/**
 * Пошаговый запуск ESLint по крупным частям монорепо с общим порогом
 * `--max-warnings`.
 *
 * Зачем: type-aware линтинг (`projectService: true`) в одном процессе Node
 * держит в памяти TypeScript-программы всех пакетов одновременно и упирается
 * в лимит кучи V8 (>10 ГБ) как локально, так и на раннерах GitHub Actions.
 * Разделение на изолированные дочерние процессы освобождает память между
 * проходами (замер 06.12.2026: `apps/api` ~4.9 ГБ heap, `apps/web` ~5.6 ГБ,
 * остальное ~1.1 ГБ), сохраняя 100% охват файлов и единый лимит
 * предупреждений по всему репозиторию.
 */

const HEAP_LIMIT_FLAG_RE = /(?:^|\s)--max[-_]old[-_]space[-_]size(?:=|\s+)\d+/;
const MIN_HEAP_MB = 4096;
const LARGE_HOST_RAM_MB = 12288;
const LARGE_HOST_HEAP_MB = 8192;

/**
 * Вычисляет безопасный потолок кучи V8 (`--max-old-space-size`, МБ) для
 * дочернего процесса ESLint:
 * - если вызывающая среда (CI или разработчик) уже явно задала лимит в
 *   `NODE_OPTIONS`, возвращает `null` — дочерний процесс наследует её без
 *   перезаписи (раньше CLI-флаг `4096` молча обрезал `NODE_OPTIONS=6144/8192`);
 * - на машинах с >= 12 ГБ RAM (публичный `ubuntu-latest` 16 ГБ и локальные ПК)
 *   даёт 8192 МБ — комфортный запас над текущими ~5.6 ГБ `apps/web` при >= 8 ГБ
 *   свободной памяти для ОС;
 * - на машинах с меньшей RAM (например, приватный раннер 8 ГБ) ограничивает
 *   кучу 75% физической памяти (минимум 4096 МБ), чтобы избежать убийства
 *   процесса Linux OOM-killer'ом (`exit 137`).
 */
export function resolveLintHeapLimitMb(
  totalMemBytes = os.totalmem(),
  nodeOptions = process.env.NODE_OPTIONS ?? '',
) {
  if (HEAP_LIMIT_FLAG_RE.test(nodeOptions)) return null;
  const totalMb = Math.floor(totalMemBytes / (1024 * 1024));
  if (totalMb >= LARGE_HOST_RAM_MB) return LARGE_HOST_HEAP_MB;
  return Math.max(MIN_HEAP_MB, Math.floor(totalMb * 0.75));
}

function main() {
  const maxWarningsArgIdx = process.argv.indexOf('--max-warnings');
  const maxWarnings =
    maxWarningsArgIdx >= 0 ? Number(process.argv[maxWarningsArgIdx + 1]) : Number.POSITIVE_INFINITY;
  if (Number.isNaN(maxWarnings) || maxWarnings < 0) {
    console.error('Invalid --max-warnings value');
    process.exit(2);
  }

  /** Все каталоги приложений из `apps/*` — новые приложения подхватятся автоматически. */
  const appDirs = readdirSync('apps', { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => `apps/${entry.name}`)
    .sort();

  /** Крупные приложения (`api`, `web`) гоняем отдельно, остальное — одним проходом. */
  const heavyApps = new Set(['apps/api', 'apps/web']);
  const batches = [
    ...appDirs.filter((dir) => heavyApps.has(dir)).map((dir) => [dir]),
    [
      ...appDirs.filter((dir) => !heavyApps.has(dir)),
      'packages',
      'tests',
      'scripts',
      'eslint.config.mjs',
      'lint-staged.config.mjs',
    ],
  ];

  const eslintBin = path.resolve('node_modules/eslint/bin/eslint.js');
  const heapLimitMb = resolveLintHeapLimitMb();
  const heapArgs = heapLimitMb === null ? [] : [`--max-old-space-size=${heapLimitMb}`];
  let totalErrors = 0;
  let totalWarnings = 0;

  for (const targets of batches) {
    const res = spawnSync(
      process.execPath,
      [...heapArgs, eslintBin, '--format', 'json', '--no-warn-ignored', ...targets],
      { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
    );

    if (res.error) {
      console.error(`Failed to launch eslint for [${targets.join(', ')}]:`, res.error);
      process.exit(2);
    }
    if (res.status !== 0 && res.status !== 1) {
      if (res.stderr) process.stderr.write(res.stderr);
      if (res.stdout) process.stdout.write(res.stdout);
      process.exit(res.status ?? 2);
    }

    /** @type {Array<{ filePath: string; errorCount: number; warningCount: number; messages: Array<{ line: number; column: number; severity: number; message: string; ruleId: string | null }> }>} */
    let results;
    try {
      results = JSON.parse(res.stdout);
    } catch (err) {
      console.error(`Failed to parse eslint JSON output for [${targets.join(', ')}]:`, err);
      if (res.stderr) process.stderr.write(res.stderr);
      process.exit(2);
    }

    for (const file of results) {
      totalErrors += file.errorCount;
      totalWarnings += file.warningCount;
      if (file.messages.length === 0) continue;
      console.log(`\n${file.filePath}`);
      for (const msg of file.messages) {
        const level = msg.severity === 2 ? 'error' : 'warning';
        const rule = msg.ruleId ? `  ${msg.ruleId}` : '';
        console.log(`  ${msg.line}:${msg.column}  ${level}  ${msg.message}${rule}`);
      }
    }
  }

  const totalProblems = totalErrors + totalWarnings;
  if (totalProblems > 0) {
    console.log(`\n✖ ${totalProblems} problems (${totalErrors} errors, ${totalWarnings} warnings)`);
  }

  if (totalErrors > 0) {
    process.exit(1);
  }
  if (totalWarnings > maxWarnings) {
    console.error(`\nESLint found too many warnings (maximum: ${maxWarnings}).`);
    process.exit(1);
  }
}

const isMain = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  main();
}
