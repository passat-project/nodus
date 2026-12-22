/**
 * Чистые функции быстрых команд проверки изменённых файлов (#1401):
 * `pnpm format:changed`, `pnpm lint:changed`, `pnpm test:changed`.
 * CLI и git/fs-обвязка — `scripts/changed.mjs`.
 */

/** Расширения, которые форматирует Prettier (тот же набор, что у `gate:verify`). */
export const PRETTIER_EXT_RE = /\.(?:[cm]?[jt]sx?|json|md|ya?ml|css|scss|html)$/;
/** Расширения, которые проверяет ESLint. */
export const LINTABLE_EXT_RE = /\.(?:[cm]?[jt]sx?)$/;
/** База сравнения по умолчанию — как у `diff-coverage` и `review:plan`. */
export const DEFAULT_BASE = 'origin/main';
/** Доступные подкоманды CLI. */
export const CHANGED_COMMANDS = ['format', 'lint', 'test', 'typecheck'];

/**
 * Разбирает `argv` CLI: подкоманда + опциональный `--base <ref>`.
 * Неизвестная команда — ошибка (опечатка не должна молча форматировать всё).
 */
export function parseChangedArgs(argv, defaultBase = DEFAULT_BASE) {
  const [command, ...rest] = argv;
  if (!CHANGED_COMMANDS.includes(command)) {
    throw new Error(
      `Неизвестная команда «${command ?? ''}». Доступны: ${CHANGED_COMMANDS.join(', ')}.`,
    );
  }
  let base = defaultBase;
  for (let i = 0; i < rest.length; i += 1) {
    if (rest[i] === '--base' && rest[i + 1]) base = rest[++i];
  }
  return { command, base };
}

/** Объединяет списки путей из git-команд в отсортированный уникальный список. */
export function mergeChangedFiles(...lists) {
  return [...new Set(lists.flat().filter(Boolean))].sort();
}

/** Файлы для Prettier: подходящее расширение и существующий файл (удалённые не трогаем). */
export function pickPrettierTargets(files, exists) {
  return files.filter((file) => PRETTIER_EXT_RE.test(file) && exists(file));
}

/** Файлы для ESLint: JS/TS-расширения и существующий файл. */
export function pickLintTargets(files, exists) {
  return files.filter((file) => LINTABLE_EXT_RE.test(file) && exists(file));
}

/** Пакет-владелец файла — самый длинный подходящий префикс каталога (`apps/web/...`). */
export function ownerPackage(file, packages) {
  let owner = null;
  for (const pkg of packages) {
    if (file === pkg.dir || file.startsWith(`${pkg.dir}/`)) {
      if (!owner || pkg.dir.length > owner.dir.length) owner = pkg;
    }
  }
  return owner;
}

/**
 * Затронутые пакеты: владельцы изменённых файлов и их транзитивные потребители
 * (по workspace-зависимостям `@nodus/*` из `package.json`). Корневые файлы вне
 * пакетов (docs, scripts, конфиги) пакетов не задевают — для них полный гейт/CI.
 */
export function computeAffectedPackages(changedFiles, packages) {
  const direct = new Set();
  for (const file of changedFiles) {
    const owner = ownerPackage(file, packages);
    if (owner) direct.add(owner.name);
  }
  const affected = new Set(direct);
  let grew = true;
  while (grew) {
    grew = false;
    for (const pkg of packages) {
      if (affected.has(pkg.name)) continue;
      if (pkg.deps.some((dep) => affected.has(dep))) {
        affected.add(pkg.name);
        grew = true;
      }
    }
  }
  return { direct, affected };
}

/**
 * План прогона юнит-тестов по затронутым vitest-пакетам (#1401):
 *  - пакет с СОБСТВЕННЫМИ изменёнными файлами — `vitest run --changed <base>`
 *    (фильтрация по графу импортов внутри пакета);
 *  - пакет, затронутый только через зависимость, — полный `vitest run`
 *    (изменённый файл лежит вне его каталога, `--changed` его не увидит).
 */
export function planChangedTests(changedFiles, packages) {
  const { direct, affected } = computeAffectedPackages(changedFiles, packages);
  return packages
    .filter((pkg) => pkg.vitest && affected.has(pkg.name))
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((pkg) => ({
      name: pkg.name,
      dir: pkg.dir,
      mode: direct.has(pkg.name) ? 'changed' : 'full',
    }));
}
