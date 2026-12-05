/**
 * Классификация изменённых файлов для выбора минимально необходимого набора
 * джоб CI (#1218). Сохраняет быстрые полосы docs-only (#23) и data-only (#412)
 * и сужает кодовые PR строго по графу зависимостей монорепо.
 */

/** Файлы, которые не считаются исполняемым кодом (docs-only полоса, #23). */
const NON_CODE_PATTERNS = [
  /^docs\//,
  /\.md$/,
  /^\.gitignore$/,
  /^\.zcode\/agents\//,
  /^\.agents\/agents\//,
  /^apps\/web\/src\/features\/whats-new\/releases\/[^/]+\.json$/,
];

/** Файлы релизных заметок «Что нового» (полоса data-only, #412). */
const WHATS_NEW_RELEASE_PATTERN = /^apps\/web\/src\/features\/whats-new\/releases\/[^/]+\.json$/;

/** Конфиги форматирования (корневые и вложенные), правка которых требует полного `prettier --check .`. */
const PRETTIER_FULL_PATTERNS = [
  /(^|\/)\.prettierrc/,
  /(^|\/)\.prettierignore$/,
  /^package\.json$/,
  /^pnpm-lock\.yaml$/,
];

/** Файлы Docker/Compose/деплоя, правка которых включает точечную джобу `compose-check` (#1245). */
const COMPOSE_PATTERNS = [
  /^docker-compose.*\.ya?ml$/,
  /^compose.*\.ya?ml$/,
  /(^|\/)Dockerfile[^/]*$/,
  /^infra\//,
  /^\.env\.example$/,
  /^scripts\/prod-deploy.*\.mjs$/,
  /^scripts\/lib\/prod-deploy.*\.mjs$/,
  /^scripts\/check-compose\.mjs$/,
  /^scripts\/lib\/check-compose.*\.mjs$/,
];

/** Файлы CI workflow, правка которых также проверяет джобу `compose-check`. */
const CI_WORKFLOW_PATTERN = /^\.github\/workflows\/ci\.yml$/;

/**
 * Изолированные зоны монорепо с явным отображением на затронутые слои CI.
 * Любой кодовый файл, не попавший ни в одно правило ниже, включает полный прогон
 * (fail-safe: новый корневой конфиг или новый пакет никогда не проскочит мимо CI).
 */
const ISOLATED_ZONES = [
  {
    pattern: /^apps\/web\//,
    layers: ['web', 'e2e', 'e2e_formulas'],
  },
  {
    pattern: /^packages\/ui\//,
    layers: ['web', 'e2e', 'e2e_formulas'],
  },
  {
    pattern: /^apps\/api\//,
    layers: ['api', 'e2e', 'e2e_formulas'],
  },
  {
    pattern: /^apps\/gateway\//,
    layers: ['gateway', 'e2e', 'e2e_formulas'],
  },
  {
    pattern: /^packages\/contracts\//,
    layers: ['packages', 'web', 'api', 'gateway', 'e2e', 'e2e_formulas'],
  },
  {
    pattern: /^packages\/formula-engine\//,
    layers: ['packages', 'web', 'api', 'e2e', 'e2e_formulas'],
  },
  {
    pattern: /^apps\/desktop\//,
    layers: [],
  },
  {
    pattern: /^tests\/e2e\//,
    layers: ['e2e', 'e2e_formulas'],
  },
  {
    pattern: /^tests\/lint\//,
    layers: ['packages'],
  },
  {
    // Скрипт создания night-пользователей участвует в джобе e2e-formulas (#632).
    pattern: /^scripts\/night-users\.mjs$/,
    layers: ['scripts', 'e2e_formulas'],
  },
  {
    // Инфраструктурные файлы Compose/деплоя (#1245): запускают только scripts и compose-check,
    // не гоняя тяжёлые тесты приложений и E2E.
    pattern: /^(docker-compose.*\.ya?ml|compose.*\.ya?ml|infra\/.*|\.env\.example)$/,
    layers: ['scripts', 'compose'],
  },
  {
    pattern: /^scripts\//,
    layers: ['scripts'],
  },
];

/** Полный набор флагов для кодового прогона (push в main, schedule, корневые правки). */
function fullCodeResult({ data = false, compose = true } = {}) {
  return {
    code: true,
    data,
    web: true,
    api: true,
    gateway: true,
    packages: true,
    scripts: true,
    compose,
    e2e: true,
    e2e_formulas: true,
    prettier_full: true,
    has_coverage: true,
  };
}

/** Пустой набор флагов (docs-only или data-only). */
function emptyResult({ data = false } = {}) {
  return {
    code: false,
    data,
    web: false,
    api: false,
    gateway: false,
    packages: false,
    scripts: false,
    compose: false,
    e2e: false,
    e2e_formulas: false,
    prettier_full: false,
    has_coverage: false,
  };
}

/** Отбрасывает пустые элементы из списка путей (пробелы в именах не обрезаются, чтобы исключить маскировку под .md). */
export function normalizeChangedFiles(rawFiles) {
  return rawFiles.filter((file) => typeof file === 'string' && file.length > 0);
}

/** Проверяет, относится ли файл к исполняемому коду (не docs/md/whats-new). */
export function isCodeFile(file) {
  return !NON_CODE_PATTERNS.some((pattern) => pattern.test(file));
}

/**
 * Вычисляет матрицу затронутых слоёв CI по списку изменённых файлов и типу события.
 *
 * - `schedule` всегда запускает полный кодовый прогон (еженедельный аудит, #317).
 * - `push` с кодом всегда запускает полный прогон (инвариант #23: main проверен целиком),
 *   но `push` только с docs или «Что нового» остаётся на быстрых полосах (#412).
 * - `pull_request` включает только реально затронутые слои по графу зависимостей;
 *   неизвестные и корневые файлы безопасно включают полный прогон.
 */
export function classifyCiChanges(rawFiles, { eventName = 'pull_request' } = {}) {
  if (eventName === 'schedule') {
    return fullCodeResult({ data: false });
  }

  const files = normalizeChangedFiles(rawFiles);
  const hasData = files.some((file) => WHATS_NEW_RELEASE_PATTERN.test(file));
  const codeFiles = files.filter((file) => isCodeFile(file));

  if (codeFiles.length === 0) {
    return emptyResult({ data: hasData });
  }

  if (eventName !== 'pull_request') {
    // На push в main compose-check включается только если затронуты Docker/Compose/CI-файлы (#1245),
    // чтобы мерж обычных фич не дёргал лишние Docker Hub pull-ы; schedule гоняет всё.
    const hasComposeChanges = codeFiles.some(
      (file) => COMPOSE_PATTERNS.some((p) => p.test(file)) || CI_WORKFLOW_PATTERN.test(file),
    );
    return fullCodeResult({ data: hasData, compose: hasComposeChanges });
  }

  const result = {
    code: true,
    data: hasData,
    web: false,
    api: false,
    gateway: false,
    packages: false,
    scripts: false,
    compose: false,
    e2e: false,
    e2e_formulas: false,
    prettier_full: false,
    has_coverage: false,
  };

  for (const file of codeFiles) {
    if (PRETTIER_FULL_PATTERNS.some((pattern) => pattern.test(file))) {
      result.prettier_full = true;
    }
    if (COMPOSE_PATTERNS.some((pattern) => pattern.test(file))) {
      result.compose = true;
    }

    const matchedZone = ISOLATED_ZONES.find((zone) => zone.pattern.test(file));
    if (!matchedZone) {
      // Корневой конфиг, workflow CI, packages/config или новый неизвестный пакет → полный прогон.
      return fullCodeResult({ data: hasData });
    }

    for (const layer of matchedZone.layers) {
      result[layer] = true;
    }
  }

  // В смешанном PR с релизным JSON «Что нового» и кодом вне web всё равно
  // запускаем web-unit, чтобы отработал тест-страж `releases.test.ts` (#412).
  if (hasData) {
    result.web = true;
  }

  // `e2e-users.json` читается также юнит-тестами скриптов и обоими E2E.
  if (codeFiles.includes('tests/e2e/e2e-users.json')) {
    result.scripts = true;
  }

  result.has_coverage = result.web || result.api || result.gateway || result.packages;
  return result;
}
