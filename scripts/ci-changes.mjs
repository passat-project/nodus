#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

import { classifyCiChanges } from './lib/ci-changes.mjs';

/**
 * CLI-скрипт джобы `changes` в `.github/workflows/ci.yml` (#1218).
 * Вычисляет список изменённых файлов (безопасно через env без интерполяции в shell),
 * классифицирует затронутые слои и записывает булевы outputs в `$GITHUB_OUTPUT`.
 */

const ZERO_SHA = '0000000000000000000000000000000000000000';

/** Возвращает список изменённых файлов для текущего события GitHub Actions (NUL-разделитель без искажения имён). */
function collectChangedFiles(eventName) {
  if (eventName === 'schedule') return [];

  const gitArgs = ['diff', '-z', '--name-only'];
  if (eventName === 'pull_request') {
    const baseRef = process.env.BASE_REF;
    if (!baseRef) {
      throw new Error('BASE_REF не задан для события pull_request');
    }
    gitArgs.push(`origin/${baseRef}...HEAD`, '--');
  } else {
    // Весь пуш целиком (#412): код в ранних коммитах мультикоммитного пуша не ускользает.
    const beforeSha = process.env.BEFORE_SHA;
    if (beforeSha && beforeSha !== ZERO_SHA) {
      gitArgs.push(beforeSha, 'HEAD', '--');
    } else {
      gitArgs.push('HEAD~1', '--');
    }
  }

  const output = execFileSync('git', gitArgs, {
    encoding: 'utf8',
    maxBuffer: 20 * 1024 * 1024,
  });
  return output.split('\0').filter((file) => file.length > 0);
}

const eventName = process.env.GITHUB_EVENT_NAME || 'pull_request';
const files = collectChangedFiles(eventName);
const flags = classifyCiChanges(files, { eventName });

const outputLines = Object.entries(flags).map(([key, value]) => `${key}=${String(value)}`);
if (process.env.GITHUB_OUTPUT) {
  fs.appendFileSync(process.env.GITHUB_OUTPUT, `${outputLines.join('\n')}\n`);
}

console.log(`CI scope (${eventName}):`);
for (const line of outputLines) {
  console.log(`  ${line}`);
}

if (process.env.GITHUB_STEP_SUMMARY) {
  const rows = Object.entries(flags)
    .map(([key, value]) => `| \`${key}\` | ${value ? '✅' : '⏭️'} |`)
    .join('\n');
  fs.appendFileSync(
    process.env.GITHUB_STEP_SUMMARY,
    `\n## Затронутые слои CI (\`${eventName}\`)\n\n| Слой | Запуск |\n| --- | :---: |\n${rows}\n`,
  );
}
