import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';

/**
 * Пошаговый запуск ESLint по крупным частям монорепо с общим порогом
 * `--max-warnings`.
 *
 * Зачем: type-aware линтинг (`projectService: true`) в одном процессе Node
 * держит в памяти TypeScript-программы всех пакетов одновременно и упирается
 * в лимит кучи V8 (>6 ГБ) как локально, так и на раннерах GitHub Actions.
 * Разделение на изолированные дочерние процессы освобождает память между
 * проходами (пик ~2.5 ГБ вместо >6 ГБ), сохраняя 100% охват файлов и единый
 * лимит предупреждений по всему репозиторию.
 */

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
let totalErrors = 0;
let totalWarnings = 0;

for (const targets of batches) {
  const res = spawnSync(
    process.execPath,
    ['--max-old-space-size=4096', eslintBin, '--format', 'json', '--no-warn-ignored', ...targets],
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
