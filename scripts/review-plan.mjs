import { execFileSync } from 'node:child_process';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

import * as r from './lib/review-plan-rules.mjs';

export { parseDiffContent, parseNumstat } from './lib/review-plan-rules.mjs';

/**
 * Детерминированный диспетчер валидации Nodus (`pnpm review:plan`).
 * По `git diff` (список файлов + контент изменённых строк) определяет уровень риска,
 * соответствие бюджету размера PR и точный обязательный состав субагентов-валидаторов.
 */

/** Проверяет, является ли файл чисто тестовым (охранные inventory/guard-тесты — исключение). */
const isTestOnlyFile = (p) => r.TEST_FILE_RE.test(p) && !r.GUARD_TEST_RE.test(p);

/** Проверяет, относится ли файл к обычным docs вне канона процесса и `docs/pr-assets/`. */
const isPlainDocFile = (p) =>
  r.DOCS_ONLY_RE.test(p) && !r.PROCESS_CANON_RE.test(p) && !r.PR_ASSETS_RE.test(p);

/** Дедуплицирует пути с сохранением порядка первого попадания. */
const uniquePaths = (list) => [...new Set(list)];

/** Собирает затронутые API-модули и Web-фичи с признаком обновления их `README.md`. */
function collectTouchedModules(paths) {
  const pathSet = new Set(paths);
  const modules = new Map();
  for (const p of paths) {
    if (isTestOnlyFile(p) || p.endsWith('README.md')) continue;
    const m = p.match(/^(apps\/(?:api\/src\/modules|web\/src\/features)\/[^/]+)\//);
    if (m) modules.set(m[1], pathSet.has(`${m[1]}/README.md`));
  }
  return [...modules.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([dir, readmeUpdated]) => ({ dir, readmeUpdated }));
}

/** Вычисляет уровень риска ветки по числу продуктовых файлов, строк и поверхностей. */
function computeRiskTier({ needCodeReviewer, productCount, productLines, hasSensitive }) {
  if (!needCodeReviewer) return 'docs-only';
  if (productCount > r.MEGA_MIN_FILES || productLines > r.MEGA_MIN_LINES) return 'mega';
  if (productCount > r.PR_BUDGET_MAX_FILES || productLines > r.PR_BUDGET_MAX_LINES) {
    return 'oversized';
  }
  if (productCount > r.HEAVY_MIN_FILES || productLines > r.HEAVY_MIN_LINES) return 'heavy';
  if (productCount <= r.TRIVIAL_MAX_FILES && productLines <= r.TRIVIAL_MAX_LINES && !hasSensitive) {
    return 'trivial';
  }
  return 'standard';
}

/** Вычисляет детерминированный план валидации по списку записей диффа и (опционально) его контенту. */
export function buildReviewPlan(entries, contentByFile) {
  const hasPatch = contentByFile instanceof Map;
  const hasMarker = (filePath, re) =>
    (contentByFile?.get(filePath) ?? []).some((line) => re.test(line));

  const paths = entries.map((e) => e.path);
  const additions = entries.reduce((sum, e) => sum + e.additions, 0);
  const deletions = entries.reduce((sum, e) => sum + e.deletions, 0);
  const productEntries = entries.filter(
    (e) =>
      !isTestOnlyFile(e.path) && !r.DOCS_ONLY_RE.test(e.path) && !r.STYLE_OR_ASSET_RE.test(e.path),
  );
  const productPaths = productEntries.map((e) => e.path);
  const productLines = productEntries.reduce((sum, e) => sum + e.additions + e.deletions, 0);
  const runtimeLines = productEntries
    .filter((e) => r.RUNTIME_CODE_RE.test(e.path))
    .reduce((sum, e) => sum + e.additions + e.deletions, 0);

  const hasProcessCanon = paths.some((p) => r.PROCESS_CANON_RE.test(p));
  const prAssetsHits = paths.filter((p) => r.PR_ASSETS_RE.test(p));
  const needCodeReviewer = entries.some((e) => !isPlainDocFile(e.path)) || hasProcessCanon;

  const accessHits = uniquePaths(
    productPaths.filter((p) => {
      if (r.ACCESS_DIRECT_RE.test(p)) return true;
      if (!r.API_MODULE_CODE_RE.test(p)) return false;
      return hasPatch ? hasMarker(p, r.ACCESS_CONTENT_RE) : r.ACCESS_FALLBACK_RE.test(p);
    }),
  );

  const appsecHits = uniquePaths(
    productPaths.filter((p) => {
      if (r.APPSEC_DIRECT_RE.test(p)) return true;
      if (!hasPatch) return false;
      if (hasMarker(p, r.APPSEC_CONTENT_RE)) return true;
      if (r.SERVER_CODE_RE.test(p) && hasMarker(p, r.APPSEC_SERVER_FETCH_RE)) return true;
      return r.WEB_CODE_RE.test(p) && hasMarker(p, r.APPSEC_WEB_CONTENT_RE);
    }),
  );

  const dataDbHits = uniquePaths(
    productPaths.filter((p) => {
      if (r.DATA_DB_DIRECT_RE.test(p)) return true;
      if (!r.API_CODE_RE.test(p)) return false;
      return hasPatch ? hasMarker(p, r.DATA_DB_CONTENT_RE) : r.DATA_DB_FALLBACK_RE.test(p);
    }),
  );

  const perfHits = uniquePaths(
    productPaths.filter((p) => {
      if (r.PERF_DIRECT_RE.test(p)) return true;
      return hasPatch && r.RUNTIME_CODE_RE.test(p) && hasMarker(p, r.PERF_CONTENT_RE);
    }),
  );

  const frontendHits = productPaths.filter(
    (p) => r.FRONTEND_LOGIC_RE.test(p) && !r.I18N_ONLY_RE.test(p),
  );

  const reviewers = [];
  const skipped = [];
  const register = (name, enabled, reason, sampleFiles = []) => {
    if (enabled) {
      reviewers.push({ name, reason, sampleFiles: sampleFiles.slice(0, r.MAX_SAMPLE_FILES) });
    } else {
      skipped.push({ name, reason });
    }
  };

  register(
    'code-reviewer',
    needCodeReviewer,
    needCodeReviewer
      ? hasProcessCanon && productEntries.length === 0
        ? 'затронут канон процесса/ролей'
        : 'обязателен для изменений кода, конфигов, тестов или канона'
      : 'только обычные docs без изменения кода и канона процесса',
    paths,
  );
  register(
    'security-access-reviewer',
    accessHits.length > 0,
    accessHits.length > 0
      ? `затронуты маршруты, права, гварды или видимость данных (${accessHits.length} ф.)`
      : 'поверхность контроля доступа не затронута',
    accessHits,
  );
  register(
    'security-appsec-reviewer',
    appsecHits.length > 0,
    appsecHits.length > 0
      ? `затронута AppSec-поверхность: raw SQL/файлы/auth/SSRF/XSS/конфиги (${appsecHits.length} ф.)`
      : 'AppSec-поверхность не затронута',
    appsecHits,
  );
  register(
    'data-db-reviewer',
    dataDbHits.length > 0,
    dataDbHits.length > 0
      ? `затронуты Prisma/БД/транзакции/воркеры/кэши (${dataDbHits.length} ф.)`
      : 'слой БД, миграций, транзакций и воркеров не затронут',
    dataDbHits,
  );
  const needPerf = perfHits.length > 0 || runtimeLines > r.PERF_AUTO_LINES;
  register(
    'perf-reliability-reviewer',
    needPerf,
    perfHits.length > 0
      ? `затронуты горячие пути или подписки/observers/стримы (${perfHits.length} ф.)`
      : runtimeLines > r.PERF_AUTO_LINES
        ? `крупный runtime-дифф ${runtimeLines} строк (> ${r.PERF_AUTO_LINES})`
        : 'горячие пути и маркеры утечек не затронуты, объём runtime-диффа ниже порога',
    perfHits,
  );
  register(
    'frontend-state-reviewer',
    frontendHits.length > 0,
    frontendHits.length > 0
      ? `изменена TS/TSX-логика веба или десктопа (${frontendHits.length} ф.)`
      : 'логика apps/web и apps/desktop не затронута',
    frontendHits,
  );

  const riskTier = computeRiskTier({
    needCodeReviewer,
    productCount: productEntries.length,
    productLines,
    hasSensitive: accessHits.length > 0 || appsecHits.length > 0 || dataDbHits.length > 0,
  });
  const exceedsPrBudget =
    productEntries.length > r.PR_BUDGET_MAX_FILES || productLines > r.PR_BUDGET_MAX_LINES;
  const guideUpdated = paths.some((p) => p.startsWith('docs/guide/'));
  const userFacingTouched = paths.some(
    (p) => !isTestOnlyFile(p) && /^apps\/(?:web\/src\/features|desktop\/src)\//.test(p),
  );
  const uiSnapshotsRequired = paths.some((p) => !isTestOnlyFile(p) && r.UI_VISUAL_RE.test(p));
  const sharedPrimitiveTouched = productPaths.some((p) => r.SHARED_UI_PRIMITIVE_RE.test(p));
  const pointerEventsOverlayRisk =
    hasPatch && frontendHits.some((p) => hasMarker(p, r.POINTER_OVERLAY_RE));
  const remountKeyRisk = hasPatch && frontendHits.some((p) => hasMarker(p, r.REMOUNT_KEY_RE));

  return {
    summary: {
      fileCount: entries.length,
      productFileCount: productEntries.length,
      additions,
      deletions,
      totalLines: additions + deletions,
      productLines,
      riskTier,
      exceedsPrBudget,
      recommendIntermediateGate: riskTier === 'mega',
    },
    reviewers,
    skipped,
    reminders: {
      uiSnapshotsRequired,
      prAssetsTouched: prAssetsHits.length > 0,
      guideCheckRequired: userFacingTouched && !guideUpdated,
      lockfileTouched: paths.some((p) => p === 'pnpm-lock.yaml' || p === 'pnpm-workspace.yaml'),
      sharedPrimitiveTouched,
      pointerEventsOverlayRisk,
      remountKeyRisk,
      touchedModules: collectTouchedModules(paths),
    },
  };
}

/** Форматирует план валидации в компактный консольный отчёт. */
export function formatReviewPlanText(plan, meta) {
  const { summary, reviewers, skipped, reminders } = plan;
  const lines = [
    `План валидации Nodus (${meta.rangeLabel})`,
    `Объём: ${summary.fileCount} ф. (продуктовых: ${summary.productFileCount}), +${summary.additions}/-${summary.deletions} строк | Риск: ${summary.riskTier.toUpperCase()}`,
    '',
  ];
  if (summary.exceedsPrBudget) {
    lines.push(
      `[!] ПРЕВЫШЕН БЮДЖЕТ РАЗМЕРА PR (> ${r.PR_BUDGET_MAX_FILES} прод-файлов или > ${r.PR_BUDGET_MAX_LINES} прод-строк): разбей работу на последовательные PR по слоям/подзадачам (исключение — только с согласия владельца; при > ${r.MEGA_MIN_FILES} ф. / > ${r.MEGA_MIN_LINES} строк обязателен промежуточный послойный гейт).`,
      '',
    );
  }
  lines.push(
    `Обязательные субагенты (${reviewers.length}, запускать ПАРАЛЛЕЛЬНО в чистых сессиях):`,
  );
  if (reviewers.length === 0) {
    lines.push('  - валидация субагентами не требуется (docs-only без канона процесса)');
  } else {
    for (const rev of reviewers) {
      const sample = rev.sampleFiles.length > 0 ? ` [${rev.sampleFiles.join(', ')}]` : '';
      lines.push(`  - ${rev.name} — ${rev.reason}${sample}`);
    }
  }
  if (skipped.length > 0) {
    lines.push('', 'Пропущены (поверхность не затронута):');
    for (const s of skipped) lines.push(`  - ${s.name} — ${s.reason}`);
  }
  const notes = r.buildReminderNotes(reminders);
  if (notes.length > 0) {
    lines.push('', 'Контрольные напоминания DoD:');
    for (const n of notes) lines.push(`  * ${n}`);
  }
  lines.push(
    '',
    'Правило ревалидации: повторный вызов ТОЛЬКО при блокерах/подтверждённых security-дырах (на «существенное» и «механику» повтор запрещён), и ВСЕГДА новым invoke_subagent с нулевым контекстом (send_message в старую сессию запрещён). Стоп-кран на 3-й волне.',
  );
  return lines.join('\n');
}

/** Разбирает аргументы CLI (`--base`, `--head`, `--staged`, `--working`, `--json`). */
function parseArgs(argv) {
  const opts = { base: 'main', head: 'HEAD', staged: false, working: false, json: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--staged') opts.staged = true;
    else if (arg === '--working') opts.working = true;
    else if (arg === '--json') opts.json = true;
    else if (arg === '--base' && argv[i + 1]) opts.base = argv[++i];
    else if (arg === '--head' && argv[i + 1]) opts.head = argv[++i];
  }
  return opts;
}

/** Точка входа CLI: снимает `numstat` и `diff -U0` и печатает точный план валидации. */
function main() {
  const opts = parseArgs(process.argv.slice(2));
  const rangeArgs = opts.staged
    ? ['--cached']
    : opts.working
      ? [opts.base]
      : [`${opts.base}...${opts.head}`];
  const gitOpts = { encoding: 'utf8', maxBuffer: 20 * 1024 * 1024 };
  const rawNumstat = execFileSync(
    'git',
    ['-c', 'core.quotepath=false', 'diff', '--no-renames', '--numstat', ...rangeArgs],
    gitOpts,
  );
  const rawPatch = execFileSync(
    'git',
    [
      '-c',
      'core.quotepath=false',
      'diff',
      '--no-renames',
      '--unified=0',
      '--no-color',
      ...rangeArgs,
    ],
    gitOpts,
  );
  const plan = buildReviewPlan(r.parseNumstat(rawNumstat), r.parseDiffContent(rawPatch));
  const rangeLabel = opts.staged
    ? 'staged'
    : opts.working
      ? `${opts.base}..working`
      : `${opts.base}...${opts.head}`;
  console.log(
    opts.json
      ? JSON.stringify({ range: rangeLabel, ...plan }, null, 2)
      : formatReviewPlanText(plan, { rangeLabel }),
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
