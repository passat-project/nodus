import { execFileSync } from 'node:child_process';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

/**
 * Детерминированный диспетчер валидации Nodus (`pnpm review:plan`).
 * По `git diff` определяет уровень риска и обязательный состав параллельных
 * субагентов-валидаторов, чтобы главный агент не гадал, кого запускать.
 */

const TRIVIAL_MAX_LINES = 30;
const TRIVIAL_MAX_FILES = 3;
const PERF_AUTO_LINES = 100;
const HEAVY_MIN_LINES = 500;
const HEAVY_MIN_FILES = 20;
const MEGA_MIN_LINES = 2000;
const MEGA_MIN_FILES = 40;
const MAX_SAMPLE_FILES = 5;

/** Шаблоны классификации файлов и поверхностей риска для 6 валидаторов. */
const TEST_FILE_RE =
  /(?:^|\/)(?:__tests__|tests|mocks)\/|\.(?:test|spec)\.(?:[cm]?[jt]sx?)$|\.stories\.[jt]sx?$/;
const GUARD_TEST_RE = /(?:rbac-inventory|feature-flag-inventory|guard)\.test\.ts$/;
const DOCS_ONLY_RE = /^(?:docs\/|README\.md$|CHANGELOG\.md$)|\.md$/;
const PROCESS_CANON_RE =
  /^(?:AGENTS\.md|CONTRIBUTING\.md|docs\/process\/|\.agents\/(?:agents|skills)\/|\.zcode\/(?:agents|skills|commands)\/)/;
const STYLE_OR_ASSET_RE = /\.(?:css|scss|svg|png|jpe?g|webp|ico|woff2?|ttf)$|^docs\/pr-assets\//;
const UI_VISUAL_RE = /^(?:apps\/web\/src|packages\/ui\/src)\/.*\.(?:[jt]sx?|css|scss|svg)$/;
const I18N_ONLY_RE = /^packages\/contracts\/src\/i18n\//;
const RUNTIME_CODE_RE = /^apps\/(?:api|web|gateway|desktop)\/src\//;
const FRONTEND_LOGIC_RE = /^apps\/(?:web|desktop)\/src\/.*\.[cm]?[jt]sx?$/;
const ACCESS_SURFACE_RE =
  /^apps\/gateway\/src\/|^apps\/api\/src\/core\/guards\/|^apps\/api\/src\/(?:rbac|feature-flag)-inventory\.test\.ts$|^apps\/api\/src\/.*(?:(?:\.|-)sql(?:[.-][^/]+)?|(?:middleware|tools))\.ts$|^apps\/api\/src\/modules\/[^/]+\/.*(?:controller|guard|service|handler|listener|processor|worker|provider|helper|policy|access|permission|role|visibility|audience|share).*\.ts$/;
const APPSEC_SURFACE_RE =
  /^pnpm-lock\.yaml$|^pnpm-workspace\.yaml$|^infra\/|(?:^|\/)Dockerfile(?:\.|$)|^docker-compose|^compose.*\.ya?ml$|^\.env\.example$|^\.github\/workflows\/|^packages\/formula-engine\/src\/|^apps\/api\/src\/core\/(?:auth|crypto|http|media|storage)\/|^apps\/api\/src\/modules\/(?:auth|files)\/|^apps\/api\/src\/.*(?:middleware|(?:\.|-)sql|csv|xlsx|excel|controller|dto|schema|link-preview|signed-url|export|upload|mail|imap|smtp|webhook|onlyoffice|gotenberg|ocr|stt|mcp).*\.ts$|^packages\/contracts\/src\/(?!i18n\/)|^apps\/web\/src\/.*(?:rich-text|markdown|sanitiz|echarts|chart|upload|media|preview|embed|formula|export|csv|xlsx).*\.[jt]sx?$/;
const DATA_DB_SURFACE_RE =
  /^apps\/api\/prisma\/|^apps\/api\/src\/core\/(?:database|events|redis)\/|^apps\/api\/src\/.*(?:repository|service|processor|worker|handler|cache|outbox|idempotency|audit|(?:\.|-)sql|(?:\.|-)queue|(?:\.|-)job).*\.ts$/;
const PERF_SURFACE_RE =
  /^apps\/gateway\/src\/|^apps\/api\/src\/core\/(?:redis|media|events|storage)\/|^apps\/api\/src\/.*(?:processor|worker|cache|stream|export|files|(?:\.|-)queue|(?:\.|-)job).*\.ts$|^apps\/web\/src\/.*(?:ws|socket|invalidation|notification-sink|echarts|chart|table|kanban|virtual|media|upload|export|lazy).*\.[jt]sx?$|^apps\/web\/package\.json$|^apps\/web\/vite\.config\./;

/** Нормализует путь из вывода `git diff --numstat` (снимает кавычки и разворачивает rename-синтаксис к целевому пути). */
function normalizeGitPath(rawPath) {
  let clean = rawPath.trim().replaceAll('\\', '/');
  if (clean.startsWith('"') && clean.endsWith('"')) {
    clean = clean.slice(1, -1);
  }
  if (clean.includes(' => ')) {
    clean = clean.includes('{')
      ? clean.replace(/\{[^{}]*? => ([^{}]*?)\}/g, '$1').replaceAll('//', '/')
      : clean.split(' => ').pop().trim();
  }
  return clean;
}

/** Разбирает вывод `git diff --numstat` в массив записей `{ path, additions, deletions, isBinary }`. */
export function parseNumstat(rawOutput) {
  if (!rawOutput || !rawOutput.trim()) return [];
  const entries = [];
  for (const line of rawOutput.split(/\r?\n/)) {
    const parts = line.split('\t');
    if (parts.length < 3) continue;
    const [addRaw, delRaw, ...pathParts] = parts;
    const isBinary = addRaw === '-' || delRaw === '-';
    entries.push({
      path: normalizeGitPath(pathParts.join('\t')),
      additions: isBinary ? 0 : Number.parseInt(addRaw, 10) || 0,
      deletions: isBinary ? 0 : Number.parseInt(delRaw, 10) || 0,
      isBinary,
    });
  }
  return entries;
}

/** Проверяет, является ли файл чисто тестовым (охранные inventory/guard-тесты — исключение). */
const isTestOnlyFile = (p) => TEST_FILE_RE.test(p) && !GUARD_TEST_RE.test(p);

/** Проверяет, относится ли файл к обычным docs вне канона процесса. */
const isPlainDocFile = (p) => DOCS_ONLY_RE.test(p) && !PROCESS_CANON_RE.test(p);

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
  if (productCount > MEGA_MIN_FILES || productLines > MEGA_MIN_LINES) return 'mega';
  if (productCount > HEAVY_MIN_FILES || productLines > HEAVY_MIN_LINES) return 'heavy';
  if (productCount <= TRIVIAL_MAX_FILES && productLines <= TRIVIAL_MAX_LINES && !hasSensitive) {
    return 'trivial';
  }
  return 'standard';
}

/** Вычисляет детерминированный план валидации по списку записей диффа. */
export function buildReviewPlan(entries) {
  const paths = entries.map((e) => e.path);
  const additions = entries.reduce((sum, e) => sum + e.additions, 0);
  const deletions = entries.reduce((sum, e) => sum + e.deletions, 0);
  const productEntries = entries.filter(
    (e) => !isTestOnlyFile(e.path) && !DOCS_ONLY_RE.test(e.path) && !STYLE_OR_ASSET_RE.test(e.path),
  );
  const productLines = productEntries.reduce((sum, e) => sum + e.additions + e.deletions, 0);
  const runtimeLines = productEntries
    .filter((e) => RUNTIME_CODE_RE.test(e.path))
    .reduce((sum, e) => sum + e.additions + e.deletions, 0);

  const hasProcessCanon = paths.some((p) => PROCESS_CANON_RE.test(p));
  const needCodeReviewer = entries.some((e) => !isPlainDocFile(e.path)) || hasProcessCanon;
  const pick = (re) => productEntries.filter((e) => re.test(e.path)).map((e) => e.path);

  const accessHits = pick(ACCESS_SURFACE_RE);
  const appsecHits = pick(APPSEC_SURFACE_RE);
  const dataDbHits = pick(DATA_DB_SURFACE_RE);
  const perfDirectHits = pick(PERF_SURFACE_RE);
  const frontendHits = productEntries
    .filter((e) => FRONTEND_LOGIC_RE.test(e.path) && !I18N_ONLY_RE.test(e.path))
    .map((e) => e.path);

  const reviewers = [];
  const skipped = [];
  const register = (name, enabled, reason, sampleFiles = []) => {
    if (enabled)
      reviewers.push({ name, reason, sampleFiles: sampleFiles.slice(0, MAX_SAMPLE_FILES) });
    else skipped.push({ name, reason });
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
      ? `затронуты модули/гварды/gateway контроля доступа (${accessHits.length} ф.)`
      : 'поверхность контроля доступа не затронута',
    accessHits,
  );
  register(
    'security-appsec-reviewer',
    appsecHits.length > 0,
    appsecHits.length > 0
      ? `затронута AppSec-поверхность: входы/файлы/auth/конфиги/зависимости (${appsecHits.length} ф.)`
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
  const needPerf = perfDirectHits.length > 0 || runtimeLines > PERF_AUTO_LINES;
  register(
    'perf-reliability-reviewer',
    needPerf,
    perfDirectHits.length > 0
      ? `затронуты горячие пути: WS/кэши/медиа/воркеры/графики/бандл (${perfDirectHits.length} ф.)`
      : runtimeLines > PERF_AUTO_LINES
        ? `объём runtime-диффа ${runtimeLines} строк (> ${PERF_AUTO_LINES})`
        : 'горячие пути не затронуты и runtime-дифф небольшой',
    perfDirectHits,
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
  const guideUpdated = paths.some((p) => p.startsWith('docs/guide/'));
  const userFacingTouched = paths.some(
    (p) => !isTestOnlyFile(p) && /^apps\/(?:web\/src\/features|desktop\/src)\//.test(p),
  );
  const uiSnapshotsRequired = paths.some((p) => !isTestOnlyFile(p) && UI_VISUAL_RE.test(p));

  return {
    summary: {
      fileCount: entries.length,
      productFileCount: productEntries.length,
      additions,
      deletions,
      totalLines: additions + deletions,
      productLines,
      riskTier,
      recommendIntermediateGate: riskTier === 'mega',
    },
    reviewers,
    skipped,
    reminders: {
      uiSnapshotsRequired,
      guideCheckRequired: userFacingTouched && !guideUpdated,
      lockfileTouched: paths.some((p) => p === 'pnpm-lock.yaml' || p === 'pnpm-workspace.yaml'),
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
  if (summary.recommendIntermediateGate) {
    lines.push(
      '[!] MEGA-ДИФФ (> 40 файлов или > 2000 строк): рекомендуется послойный промежуточный гейт до финальной сборки.',
      '',
    );
  }
  lines.push(
    `Обязательные субагенты (${reviewers.length}, запускать ПАРАЛЛЕЛЬНО в чистых сессиях):`,
  );
  if (reviewers.length === 0) {
    lines.push('  - валидация субагентами не требуется (docs-only без канона процесса)');
  } else {
    for (const r of reviewers) {
      const sample = r.sampleFiles.length > 0 ? ` [${r.sampleFiles.join(', ')}]` : '';
      lines.push(`  - ${r.name} — ${r.reason}${sample}`);
    }
  }
  if (skipped.length > 0) {
    lines.push('', 'Пропущены (поверхность не затронута):');
    for (const s of skipped) lines.push(`  - ${s.name} — ${s.reason}`);
  }
  const notes = [];
  if (reminders.uiSnapshotsRequired)
    notes.push('UI веба затронут → приложи эталонные кадры light+dark в issue.');
  if (reminders.guideCheckRequired) {
    notes.push(
      'docs/guide/ не обновлён → проверь, изменилось ли видимое поведение (пропуск = блокер).',
    );
  }
  if (reminders.lockfileTouched) {
    notes.push(
      'Затронут lockfile/workspace → security-appsec-reviewer обязан прогнать pnpm audit --prod и сверить ignoreGhsas.',
    );
  }
  const missingReadme = reminders.touchedModules.filter((m) => !m.readmeUpdated);
  if (missingReadme.length > 0) {
    notes.push(
      `Проверь актуальность README модулей: ${missingReadme.map((m) => m.dir).join(', ')}.`,
    );
  }
  if (notes.length > 0) {
    lines.push('', 'Контрольные напоминания DoD:');
    for (const n of notes) lines.push(`  * ${n}`);
  }
  lines.push(
    '',
    'Правило ревалидации: после фикса блокеров ВСЕГДА вызывать новым invoke_subagent с нулевым контекстом (send_message в старую сессию запрещён). Стоп-кран на 3-й волне.',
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

/** Точка входа CLI: снимает `git diff --numstat --no-renames` и печатает детерминированный план валидации. */
function main() {
  const opts = parseArgs(process.argv.slice(2));
  const diffBase = ['-c', 'core.quotepath=false', 'diff', '--no-renames', '--numstat'];
  const gitArgs = opts.staged
    ? [...diffBase, '--cached']
    : opts.working
      ? [...diffBase, opts.base]
      : [...diffBase, `${opts.base}...${opts.head}`];
  const raw = execFileSync('git', gitArgs, { encoding: 'utf8', maxBuffer: 10 * 1024 * 1024 });
  const plan = buildReviewPlan(parseNumstat(raw));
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
