#!/usr/bin/env node
/**
 * Страховка локальных материалов (#807, #1706): папки `docs/product/interviews/`
 * и `.tmp-audit/` живут только на ПК владельца и закрыты `.gitignore`, поэтому
 * обычный `git add` их не берёт. Обойти правило можно только руками (`git add -f`)
 * или `--no-verify` — хук (режим `--staged`) и CI (режим `--tracked`) это ловят.
 *
 * Механизм: `git -c core.quotepath=false diff -z --cached --name-only --diff-filter=ACMRT`
 * (или `ls-files -z` в режиме `--tracked`), без октального экранирования кириллицы
 * и с регистронезависимым сравнением для Windows NTFS.
 */
import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Префиксы локальных каталогов в нижнем регистре, запрещённые к публикации. */
const BLOCKED_PREFIXES = ['docs/product/interviews/', '.tmp-audit/'];

/** Явно разрешённые файлы внутри защищённых каталогов (в нижнем регистре). */
const ALLOWED_FILES = new Set(['docs/product/interviews/readme.md']);

/** Разбирает NUL-разделённый список путей из вывода git (`-z`). */
export function parseNullDelimitedPaths(raw) {
  if (!raw) return [];
  return raw
    .split('\0')
    .map((entry) => entry.replace(/\\/g, '/').replace(/^\/+/, ''))
    .filter(Boolean);
}

/** Возвращает пути из списка, нарушающие запрет публикации локальных каталогов. */
export function findLocalOnlyOffenders(files) {
  return files.filter((file) => {
    const normalized = file.replace(/\\/g, '/').toLowerCase();
    const inBlockedDir = BLOCKED_PREFIXES.some((prefix) => normalized.startsWith(prefix));
    return inBlockedDir && !ALLOWED_FILES.has(normalized);
  });
}

/** Читает список файлов из индекса git (`--staged`) или всех отслеживаемых (`--tracked`). */
function readGitFiles(mode) {
  const args =
    mode === 'tracked'
      ? ['-c', 'core.quotepath=false', 'ls-files', '-z']
      : [
          '-c',
          'core.quotepath=false',
          'diff',
          '-z',
          '--cached',
          '--name-only',
          '--diff-filter=ACMRT',
        ];

  const raw = execFileSync('git', args, {
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  });
  return parseNullDelimitedPaths(raw);
}

/** Точка входа CLI: проверяет staged или tracked файлы и завершает процесс с кодом 1 при нарушении. */
function main() {
  const mode = process.argv.includes('--tracked') ? 'tracked' : 'staged';
  let files = [];
  try {
    files = readGitFiles(mode);
  } catch (error) {
    console.error('guard-local-only: не удалось прочитать список файлов git:', error.message);
    process.exit(1);
  }

  const offenders = findLocalOnlyOffenders(files);
  if (offenders.length > 0) {
    console.error('Остановлено: локальные материалы не публикуются в репозиторий (#807, #1706).');
    for (const file of offenders) console.error(`  ${file}`);
    if (mode === 'staged') {
      console.error('Уберите файлы из индекса: git restore --staged <файл>');
    } else {
      console.error('Удалите файлы из git: git rm --cached <файл>');
    }
    process.exit(1);
  }
}

/** Проверяет, запущен ли модуль напрямую, с учётом симлинков. */
function isDirectRun() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(resolve(process.argv[1]));
  } catch {
    return false;
  }
}

if (isDirectRun()) {
  main();
}
