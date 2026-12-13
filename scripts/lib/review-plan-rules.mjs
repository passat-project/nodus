/**
 * Правила классификации файлов, поверхностей риска и разбора `git diff`
 * для детерминированного диспетчера `scripts/review-plan.mjs`.
 */

export const TRIVIAL_MAX_LINES = 30;
export const TRIVIAL_MAX_FILES = 3;
export const PERF_AUTO_LINES = 800;
export const HEAVY_MIN_LINES = 500;
export const HEAVY_MIN_FILES = 20;
export const MEGA_MIN_LINES = 2000;
export const MEGA_MIN_FILES = 40;
export const MAX_SAMPLE_FILES = 5;

/** Базовые классификаторы файлов. */
export const TEST_FILE_RE =
  /(?:^|\/)(?:__tests__|tests|mocks)\/|\.(?:test|spec)\.(?:[cm]?[jt]sx?)$|\.stories\.[jt]sx?$/;
export const GUARD_TEST_RE = /(?:rbac-inventory|feature-flag-inventory|guard)\.test\.ts$/;
export const DOCS_ONLY_RE = /^(?:docs\/|README\.md$|CHANGELOG\.md$)|\.md$/;
export const PROCESS_CANON_RE =
  /^(?:AGENTS\.md|CONTRIBUTING\.md|docs\/process\/|\.agents\/(?:agents|skills)\/|\.zcode\/(?:agents|skills|commands)\/)/;
export const PR_ASSETS_RE = /^docs\/pr-assets\//;
export const STYLE_OR_ASSET_RE =
  /\.(?:css|scss|svg|png|jpe?g|webp|ico|woff2?|ttf)$|^docs\/pr-assets\//;
export const UI_VISUAL_RE = /^(?:apps\/web\/src|packages\/ui\/src)\/.*\.(?:[jt]sx?|css|scss|svg)$/;
export const I18N_ONLY_RE = /^packages\/contracts\/src\/i18n\//;
export const RUNTIME_CODE_RE = /^apps\/(?:api|web|gateway|desktop)\/src\//;
export const SERVER_CODE_RE = /^apps\/(?:api|gateway)\/src\//;
export const API_MODULE_CODE_RE = /^apps\/api\/src\/modules\/[^/]+\/.*\.ts$/;
export const API_CODE_RE = /^apps\/api\/src\/.*\.ts$/;
export const FRONTEND_LOGIC_RE = /^apps\/(?:web|desktop)\/src\/.*\.[cm]?[jt]sx?$/;

/** Прямые файлы поверхностей риска (включают специалиста безусловно). */
export const ACCESS_DIRECT_RE =
  /^apps\/gateway\/src\/|^apps\/api\/src\/core\/guards\/|^apps\/api\/src\/(?:rbac|feature-flag)-inventory\.test\.ts$|^apps\/api\/src\/.*(?:(?:\.|-)sql(?:[.-][^/]+)?|(?:middleware|tools))\.ts$|^apps\/api\/src\/modules\/[^/]+\/.*(?:guard|policy|access|permission|role|visibility|audience|share).*\.ts$/;
export const ACCESS_FALLBACK_RE =
  /^apps\/api\/src\/modules\/[^/]+\/.*(?:controller|service|handler|listener|processor|worker|provider|helper).*\.ts$/;
export const APPSEC_DIRECT_RE =
  /^pnpm-lock\.yaml$|^pnpm-workspace\.yaml$|^infra\/|(?:^|\/)Dockerfile(?:\.|$)|^docker-compose|^compose.*\.ya?ml$|^\.env\.example$|^\.github\/workflows\/|^packages\/formula-engine\/src\/|^apps\/api\/src\/core\/(?:auth|crypto|http|media|storage)\/|^apps\/api\/src\/modules\/(?:auth|files)\/|^apps\/api\/src\/.*(?:middleware|(?:\.|-)sql|csv|xlsx|excel|link-preview|signed-url|export|upload|mail|imap|smtp|webhook|onlyoffice|gotenberg|ocr|stt|mcp).*\.ts$|^apps\/web\/src\/.*(?:rich-text|markdown|sanitiz|echarts|chart|upload|media|preview|embed|formula|export|csv|xlsx).*\.[jt]sx?$/;
export const DATA_DB_DIRECT_RE =
  /^apps\/api\/prisma\/|^apps\/api\/src\/core\/(?:database|events|redis)\/|^apps\/api\/src\/.*(?:repository|processor|worker|cache|outbox|idempotency|audit|(?:\.|-)sql|(?:\.|-)queue|(?:\.|-)job).*\.ts$/;
export const DATA_DB_FALLBACK_RE = /^apps\/api\/src\/.*(?:service|handler).*\.ts$/;
export const PERF_DIRECT_RE =
  /^apps\/gateway\/src\/|^apps\/api\/src\/core\/(?:redis|media|events|storage)\/|^apps\/api\/src\/.*(?:processor|worker|cache|stream|export|files|(?:\.|-)queue|(?:\.|-)job).*\.ts$|^apps\/web\/src\/.*(?:ws|socket|invalidation|notification-sink|echarts|chart|table|kanban|virtual|media|upload|export|lazy).*\.[jt]sx?$|^apps\/web\/package\.json$|^apps\/web\/vite\.config\./;

/**
 * Контент-маркеры по реально добавленным/удалённым строкам `git diff -U0`:
 * убирают холостые запуски специалистов на нецелевые правки, но ловят риски
 * в файлах с обычными именами (`$executeRaw`, `ResizeObserver`, `addEventListener`).
 */
export const ACCESS_CONTENT_RE =
  /@(?:Get|Post|Patch|Put|Delete|All|RequirePermissions|RequireFeature|Public)\b|\bPermission\.|\bcanAccess\b|\bassertAccess\b|\bcheckAccess\b|\bisSecret\b|\bvisibility\b|\baudience\b|\bmembership\b|\bparticipant\b|\bprojectMember\b|ForbiddenException|UnauthorizedException|RoleAssignment|\broleId\b|\bactorId\b|\boutbox\b|\bemit\s*\(|\benqueue\s*\(/;
export const APPSEC_CONTENT_RE =
  /\$queryRaw|\$executeRaw|Prisma\.raw|Prisma\.sql|dangerouslySetInnerHTML|\binnerHTML\b|\bouterHTML\b|document\.write|child_process|\bexec(?:Sync|File|FileSync)?\s*\(|\bspawn(?:Sync)?\s*\(|\beval\s*\(|new\s+Function\b|\baxios\b|\bundici\b|https?\.request\b|createPresigned|getSignedUrl|Content-Disposition|@Public\s*\(|\bargon2\b|\bjwt\b|rejectUnauthorized|\bcors\b|\bhelmet\b|\bsharp\s*\(/;
export const APPSEC_SERVER_FETCH_RE = /\bfetch\s*\(/;
export const DATA_DB_CONTENT_RE =
  /\$transaction|\btx\.run\b|TransactionService|\bprisma\.|\$queryRaw|\$executeRaw|Prisma\.sql|pg_advisory|FOR\s+UPDATE|lockTree|\boutbox\b|\bredis\b|Idempotency|@ApiIdempotencyKey|\.(?:findMany|findFirst|findUnique|create|createMany|update|updateMany|delete|deleteMany|upsert)\s*\(/;
export const PERF_CONTENT_RE =
  /addEventListener\s*\(|ResizeObserver|IntersectionObserver|MutationObserver|\bsetInterval\s*\(|URL\.createObjectURL|echarts\.init|new\s+WebSocket|EventSource|Buffer\.concat|createReadStream|createWriteStream|(?:readFile|writeFile|readdir)Sync\s*\(|\bsharp\s*\(|@Processor\b|new\s+Queue\b/;

/** Нормализует путь из вывода `git diff` (снимает кавычки и разворачивает rename-синтаксис). */
export function normalizeGitPath(rawPath) {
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

/** Разбирает вывод `git diff --no-renames --unified=0` в карту `path -> изменённые строки (+/-)`. */
export function parseDiffContent(rawPatch) {
  const byFile = new Map();
  if (!rawPatch || !rawPatch.trim()) return byFile;
  let currentPath = null;
  for (const line of rawPatch.split(/\r?\n/)) {
    if (line.startsWith('diff --git ')) {
      currentPath = null;
      const match = line.match(/^diff --git ("?a\/.+?"?) ("?b\/.+?"?)$/);
      if (match) {
        currentPath = normalizeGitPath(match[2]).replace(/^b\//, '');
        if (!byFile.has(currentPath)) byFile.set(currentPath, []);
      }
      continue;
    }
    if (!currentPath || line.startsWith('+++ ') || line.startsWith('--- ')) continue;
    if (line.startsWith('+') || line.startsWith('-')) {
      byFile.get(currentPath).push(line.slice(1));
    }
  }
  return byFile;
}
