import fs from 'node:fs';
import path from 'node:path';

/**
 * Быстрый обратный граф локальных импортов TypeScript/JavaScript-пакета (#1884).
 *
 * Заменяет медленный `vitest --changed` (45–60 с на парсинге 4 000+ файлов web)
 * лёгким линейным сканированием относительных импортов (~200–400 мс на пакет)
 * для точечного локального прогона затронутых тестов в `pnpm gate:verify`
 * и `pnpm test:changed`.
 */

/** Каталоги, пропускаемые при обходе исходников пакета. */
const IGNORED_DIRS = new Set([
  'node_modules',
  'dist',
  'coverage',
  'coverage-integration',
  'generated',
  '.turbo',
]);

/** Расширения файлов исходного кода и тестов, участвующих в графе импортов. */
const CODE_EXT_RE = /\.[cm]?[jt]sx?$/;

/** Паттерн тестового файла внутри пакета. */
export const PACKAGE_TEST_RE = /\.(?:test|spec)\.[cm]?[jt]sx?$/;

/** Порядок подбора расширений при разрешении относительных импортов (в т.ч. `.js` → `.ts`/`.tsx`). */
const RESOLVE_EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'];

/** Линейные регулярные выражения (без риска ReDoS) для извлечения относительных спецификаторов. */
const FROM_SPEC_RE = /\bfrom\s+['"](\.[^'"]+)['"]/g;
const SIDE_EFFECT_IMPORT_RE = /(?:^|[;\n])\s*import\s+['"](\.[^'"]+)['"]/g;
const VITEST_MOCK_RE =
  /\bvi\.(?:mock|doMock|importActual)\s*(?:<[^>]*>)?\s*\(\s*['"](\.[^'"]+)['"]/g;
const DYNAMIC_IMPORT_RE = /\bimport\s*\(\s*['"](\.[^'"]+)['"]\s*\)/g;

/** Рекурсивно собирает все кодовые файлы пакета в POSIX-формате относительно `pkgDir`. */
export function collectPackageFiles(pkgDir, { roots = ['src'], extraFiles = [] } = {}) {
  const result = [];
  const walk = (absDir, relPrefix) => {
    if (!fs.existsSync(absDir)) return;
    for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (IGNORED_DIRS.has(entry.name)) continue;
        walk(path.join(absDir, entry.name), relPrefix ? `${relPrefix}/${entry.name}` : entry.name);
        continue;
      }
      if (!CODE_EXT_RE.test(entry.name) || entry.name.endsWith('.d.ts')) continue;
      result.push(relPrefix ? `${relPrefix}/${entry.name}` : entry.name);
    }
  };

  for (const root of roots) {
    walk(path.join(pkgDir, root), root);
  }
  for (const extra of extraFiles) {
    if (fs.existsSync(path.join(pkgDir, extra))) {
      result.push(extra.replaceAll('\\', '/'));
    }
  }
  return [...new Set(result)].sort();
}

/** Извлекает уникальные относительные спецификаторы импорта (`./...`, `../...`) из текста файла. */
export function extractLocalSpecifiers(sourceText, { includeDynamic = false } = {}) {
  const specs = new Set();
  const patterns = includeDynamic
    ? [FROM_SPEC_RE, SIDE_EFFECT_IMPORT_RE, VITEST_MOCK_RE, DYNAMIC_IMPORT_RE]
    : [FROM_SPEC_RE, SIDE_EFFECT_IMPORT_RE, VITEST_MOCK_RE];

  for (const baseRe of patterns) {
    const re = new RegExp(baseRe.source, baseRe.flags);
    let match;
    while ((match = re.exec(sourceText)) !== null) {
      if (match[1]) specs.add(match[1]);
    }
  }
  return [...specs];
}

/** Разрешает относительный импорт `specifier` из файла `fromFile` по множеству существующих файлов пакета. */
export function resolveRelativeImport(fromFile, specifier, fileSet) {
  if (!specifier || !specifier.startsWith('.')) return null;
  const fromDir = path.posix.dirname(fromFile);
  const raw = path.posix.normalize(path.posix.join(fromDir, specifier));
  if (fileSet.has(raw)) return raw;

  const stripped = raw.replace(/\.[cm]?jsx?$/, '');
  for (const ext of RESOLVE_EXTENSIONS) {
    const candidate = `${stripped}${ext}`;
    if (fileSet.has(candidate)) return candidate;
  }
  const dirBase = stripped.replace(/\/+$/, '');
  const indexPrefix = dirBase && dirBase !== '.' ? `${dirBase}/` : '';
  for (const ext of RESOLVE_EXTENSIONS) {
    const indexCandidate = `${indexPrefix}index${ext}`;
    if (fileSet.has(indexCandidate)) return indexCandidate;
  }
  return null;
}

/**
 * Строит обратный граф импортов: `targetFile -> Set<importerFile>`.
 * Для обычных модулей не включает ленивые `import(...)` по умолчанию, чтобы правка экрана
 * не тянула через роутер десятки несвязанных тестов; для тестовых файлов (`*.test.*`)
 * динамические `await import(...)` включаются всегда, т.к. тесты — листья графа (#1884).
 */
export function buildReverseImportGraph(files, readFile, { includeDynamic = false } = {}) {
  const fileSet = new Set(files);
  const reverse = new Map();

  for (const file of files) {
    let text;
    try {
      text = readFile(file);
    } catch {
      continue;
    }
    const specs = extractLocalSpecifiers(text, {
      includeDynamic: includeDynamic || PACKAGE_TEST_RE.test(file),
    });
    for (const spec of specs) {
      const target = resolveRelativeImport(file, spec, fileSet);
      if (!target || target === file) continue;
      let parents = reverse.get(target);
      if (!parents) {
        parents = new Set();
        reverse.set(target, parents);
      }
      parents.add(file);
    }
  }
  return reverse;
}

/**
 * Находит затронутые тесты вверх по обратному графу импортов (BFS по слоям).
 *
 * Гарантии:
 * - Изменённые тестовые файлы (глубина 0) и прямые тесты изменённых файлов (глубина 1)
 *   включаются ВСЕГДА, даже если их больше `maxTests`.
 * - Транзитивные тесты глубин 2..`maxDepth` добираются послойно до потолка `maxTests`,
 *   чтобы правка базового хелпера оставалась быстрой локально (полный прогон выполнит CI).
 */
export function findAffectedTests(
  seedFiles,
  reverseGraph,
  { maxDepth = 4, maxTests = 80, extraTests = [] } = {},
) {
  const selected = new Set();
  const reachable = new Set();
  const visited = new Set();
  let frontier = [];

  for (const extra of extraTests) {
    if (PACKAGE_TEST_RE.test(extra)) {
      selected.add(extra);
      reachable.add(extra);
    }
  }

  for (const rawSeed of seedFiles) {
    const seed = rawSeed.replaceAll('\\', '/');
    if (visited.has(seed)) continue;
    visited.add(seed);
    frontier.push(seed);
    if (PACKAGE_TEST_RE.test(seed)) {
      selected.add(seed);
      reachable.add(seed);
    }
  }

  let truncated = false;
  for (let depth = 1; depth <= maxDepth && frontier.length > 0; depth += 1) {
    const nextFrontier = [];
    const layerTests = [];

    for (const node of frontier) {
      const parents = reverseGraph.get(node);
      if (!parents) continue;
      for (const parent of parents) {
        if (visited.has(parent)) continue;
        visited.add(parent);
        nextFrontier.push(parent);
        if (PACKAGE_TEST_RE.test(parent)) {
          layerTests.push(parent);
        }
      }
    }

    layerTests.sort();
    for (const testFile of layerTests) {
      reachable.add(testFile);
      if (selected.has(testFile)) continue;
      if (depth <= 1 || selected.size < maxTests) {
        selected.add(testFile);
      } else {
        truncated = true;
      }
    }
    frontier = nextFrontier;
  }

  return {
    tests: [...selected].sort(),
    truncated,
    totalReachable: reachable.size,
  };
}
