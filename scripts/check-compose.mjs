#!/usr/bin/env node
/**
 * Точечная проверка `docker-compose.yml` и `compose.prod.yaml` (#1245).
 *
 * Что проверяет:
 * 1. `docker compose config --format json` для dev и prod во всех профилях
 *    (базовый, `office,caddy`, `office,tunnel`, `office,tunnel,ai-stt` и любые новые).
 * 2. Существование всех указанных `Dockerfile`.
 * 3. Реальное существование всех сторонних образов в registry через
 *    `docker manifest inspect` (мгновенно ловит битые `@sha256:...` и теги
 *    без скачивания гигабайт — урок PR #1243/#1244).
 * 4. При `--smoke` — реальный подъём core-инфраструктуры (`postgres`, `redis`,
 *    `minio`, `gotenberg`) с `--wait` (проверка сетей, томов и `healthcheck`)
 *    и гарантированная очистка `down -v`.
 *
 * Запуск:
 *   node scripts/check-compose.mjs [--smoke] [--skip-manifest]
 */

import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  buildProfileMatrix,
  buildSyntheticComposeEnv,
  extractComposeSpecs,
  serializeEnvFile,
  validateDockerfilesExist,
} from './lib/check-compose.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const cliArgs = new Set(process.argv.slice(2));
const runSmoke = cliArgs.has('--smoke');
const skipManifest = cliArgs.has('--skip-manifest');

/** Базовые инфраструктурные сервисы для быстрого смок-подъёма в CI (без GPU и сборки образов). */
const SMOKE_SERVICES = ['postgres', 'redis', 'minio', 'gotenberg'];

/** Запускает `docker` с нужными аргументами и возвращает stdout (или бросает понятную ошибку). */
function runDocker(args, { capture = true } = {}) {
  return execFileSync('docker', args, {
    cwd: repoRoot,
    encoding: 'utf8',
    stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    maxBuffer: 20 * 1024 * 1024,
  });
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

/** Проверяет существование стороннего образа в registry с одним ретраем на сетевой сбой. */
function verifyImageManifest(image) {
  let lastError = null;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      runDocker(['manifest', 'inspect', image], { capture: true });
      return;
    } catch (error) {
      lastError = error;
    }
  }
  const stderr = lastError?.stderr ? String(lastError.stderr).trim() : String(lastError?.message);
  throw new Error(`Образ «${image}» не найден в registry (docker manifest inspect): ${stderr}`);
}

/** Выполняет смок-подъём базовых сервисов из `docker-compose.yml` и гарантированно чистит окружение. */
function runInfraSmoke(envFile) {
  const baseArgs = ['compose', '--env-file', envFile, '-f', 'docker-compose.yml'];
  console.log(`\n[4/4] Смок-подъём core-сервисов (${SMOKE_SERVICES.join(', ')})...`);
  try {
    runDocker([...baseArgs, 'up', '-d', '--wait', '--wait-timeout', '90', ...SMOKE_SERVICES], {
      capture: false,
    });
    console.log('  ✓ Все core-сервисы вышли в статус healthy/running');
  } catch (error) {
    console.error('\n--- Диагностика смок-подъёма (docker compose ps / logs) ---');
    try {
      runDocker([...baseArgs, 'ps', '-a'], { capture: false });
      runDocker([...baseArgs, 'logs', '--tail', '40', ...SMOKE_SERVICES], { capture: false });
    } catch {
      // Игнорируем вторичные ошибки при выводе диагностики.
    }
    throw error;
  } finally {
    try {
      runDocker([...baseArgs, 'down', '-v', '--remove-orphans'], { capture: true });
    } catch {
      // Игнорируем ошибку очистки, если контейнеры не успели создаться.
    }
  }
}

function main() {
  const tempDir = mkdtempSync(join(tmpdir(), 'nodus-compose-check-'));
  const envFile = join(tempDir, '.env.ci');

  try {
    const syntheticEnv = buildSyntheticComposeEnv(repoRoot);
    writeFileSync(envFile, serializeEnvFile(syntheticEnv), 'utf8');

    console.log(
      '[1/4] Проверка конфигурации docker-compose.yml и compose.prod.yaml по профилям...',
    );
    const baseJson = loadComposeConfig({
      envFile,
      files: ['docker-compose.yml'],
      profiles: ['*'],
    });
    const baseSpecs = extractComposeSpecs(baseJson, { registry: syntheticEnv.NODUS_REGISTRY });
    const profileMatrix = buildProfileMatrix(baseSpecs.profiles);

    const allExternalImages = new Set(baseSpecs.externalImages);
    const allDockerfiles = new Set(baseSpecs.dockerfiles);
    const allErrors = [...baseSpecs.errors];

    const fileSets = [
      { label: 'dev', files: ['docker-compose.yml'] },
      { label: 'prod', files: ['docker-compose.yml', 'compose.prod.yaml'] },
    ];

    for (const fileSet of fileSets) {
      for (const profiles of profileMatrix) {
        const profileLabel = profiles.length === 0 ? 'base' : profiles.join(',');
        const parsed = loadComposeConfig({ envFile, files: fileSet.files, profiles });
        const specs = extractComposeSpecs(parsed, { registry: syntheticEnv.NODUS_REGISTRY });
        for (const image of specs.externalImages) allExternalImages.add(image);
        for (const df of specs.dockerfiles) allDockerfiles.add(df);
        allErrors.push(...specs.errors);
        console.log(`  ✓ ${fileSet.label} [${profileLabel}]`);
      }
    }

    if (allErrors.length > 0) {
      throw new Error(`Ошибки валидации образов:\n  - ${allErrors.join('\n  - ')}`);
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
      console.log('\n[4/4] Смок-подъём пропущен (передайте --smoke для запуска контейнеров).');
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
