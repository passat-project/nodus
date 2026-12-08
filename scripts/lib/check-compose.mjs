import { statSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';

/**
 * Чистая библиотека проверки `docker-compose.yml` и `compose.prod.yaml` (#1245).
 * Отделена от вызовов `docker` CLI, чтобы логику извлечения образов, проверки
 * digest, путей Dockerfile, кэш-томов и санитайзинга окружения можно было
 * быстро и детерминированно покрывать unit-тестами.
 */

/** Строгий формат образа со SHA-256 digest: ровно один `@` и ровно 64 hex-символа. */
const VALID_SHA256_DIGEST = /^[^@\s]+@sha256:[0-9a-f]{64}$/;

/** Допустимый тег собственного релизного образа Nodus (без `/` и `@`). */
const VALID_OWN_TAG = /^[^/@\s]+$/;

/** Префиксы наших собственных образов, собираемых в `images.yml` только по тегу релиза. */
const OWN_IMAGE_SUFFIXES = [
  '/nodus-web:',
  '/nodus-api:',
  '/nodus-gateway:',
  '/nodus-ocr:',
  '/nodus-postgres:',
];

/** Переменные окружения, указывающие путь кэша моделей внутри контейнера. */
const CACHE_DIR_ENV_KEYS = ['MODEL_CACHE_DIR', 'HF_HOME', 'TORCH_HOME'];

/** Белый список системных переменных для вызова `docker` CLI без утечки секретов и override `--env-file`. */
const SAFE_DOCKER_ENV_KEYS = new Set(
  (
    'PATH HOME USER XDG_RUNTIME_DIR USERPROFILE SYSTEMROOT SYSTEMDRIVE COMSPEC PATHEXT WINDIR ' +
    'PROGRAMFILES PROGRAMFILES(X86) PROGRAMW6432 PROGRAMDATA PUBLIC TEMP TMP TMPDIR APPDATA LOCALAPPDATA ' +
    'DOCKER_HOST DOCKER_CONTEXT DOCKER_CONFIG DOCKER_CERT_PATH DOCKER_TLS_VERIFY ' +
    'HTTP_PROXY HTTPS_PROXY NO_PROXY'
  ).split(' '),
);

/** Обязательные профили, которые проверяются всегда (даже до автообнаружения новых). */
export const REQUIRED_COMPOSE_PROFILES = [
  [],
  ['office', 'caddy'],
  ['office', 'tunnel'],
  ['office', 'tunnel', 'ai-stt'],
  ['office', 'tunnel', 'ai-stt', 'ai-ocr'],
  ['office', 'tunnel', 'ai-stt', 'ai-ocr', 'ai-search'],
];

/** Контейнеры core-смока, наличие которых на хосте запрещает запуск деструктивного `--smoke`. */
export const SMOKE_CONTAINER_NAMES = [
  'nodus_postgres',
  'nodus_redis',
  'nodus_minio',
  'nodus_minio_init',
  'nodus_gotenberg',
];

/** Именованные тома core-смока, наличие которых на хосте запрещает запуск деструктивного `--smoke`. */
export const SMOKE_VOLUME_NAMES = ['nodus_pgdata', 'nodus_redisdata', 'nodus_miniodata'];

/**
 * Формирует безопасный синтетический `.env` (без реальных секретов) для проверки
 * `docker compose config` во всех профилях, включая `compose.prod.yaml`.
 */
export function buildSyntheticComposeEnv(repoRoot) {
  const absRoot = resolve(repoRoot);
  const caddyfilePath = resolve(absRoot, 'infra/caddy/Caddyfile.example');
  const desktopDirPath = resolve(absRoot, 'infra/desktop-dist');

  return {
    POSTGRES_USER: 'nodus_ci',
    POSTGRES_PASSWORD: 'nodus_ci_password_min12',
    POSTGRES_DB: 'nodus_ci',
    REDIS_PASSWORD: 'nodus_ci_redis_password_min12',
    JWT_SECRET: 'ci-compose-check-jwt-secret-min-32-chars',
    MINIO_ROOT_USER: 'nodus_ci',
    MINIO_ROOT_PASSWORD: 'nodus_ci_minio_password',
    STORAGE_BUCKET: 'nodus-files',
    STORAGE_ACCESS_KEY: 'nodus-api',
    STORAGE_SECRET_KEY: 'nodus_ci_storage_secret_key',
    STORAGE_URL_SECRET: 'ci-compose-check-storage-url-secret-32',
    NODUS_TUNNEL_TOKEN: 'ci-compose-check-unused-tunnel-token',
    OFFICE_JWT_SECRET: 'ci-compose-check-office-jwt-secret-32c',
    NODUS_VERSION: '0.0.0-ci',
    NODUS_POSTGRES_TAG: 'infra-000000000000000000000000',
    NODUS_OCR_TAG: 'infra-111111111111111111111111',
    NODUS_REGISTRY: 'ghcr.io/passat-project',
    NODUS_DESKTOP_DIR: desktopDirPath,
    NODUS_CADDYFILE: caddyfilePath,
    NODUS_DOMAIN: 'nodus.ci.local',
    STT_ENABLED: 'true',
    STT_AUTH_TOKEN: 'ci-compose-check-stt-auth-token-32',
    OCR_ENABLED: 'true',
    OCR_AUTH_TOKEN: 'ci-compose-check-ocr-auth-token-32',
    SEARCH_SEMANTIC_ENABLED: 'true',
    EMBEDDING_API_KEY: 'ci-compose-check-embed-token-32',
    RERANKER_API_KEY: 'ci-compose-check-rerank-token-32',
  };
}

/** Сериализует объект переменных в формат `.env` файла. */
export function serializeEnvFile(envMap) {
  return `${Object.entries(envMap)
    .map(([key, value]) => `${key}=${String(value)}`)
    .join('\n')}\n`;
}

/**
 * Возвращает очищенное окружение для дочернего `docker` процесса (security #565/#1245):
 * не допускает утечки секретов и переопределения `--env-file` переменными shell.
 */
export function sanitizeDockerEnv(sourceEnv = process.env) {
  const safe = {};
  for (const [key, value] of Object.entries(sourceEnv)) {
    if (
      SAFE_DOCKER_ENV_KEYS.has(key.toUpperCase()) &&
      typeof value === 'string' &&
      value.length > 0
    ) {
      safe[key] = value;
    }
  }
  return safe;
}

/** Проверяет, лежит ли `targetPath` строго внутри каталога `repoRoot` (защита от path traversal). */
export function isPathInsideRoot(repoRoot, targetPath) {
  const rel = relative(resolve(repoRoot), resolve(targetPath));
  return rel !== '..' && !rel.startsWith('..\\') && !rel.startsWith('../') && !isAbsolute(rel);
}

/** Проверяет, является ли образ собственным релизным образом Nodus (строгий префикс и тег). */
export function isOwnReleaseImage(image, registry = 'ghcr.io/passat-project') {
  const normalizedRegistry = String(registry).replace(/\/+$/, '');
  for (const suffix of OWN_IMAGE_SUFFIXES) {
    const prefix = `${normalizedRegistry}${suffix}`;
    if (image.startsWith(prefix)) {
      const tag = image.slice(prefix.length);
      return VALID_OWN_TAG.test(tag);
    }
  }
  return false;
}

/** Проверяет, покрывает ли список томов сервиса указанный абсолютный путь кэша. */
function isPathCoveredByVolumes(volumes, targetPath) {
  if (!Array.isArray(volumes)) return false;
  const normalizedTarget = targetPath.replace(/\/+$/, '');
  return volumes.some((vol) => {
    const mountTarget = typeof vol === 'string' ? vol.split(':')[1] : vol?.target;
    if (typeof mountTarget !== 'string' || !mountTarget.startsWith('/')) return false;
    const normalizedMount = mountTarget.replace(/\/+$/, '');
    return (
      normalizedTarget === normalizedMount || normalizedTarget.startsWith(`${normalizedMount}/`)
    );
  });
}

/**
 * Извлекает уникальные профили, сторонние образы, пути к Dockerfile и ошибки
 * валидации из JSON-вывода `docker compose config --format json`.
 */
export function extractComposeSpecs(
  composeJson,
  { registry = 'ghcr.io/passat-project', repoRoot = process.cwd() } = {},
) {
  const services = composeJson?.services ?? {};
  const absRoot = resolve(repoRoot);
  const externalImages = new Set();
  const dockerfiles = new Set();
  const profiles = new Set();
  const errors = [];

  for (const [serviceName, service] of Object.entries(services)) {
    if (!service || typeof service !== 'object') continue;

    if (Array.isArray(service.profiles)) {
      for (const profile of service.profiles) {
        if (typeof profile === 'string' && profile.length > 0) {
          profiles.add(profile);
        }
      }
    }

    if (typeof service.image === 'string' && service.image.trim().length > 0) {
      const image = service.image.trim();
      if (image.startsWith('-') || /\s/.test(image)) {
        errors.push(`Сервис «${serviceName}»: недопустимое имя образа «${image}».`);
      } else if (!isOwnReleaseImage(image, registry)) {
        if (image.includes('@') && !VALID_SHA256_DIGEST.test(image)) {
          errors.push(
            `Сервис «${serviceName}»: некорректный формат digest в образе «${image}» (ожидается ровно один @sha256:<64 hex-символа>).`,
          );
        } else {
          externalImages.add(image);
        }
      }
    }

    const build = service.build;
    if (build && typeof build === 'object') {
      const context = typeof build.context === 'string' ? build.context : '.';
      const dockerfile = typeof build.dockerfile === 'string' ? build.dockerfile : 'Dockerfile';
      const resolvedContext = resolve(absRoot, context);
      const resolvedDockerfile = resolve(resolvedContext, dockerfile);
      if (
        !isPathInsideRoot(absRoot, resolvedContext) ||
        !isPathInsideRoot(absRoot, resolvedDockerfile)
      ) {
        errors.push(
          `Сервис «${serviceName}»: путь build (${context} / ${dockerfile}) выходит за пределы репозитория.`,
        );
      } else {
        dockerfiles.add(resolvedDockerfile);
      }
    }

    // Проверка согласованности явных ENV путей кэша моделей и примонтированных томов (#1241/#1245).
    const env = service.environment;
    if (env && typeof env === 'object' && !Array.isArray(env)) {
      for (const cacheKey of CACHE_DIR_ENV_KEYS) {
        const value = env[cacheKey];
        if (typeof value === 'string' && value.startsWith('/')) {
          if (!isPathCoveredByVolumes(service.volumes, value)) {
            errors.push(
              `Сервис «${serviceName}»: ${cacheKey}=${value} не покрыт ни одним томом в volumes.`,
            );
          }
        }
      }
    }
  }

  return {
    externalImages: [...externalImages].sort(),
    dockerfiles: [...dockerfiles].sort(),
    profiles: [...profiles].sort(),
    errors,
  };
}

/** Проверяет, что все объявленные `Dockerfile` существуют на диске и являются обычными файлами. */
export function validateDockerfilesExist(dockerfilePaths, statFn = statSync) {
  const missing = [];
  for (const filePath of dockerfilePaths) {
    try {
      if (!statFn(filePath).isFile()) {
        missing.push(filePath);
      }
    } catch {
      missing.push(filePath);
    }
  }
  return missing;
}

/** Собирает полный дедуплицированный список комбинаций профилей для прогона `compose config`. */
export function buildProfileMatrix(discoveredProfiles = []) {
  const matrix = REQUIRED_COMPOSE_PROFILES.map((combo) => [...combo]);
  const seen = new Set(matrix.map((combo) => combo.slice().sort().join(',')));

  for (const profile of discoveredProfiles) {
    if (!seen.has(profile)) {
      seen.add(profile);
      matrix.push([profile]);
    }
  }

  return matrix;
}

/**
 * Предохранитель перед деструктивным `--smoke`: проверяет флаг CI/opt-in и отсутствие
 * уже существующих контейнеров/томов проекта `nodus` на хосте.
 */
export function assertSmokeEnvironmentClean({
  isCi,
  allowDestructive,
  existingContainers = [],
  existingVolumes = [],
}) {
  if (!isCi && !allowDestructive) {
    throw new Error(
      'Флаг --smoke выполняет `docker compose down -v` и разрешён только в CI (CI=true) или с явным --allow-destructive-smoke на пустом хосте.',
    );
  }
  const containerConflicts = existingContainers.filter((name) =>
    SMOKE_CONTAINER_NAMES.includes(name),
  );
  const volumeConflicts = existingVolumes.filter((name) => SMOKE_VOLUME_NAMES.includes(name));
  if (containerConflicts.length > 0 || volumeConflicts.length > 0) {
    throw new Error(
      `Отказ от --smoke: на хосте уже есть контейнеры/тома Nodus (контейнеры: [${containerConflicts.join(', ')}], тома: [${volumeConflicts.join(', ')}]).`,
    );
  }
}
