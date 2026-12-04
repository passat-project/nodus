import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * Чистая библиотека проверки `docker-compose.yml` и `compose.prod.yaml` (#1245).
 * Отделена от вызовов `docker` CLI, чтобы логику извлечения образов, проверки
 * digest и валидации Dockerfile можно было быстро покрывать unit-тестами.
 */

/** Регулярное выражение для валидного SHA-256 digest Docker-образа (ровно 64 hex-символа). */
const VALID_SHA256_DIGEST = /@sha256:[0-9a-f]{64}$/;

/** Префиксы наших собственных образов, собираемых в `images.yml` только по тегу релиза. */
const OWN_IMAGE_SUFFIXES = ['/nodus-web:', '/nodus-api:', '/nodus-gateway:', '/nodus-ocr:'];

/** Обязательные профили, которые проверяются всегда (даже до автообнаружения новых). */
export const REQUIRED_COMPOSE_PROFILES = [
  [],
  ['office', 'caddy'],
  ['office', 'tunnel'],
  ['office', 'tunnel', 'ai-stt'],
];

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
    NODUS_REGISTRY: 'ghcr.io/passat-project',
    NODUS_DESKTOP_DIR: desktopDirPath,
    NODUS_CADDYFILE: caddyfilePath,
    NODUS_DOMAIN: 'nodus.ci.local',
    STT_ENABLED: 'true',
    STT_AUTH_TOKEN: 'ci-compose-check-stt-auth-token-32',
  };
}

/** Сериализует объект переменных в формат `.env` файла. */
export function serializeEnvFile(envMap) {
  return `${Object.entries(envMap)
    .map(([key, value]) => `${key}=${String(value)}`)
    .join('\n')}\n`;
}

/** Проверяет, является ли образ собственным образом Nodus, собираемым по тегу релиза. */
export function isOwnReleaseImage(image, registry = 'ghcr.io/passat-project') {
  const normalizedRegistry = String(registry).replace(/\/+$/, '');
  if (!image.startsWith(`${normalizedRegistry}/`)) {
    return false;
  }
  return OWN_IMAGE_SUFFIXES.some((suffix) => image.includes(suffix));
}

/**
 * Извлекает уникальные профили, сторонние образы, пути к Dockerfile и ошибки
 * формата digest из JSON-вывода `docker compose config --format json`.
 */
export function extractComposeSpecs(composeJson, { registry = 'ghcr.io/passat-project' } = {}) {
  const services = composeJson?.services ?? {};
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
      if (!isOwnReleaseImage(image, registry)) {
        if (image.includes('@') && !VALID_SHA256_DIGEST.test(image)) {
          errors.push(
            `Сервис «${serviceName}»: некорректный формат digest в образе «${image}» (ожидается @sha256:<64 hex-символа>).`,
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
      dockerfiles.add(resolve(context, dockerfile));
    }
  }

  return {
    externalImages: [...externalImages].sort(),
    dockerfiles: [...dockerfiles].sort(),
    profiles: [...profiles].sort(),
    errors,
  };
}

/** Проверяет наличие всех объявленных `Dockerfile` на диске. */
export function validateDockerfilesExist(dockerfilePaths, existsFn = existsSync) {
  const missing = [];
  for (const filePath of dockerfilePaths) {
    if (!existsFn(filePath)) {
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
