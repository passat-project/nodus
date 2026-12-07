#!/usr/bin/env node
// Проверка гигиены каталога ловушек `docs/gotchas/`. Запуск:
//   pnpm gotchas:check
// Блокеры — код выхода 1; предупреждения — код 0.

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { validateGotchas } from './lib/gotchas.mjs';

/** Корень репозитория, вычисленный относительно скрипта. */
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
/** Каталог файлов ловушек. */
const gotchasDir = resolve(repoRoot, 'docs/gotchas');
/** Индексный файл каталога ловушек. */
const readmePath = resolve(gotchasDir, 'README.md');

/** Аварийное завершение при отсутствии обязательных путей. */
const stop = (message) => {
  console.error(message);
  process.exit(2);
};

if (!existsSync(gotchasDir)) stop(`Не найден каталог gotchas: ${gotchasDir}`);
if (!existsSync(readmePath)) stop(`Не найден индекс gotchas: ${readmePath}`);

const readmeText = readFileSync(readmePath, 'utf8');
const files = readdirSync(gotchasDir)
  .filter((file) => file.endsWith('.md') && file !== 'README.md')
  .sort()
  .map((filename) => ({ filename, text: readFileSync(resolve(gotchasDir, filename), 'utf8') }));

const { results, stats } = validateGotchas({ readmeText, files });
const icon = { OK: '✓', WARN: '⚠', FAIL: '✗' };

console.log('\ngotchas:check — docs/gotchas/');
for (const result of results) {
  console.log(`${icon[result.status]} ${result.name}`);
  for (const detail of result.details) console.log(`    ${detail}`);
}

console.log(
  `\nОбластей: ${stats.areaCount}, записей: ${stats.totalBullets}, общий объём: ${stats.totalKb} КБ.`,
);

const fails = results.filter((result) => result.status === 'FAIL').length;
const warns = results.filter((result) => result.status === 'WARN').length;
console.log(
  `Итог: ${fails ? `${fails} блокирующих` : 'без блокеров'}${warns ? `, ${warns} предупреждений` : ''} — ${fails ? 'НЕ ПРОЙДЕН' : 'ПРОЙДЕН'}\n`,
);
process.exit(fails ? 1 : 0);
