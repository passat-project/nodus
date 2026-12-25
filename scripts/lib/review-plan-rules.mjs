/**
 * Правила классификации файлов, поверхностей риска, бюджета размера PR
 * и регрессионных стражей для детерминированного диспетчера `scripts/review-plan.mjs`.
 */

/** Пороги размера PR и автотриггеров профильных валидаторов (#1884). */
export const TRIVIAL_MAX_LINES = 60;
export const TRIVIAL_MAX_FILES = 3;
export const PERF_AUTO_LINES = 600;
export const HEAVY_MIN_LINES = 500;
export const HEAVY_MIN_FILES = 12;
export const PR_BUDGET_MAX_LINES = 1200;
export const PR_BUDGET_MAX_FILES = 20;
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
export const SHARED_UI_PRIMITIVE_RE = /^(?:apps\/web\/src\/shared\/|packages\/ui\/src\/)/;
export const I18N_ONLY_RE = /^packages\/contracts\/src\/i18n\//;
export const RUNTIME_CODE_RE = /^apps\/(?:api|web|gateway|desktop)\/src\//;
export const SERVER_CODE_RE = /^apps\/(?:api|gateway)\/src\//;
export const WEB_CODE_RE = /^(?:apps\/(?:web|desktop)|packages\/ui)\/src\/.*\.[cm]?[jt]sx?$/;
export const API_MODULE_CODE_RE = /^apps\/api\/src\/modules\/[^/]+\/.*\.ts$/;
export const API_CODE_RE = /^apps\/api\/src\/.*\.ts$/;
export const FRONTEND_LOGIC_RE = /^apps\/(?:web|desktop)\/src\/.*\.[cm]?[jt]sx?$/;

/** Прямые файлы поверхностей риска (включают специалиста безусловно). */
export const ACCESS_DIRECT_RE =
  /^apps\/gateway\/src\/|^apps\/api\/src\/core\/guards\/|^apps\/api\/src\/(?:rbac|feature-flag)-inventory\.test\.ts$|^apps\/api\/src\/.*(?:(?:\.|-)sql(?:[.-][^/]+)?|(?:middleware|tools))\.ts$|^apps\/api\/src\/modules\/[^/]+\/.*(?:guard|policy|access|permission|role|visibility|audience|share).*\.ts$/;
export const ACCESS_FALLBACK_RE =
  /^apps\/api\/src\/modules\/[^/]+\/.*(?:controller|service|handler|listener|processor|worker|provider|helper).*\.ts$/;

/**
 * Прямые AppSec-файлы (инфра, auth, файлы/хранилище, серверный экспорт/SQL/почта, формулы,
 * web-санитайзеры и ECharts-конфиги). Обычные UI-компоненты со словами `rich-text`/`media`/`preview`
 * и скриншоты `docs/pr-assets/` больше не дёргают AppSec вхолостую (#1884): web-компоненты
 * проверяются по контент-маркерам `APPSEC_WEB_CONTENT_RE`, а PII на скриншотах проверяет `code-reviewer`.
 */
export const APPSEC_DIRECT_RE =
  /^pnpm-lock\.yaml$|^pnpm-workspace\.yaml$|^infra\/|(?:^|\/)Dockerfile(?:\.|$)|^docker-compose|^compose.*\.ya?ml$|^\.env\.example$|^\.github\/workflows\/|^packages\/formula-engine\/src\/|^apps\/api\/src\/core\/(?:auth|crypto|http|media|storage)\/|^apps\/api\/src\/modules\/(?:auth|files)\/|^apps\/api\/src\/.*(?:middleware|(?:\.|-)sql|csv|xlsx|excel|link-preview|signed-url|export|upload|mail|imap|smtp|webhook|onlyoffice|gotenberg|ocr|stt|mcp).*\.ts$|^apps\/web\/src\/.*(?:sanitiz|echarts|chart-options|markdown|rich-text-(?:view|extensions|marks|link-popover)|safe-image-extension|excel|xlsx|csv-export|link-preview).*\.[jt]sx?$/;

export const DATA_DB_DIRECT_RE =
  /^apps\/api\/prisma\/|^apps\/api\/src\/core\/(?:database|events|redis)\/|^apps\/api\/src\/.*(?:repository|processor|worker|cache|outbox|idempotency|audit|(?:\.|-)sql|(?:\.|-)queue|(?:\.|-)job).*\.ts$/;
export const DATA_DB_FALLBACK_RE = /^apps\/api\/src\/.*(?:service|handler).*\.ts$/;

/**
 * Прямые perf-файлы (gateway, ядро media/redis/storage, воркеры, батчер инвалидации,
 * виртуализаторы и конфиги бандла). Обычные `table`/`kanban`/`ws`/`media`-компоненты
 * веба зовут perf только при появлении маркеров утечек/подписок или крупном диффе (#1884).
 */
export const PERF_DIRECT_RE =
  /^apps\/gateway\/src\/|^apps\/api\/src\/core\/(?:redis|media|events|storage)\/|^apps\/api\/src\/.*(?:processor|worker|cache|stream|export|files|(?:\.|-)queue|(?:\.|-)job).*\.ts$|^apps\/web\/src\/.*(?:invalidation-batcher|notification-sink|echarts|virtual).*\.[jt]sx?$|^apps\/web\/package\.json$|^apps\/web\/vite\.config\./;

/**
 * Контент-маркеры по реально добавленным/удалённым строкам `git diff -U0`:
 * убирают холостые запуски специалистов на нецелевые правки, но ловят скрытые риски
 * в файлах с обычными именами.
 */
export const ACCESS_CONTENT_RE =
  /@(?:Get|Post|Patch|Put|Delete|All|RequirePermissions|RequireFeature|Public)\b|\bPermission\.|\bcanAccess\b|\bassertAccess\b|\bcheckAccess\b|\bisSecret\b|\bvisibility\b|\baudience\b|\bmembership\b|\bparticipant\b|\bprojectMember\b|ForbiddenException|UnauthorizedException|RoleAssignment|\broleId\b|\bactorId\b|\boutbox\b|\bemit\s*\(|\benqueue\s*\(/;
export const APPSEC_CONTENT_RE =
  /\$queryRaw|\$executeRaw|Prisma\.raw|Prisma\.sql|dangerouslySetInnerHTML|\binnerHTML\b|\bouterHTML\b|document\.write|child_process|\bexec(?:Sync|File|FileSync)?\s*\(|\bspawn(?:Sync)?\s*\(|\beval\s*\(|new\s+Function\b|\baxios\b|\bundici\b|https?\.request\b|createPresigned|getSignedUrl|Content-Disposition|@Public\s*\(|\bargon2\b|\bjwt\b|rejectUnauthorized|\bcors\b|\bhelmet\b|\bsharp\s*\(/;
export const APPSEC_SERVER_FETCH_RE = /\bfetch\s*\(/;
export const APPSEC_WEB_CONTENT_RE =
  /dangerouslySetInnerHTML|\binnerHTML\b|\bouterHTML\b|\bsrcDoc\b|<iframe\b|window\.open\s*\(|postMessage\s*\(|javascript:|data:text\/html|sanitiz|rehype(?:Raw|-raw|Sanitize|-sanitize)|urlTransform|escape(?:Chart)?Html|parseHTML|DOMPurify|tooltip\s*:|\bformatter\s*:/i;
export const DATA_DB_CONTENT_RE =
  /\$transaction|\btx\.run\b|TransactionService|\bprisma\.|\$queryRaw|\$executeRaw|Prisma\.sql|pg_advisory|FOR\s+UPDATE|lockTree|\boutbox\b|\bredis\b|Idempotency|@ApiIdempotencyKey|\.(?:findMany|findFirst|findUnique|create|createMany|update|updateMany|delete|deleteMany|upsert)\s*\(/;
export const PERF_CONTENT_RE =
  /addEventListener\s*\(|ResizeObserver|IntersectionObserver|MutationObserver|\bsetInterval\s*\(|requestAnimationFrame\s*\(|URL\.createObjectURL|echarts\.init|new\s+WebSocket|EventSource|Buffer\.concat|createReadStream|createWriteStream|(?:readFile|writeFile|readdir)Sync\s*\(|\bsharp\s*\(|@Processor\b|new\s+Queue\b|invalidateQueries\s*\(/;

/** Контент-маркеры частых UI-регрессий (#1879, #1883) для прицельных напоминаний в `review:plan`. */
export const POINTER_OVERLAY_RE = /\bpointer-events-auto\b|\bonPointerLeave\b|\bonMouseLeave\b/;
export const REMOUNT_KEY_RE = /<[A-Z][A-Za-z0-9]*\b[^>]*\bkey=\{/;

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

/** Собирает список контрольных напоминаний DoD и регрессионных предупреждений для консольного вывода. */
export function buildReminderNotes(reminders) {
  const notes = [];
  if (reminders.uiSnapshotsRequired) {
    notes.push('UI веба затронут → приложи эталонные кадры light+dark в issue.');
  }
  if (reminders.prAssetsTouched) {
    notes.push(
      'Затронуты docs/pr-assets/ → code-reviewer проверяет, что на скриншотах только синтетические данные без реальных ФИО и фото сотрудников (репо публичный).',
    );
  }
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
  if (reminders.sharedPrimitiveTouched) {
    notes.push(
      'Затронут общий примитив (`shared/` или `packages/ui`) → проверь прежние режимы работы и смежные места использования (Новое + Старое рядом).',
    );
  }
  if (reminders.pointerEventsOverlayRisk) {
    notes.push(
      'В web-диффе есть `pointer-events-auto` / `onPointerLeave` → проверь в реальном браузере, что новый слой не обрывает hover/drag у подложки или соседа (#1883).',
    );
  }
  if (reminders.remountKeyRisk) {
    notes.push(
      'В web-диффе добавлен `key={...}` на компонент → проверь, что перемонтирование не сбрасывает сохраняемое состояние хуков (подпанели, историю «Назад», черновики, #1879).',
    );
  }
  const missingReadme = reminders.touchedModules.filter((m) => !m.readmeUpdated);
  if (missingReadme.length > 0) {
    notes.push(
      `Проверь актуальность README модулей: ${missingReadme.map((m) => m.dir).join(', ')}.`,
    );
  }
  return notes;
}
