import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

import {
  assertSmokeEnvironmentClean,
  buildProfileMatrix,
  buildSyntheticComposeEnv,
  extractComposeSpecs,
  isOwnReleaseImage,
  isPathInsideRoot,
  sanitizeDockerEnv,
  serializeEnvFile,
  validateDockerfilesExist,
} from './check-compose.mjs';

describe('check-compose (#1245)', () => {
  it('корректно отличает собственные релизные образы Nodus от сторонних и поддельных путей', () => {
    assert.equal(isOwnReleaseImage('ghcr.io/passat-project/nodus-api:0.23.1'), true);
    assert.equal(isOwnReleaseImage('ghcr.io/passat-project/nodus-web:0.0.0-ci'), true);
    assert.equal(isOwnReleaseImage('ghcr.io/passat-project/nodus-gateway:0.23.1'), true);
    assert.equal(isOwnReleaseImage('ghcr.io/passat-project/nodus-ocr:0.24.0'), true);
    assert.equal(isOwnReleaseImage('ghcr.io/passat-project/nodus-postgres:0.24.0'), true);
    assert.equal(isOwnReleaseImage('postgres:18-alpine'), false);
    assert.equal(isOwnReleaseImage('ghcr.io/passat-project/thirdparty/nodus-api:latest'), false);
    assert.equal(
      isOwnReleaseImage('ghcr.io/passat-project/nodus-api:0.0.0-ci@sha256:broken'),
      false,
    );
    assert.equal(
      isOwnReleaseImage(
        'vvpreo/up-and-run-stt:cuda12@sha256:f51c77fcd8be686d5645fd5c56d2f110739228e5a9180b1323313d239dcca80e',
      ),
      false,
    );
  });

  it('извлекает сторонние образы, профили и Dockerfile строго внутри repoRoot', () => {
    const repoRoot = resolve('/tmp/nodus-repo');
    const validDigest =
      'vvpreo/up-and-run-stt:cuda12@sha256:f51c77fcd8be686d5645fd5c56d2f110739228e5a9180b1323313d239dcca80e';
    const specs = extractComposeSpecs(
      {
        services: {
          api: {
            image: 'ghcr.io/passat-project/nodus-api:0.0.0-ci',
            build: { context: '.', dockerfile: 'apps/api/Dockerfile' },
          },
          postgres: { image: 'postgres:18-alpine' },
          stt: {
            image: validDigest,
            profiles: ['ai-stt'],
            environment: { MODEL_CACHE_DIR: '/app/data' },
            volumes: [{ target: '/app/data' }],
          },
          ocr: { image: 'ghcr.io/passat-project/nodus-ocr:0.0.0-ci', profiles: ['ai-ocr'] },
        },
      },
      { repoRoot },
    );

    assert.deepEqual(specs.errors, []);
    assert.deepEqual(specs.externalImages, ['postgres:18-alpine', validDigest]);
    assert.deepEqual(specs.profiles, ['ai-ocr', 'ai-stt']);
    assert.equal(specs.dockerfiles.length, 1);
    assert.ok(specs.dockerfiles[0].endsWith('Dockerfile'));
  });

  it('ловит битый digest, двойной @ и CLI option injection (--help) в имени образа', () => {
    const validHex = 'f51c77fcd8be686d5645fd5c56d2f110739228e5a9180b1323313d239dcca80e';
    const specs = extractComposeSpecs({
      services: {
        shortDigest: { image: 'vvpreo/up-and-run-stt:cuda12@sha256:short' },
        doubleAt: { image: `img@bad@sha256:${validHex}` },
        cliFlag: { image: '--help' },
        spaces: { image: 'postgres:18 --insecure' },
      },
    });

    assert.equal(specs.errors.length, 4);
    assert.deepEqual(specs.externalImages, []);
  });

  it('блокирует path traversal в build.context и build.dockerfile', () => {
    const repoRoot = resolve('/tmp/nodus-repo');
    assert.equal(isPathInsideRoot(repoRoot, resolve(repoRoot, 'apps/api/Dockerfile')), true);
    assert.equal(isPathInsideRoot(repoRoot, resolve(repoRoot, '../etc/passwd')), false);

    const specs = extractComposeSpecs(
      {
        services: {
          evil1: { build: { context: '.', dockerfile: '../../../etc/passwd' } },
          evil2: { build: { context: '..', dockerfile: 'Dockerfile' } },
        },
      },
      { repoRoot },
    );

    assert.equal(specs.errors.length, 2);
    assert.deepEqual(specs.dockerfiles, []);
  });

  it('ловит рассинхрон MODEL_CACHE_DIR и примонтированных томов', () => {
    const specs = extractComposeSpecs({
      services: {
        stt: {
          image: 'postgres:18-alpine',
          environment: { MODEL_CACHE_DIR: '/app/data' },
          volumes: [{ target: '/root/.cache' }],
        },
      },
    });

    assert.equal(specs.errors.length, 1);
    assert.match(specs.errors[0], /MODEL_CACHE_DIR=\/app\/data/u);
  });

  it('проверяет, что Dockerfile существует и является файлом (не директорией)', () => {
    const missing = validateDockerfilesExist(['/ok/Dockerfile', '/dir', '/missing'], (p) => {
      if (p === '/ok/Dockerfile') return { isFile: () => true };
      if (p === '/dir') return { isFile: () => false };
      throw new Error('ENOENT');
    });
    assert.deepEqual(missing, ['/dir', '/missing']);
  });

  it('очищает окружение для docker от секретов и compose-override переменных', () => {
    const safe = sanitizeDockerEnv({
      PATH: '/usr/bin',
      DOCKER_HOST: 'unix:///var/run/docker.sock',
      POSTGRES_PASSWORD: 'secret',
      JWT_SECRET: 'secret-jwt',
      STT_IMAGE: 'evil/image:latest',
      COMPOSE_PROFILES: 'office',
      GITHUB_TOKEN: 'ghp_secret',
    });

    assert.deepEqual(safe, {
      PATH: '/usr/bin',
      DOCKER_HOST: 'unix:///var/run/docker.sock',
    });
  });

  it('блокирует деструктивный --smoke вне CI и при существующих контейнерах/томах Nodus', () => {
    assert.throws(
      () => assertSmokeEnvironmentClean({ isCi: false, allowDestructive: false }),
      /разрешён только в CI/u,
    );
    assert.throws(
      () =>
        assertSmokeEnvironmentClean({
          isCi: true,
          allowDestructive: false,
          existingContainers: ['nodus_postgres'],
          existingVolumes: [],
        }),
      /nodus_postgres/u,
    );
    assert.throws(
      () =>
        assertSmokeEnvironmentClean({
          isCi: true,
          allowDestructive: false,
          existingContainers: [],
          existingVolumes: ['nodus_pgdata'],
        }),
      /nodus_pgdata/u,
    );
    assert.doesNotThrow(() =>
      assertSmokeEnvironmentClean({
        isCi: true,
        allowDestructive: false,
        existingContainers: ['other_app'],
        existingVolumes: ['other_vol'],
      }),
    );
  });

  it('формирует матрицу профилей, добавляя новые профили поверх обязательных', () => {
    const matrix = buildProfileMatrix(['office', 'ai-ocr', 'ai-stt']);
    assert.ok(matrix.some((combo) => combo.join(',') === 'office,caddy'));
    assert.ok(matrix.some((combo) => combo.join(',') === 'office,tunnel,ai-stt'));
    assert.ok(matrix.some((combo) => combo.join(',') === 'ai-ocr'));
  });

  it('генерирует полный синтетический .env для валидации compose', () => {
    const env = buildSyntheticComposeEnv('/tmp/repo');
    assert.equal(env.NODUS_VERSION, '0.0.0-ci');
    assert.ok(env.JWT_SECRET.length >= 32);
    const text = serializeEnvFile(env);
    assert.match(text, /^POSTGRES_USER=nodus_ci$/m);
    assert.match(text, /^STT_ENABLED=true$/m);
  });
});
