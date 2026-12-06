#!/usr/bin/env node
/**
 * Точечная проверка `docker-compose.yml` и `compose.prod.yaml` (#1245).
 *
 * Что проверяет:
 * 1. `docker compose config --format json` для dev и prod во всех профилях
 *    (автообнаружение профилей и в dev, и в `compose.prod.yaml`).
 * 2. Существование всех указанных `Dockerfile` строго внутри корня репозитория.
 * 3. Реальное существование всех сторонних образов в registry через
 *    `docker buildx imagetools inspect -- <image>` (корректно резолвит
 *    OCI image index и закреплённые `tag@sha256:...` даже после переезда
 *    rolling-тега — в отличие от `docker manifest inspect`; без скачивания
 *    гигабайт — урок PR #1243/#1244, #1273).
 * 4. При `--smoke` (только в `CI=true` или `--allow-destructive-smoke` на чистом
 *    хосте без существующих контейнеров/томов Nodus) — подъём core-инфраструктуры
 *    (`postgres`, `redis`, `minio`, `gotenberg`) с `--wait` + one-shot `minio-init`
 *    и очистка `down -v`.
 *
 * Запуск:
 *   node scripts/check-compose.mjs [--smoke] [--allow-destructive-smoke] [--skip-manifest]
 */

import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  assertSmokeEnvironmentClean,
  buildProfileMatrix,
  buildSyntheticComposeEnv,
  extractComposeSpecs,
  sanitizeDockerEnv,
  serializeEnvFile,
  validateDockerfilesExist,
} from './lib/check-compose.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const cliArgs = new Set(process.argv.slice(2));
const runSmoke = cliArgs.has('--smoke');
const allowDestructiveSmoke = cliArgs.has('--allow-destructive-smoke');
const skipManifest = cliArgs.has('--skip-manifest');
const isCi = process.env.CI === 'true';

/** Базовые долгоживущие сервисы для быстрого смок-подъёма в CI (без GPU и сборки образов). */
const SMOKE_CORE_SERVICES = ['postgres', 'redis', 'minio', 'gotenberg'];

/** Очищенное окружение для всех вызовов `docker` CLI (без секретов и override `--env-file`). */
const cleanDockerEnv = sanitizeDockerEnv(process.env);

/** Запускает `docker` с очищенным окружением и возвращает stdout (или бросает ошибку). */
function runDocker(args, { capture = true } = {}) {
  return execFileSync('docker', args, {
    cwd: repoRoot,
    env: cleanDockerEnv,
    encoding: 'utf8',
    stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    maxBuffer: 20 * 1024 * 1024,
  });
}

/** Возвращает список строк из stdout `docker` (пустые строки отбрасываются). */
function listDockerNames(args) {
  const out = runDocker(args, { capture: true });
  return out
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

/** Выполняет `docker compose config --format json` для указанных файлов и профилей. */
function loadComposeConfig({ envFile, files, profiles }) {
  const args = ['compose', '--env-file', envFile];
  for (const file of files) {
    args.push('-f', file);
  }
  for (const profile of profiles) {
    args.push('--profile', profile);
  }
  args.push('config', '--format', 'json');
  const raw = runDocker(args, { capture: true });
  return JSON.parse(raw);
}

/** Проверяет существование стороннего образа в registry через `buildx imagetools inspect` с одним ретраем на сетевой сбой. */
function verifyImageManifest(image) {
  let lastError = null;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      // Разделитель `--` защищает от CLI option injection при некорректных значениях image.
      // Используем `buildx imagetools inspect` вместо устаревшего `manifest inspect`, который на
      // rolling-тегах `tag@sha256:...` запрашивает тег и падает с `manifest verification failed` (#1273).
      runDocker(['buildx', 'imagetools', 'inspect', '--', image], { capture: true });
      return;
    } catch (error) {
      lastError = error;
    }
  }
  const stderr = lastError?.stderr ? String(lastError.stderr).trim() : String(lastError?.message);
  throw new Error(
    `Образ «${image}» не найден в registry (docker buildx imagetools inspect): ${stderr}`,
  );
}

/** Выполняет смок-подъём базовых сервисов + `minio-init` на чистом хосте и удаляет их после. */
function runInfraSmoke(envFile) {
  const existingContainers = listDockerNames(['ps', '-a', '--format', '{{.Names}}']);
  const existingVolumes = listDockerNames(['volume', 'ls', '--format', '{{.Name}}']);
  assertSmokeEnvironmentClean({
    isCi,
    allowDestructive: allowDestructiveSmoke,
    existingContainers,
    existingVolumes,
  });

  const baseArgs = ['compose', '--env-file', envFile, '-f', 'docker-compose.yml'];
  console.log(
    `\n[4/4] Смок-подъём core-сервисов (${SMOKE_CORE_SERVICES.join(', ')}) + minio-init...`,
  );

  let smokeStarted = false;
  try {
    smokeStarted = true;
    runDocker([...baseArgs, 'up', '-d', '--wait', '--wait-timeout', '90', ...SMOKE_CORE_SERVICES], {
      capture: false,
    });
    runDocker([...baseArgs, 'up', '--no-deps', '--exit-code-from', 'minio-init', 'minio-init'], {
      capture: false,
    });
    console.log('  ✓ Core-сервисы healthy и minio-init завершился с кодом 0');
  } catch (error) {
    console.error('\n--- Диагностика смок-подъёма (docker compose ps / logs) ---');
    try {
      runDocker([...baseArgs, 'ps', '-a'], { capture: false });
      runDocker([...baseArgs, 'logs', '--tail', '40', ...SMOKE_CORE_SERVICES, 'minio-init'], {
        capture: false,
      });
    } catch {
      // Игнорируем вторичные ошибки при выводе диагностики.
    }
    throw error;
  } finally {
    if (smokeStarted) {
      try {
        runDocker([...baseArgs, 'down', '-v', '--remove-orphans'], { capture: true });
      } catch {
        // Игнорируем ошибку очистки, если контейнеры не успели создаться.
      }
    }
  }
}

function main() {
  const tempDir = mkdtempSync(join(tmpdir(), 'nodus-compose-check-'));
  const envFile = join(tempDir, '.env.ci');

  try {
    const syntheticEnv = buildSyntheticComposeEnv(repoRoot);
    writeFileSync(envFile, serializeEnvFile(syntheticEnv), { encoding: 'utf8', mode: 0o600 });

    const fileSets = [
      { label: 'dev', files: ['docker-compose.yml'] },
      { label: 'prod', files: ['docker-compose.yml', 'compose.prod.yaml'] },
    ];

    console.log(
      '[1/4] Проверка конфигурации docker-compose.yml и compose.prod.yaml по профилям...',
    );
    const discoveredProfiles = new Set();
    const allExternalImages = new Set();
    const allDockerfiles = new Set();
    const allErrors = [];

    // Собираем профили из обоих файлов (dev и prod), чтобы новый профиль в prod-оверлее не ускользнул.
    for (const fileSet of fileSets) {
      const fullJson = loadComposeConfig({ envFile, files: fileSet.files, profiles: ['*'] });
      const specs = extractComposeSpecs(fullJson, {
        registry: syntheticEnv.NODUS_REGISTRY,
        repoRoot,
      });
      for (const profile of specs.profiles) discoveredProfiles.add(profile);
      for (const image of specs.externalImages) allExternalImages.add(image);
      for (const df of specs.dockerfiles) allDockerfiles.add(df);
      allErrors.push(...specs.errors);
    }

    const profileMatrix = buildProfileMatrix([...discoveredProfiles]);

    for (const fileSet of fileSets) {
      for (const profiles of profileMatrix) {
        const profileLabel = profiles.length === 0 ? 'base' : profiles.join(',');
        const parsed = loadComposeConfig({ envFile, files: fileSet.files, profiles });
        const specs = extractComposeSpecs(parsed, {
          registry: syntheticEnv.NODUS_REGISTRY,
          repoRoot,
        });
        for (const image of specs.externalImages) allExternalImages.add(image);
        for (const df of specs.dockerfiles) allDockerfiles.add(df);
        allErrors.push(...specs.errors);
        console.log(`  ✓ ${fileSet.label} [${profileLabel}]`);
      }
    }

    if (allErrors.length > 0) {
      throw new Error(`Ошибки валидации образов/путей:\n  - ${allErrors.join('\n  - ')}`);
    }

    console.log('\n[2/4] Проверка существования Dockerfile...');
    const missingDockerfiles = validateDockerfilesExist([...allDockerfiles]);
    if (missingDockerfiles.length > 0) {
      throw new Error(`Не найдены Dockerfile:\n  - ${missingDockerfiles.join('\n  - ')}`);
    }
    for (const df of allDockerfiles) {
      console.log(`  ✓ ${df}`);
    }

    const imagesToCheck = [...allExternalImages].sort();
    console.log(`\n[3/4] Проверка сторонних образов в registry (${imagesToCheck.length} шт.)...`);
    if (skipManifest) {
      console.log('  ⏭️ Пропущено (--skip-manifest)');
    } else {
      for (const image of imagesToCheck) {
        verifyImageManifest(image);
        console.log(`  ✓ ${image}`);
      }
    }

    if (runSmoke) {
      runInfraSmoke(envFile);
    } else {
      console.log('\n[4/4] Смок-подъём пропущен (передайте --smoke в CI для запуска контейнеров).');
    }

    console.log('\ncheck-compose: все проверки пройдены успешно.');
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

try {
  main();
} catch (error) {
  console.error(
    `\ncheck-compose: ОШИБКА — ${error instanceof Error ? error.message : String(error)}`,
  );
  process.exitCode = 1;
}
