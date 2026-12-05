// Тесты чистых функций выкатки прода (#565).

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  buildComposeArgs,
  buildSmokeArgs,
  hasServiceHealthcheck,
  isAbsoluteHostPath,
  mergeDigestMap,
  parseEnv,
  replaceEnvValue,
  resolveDeployServices,
  resolveHealthContainers,
  validateProdEnv,
  verifyDigestMap,
} from './prod-deploy.mjs';
import { imageLabelFormat, sanitizeEnv } from './prod-deploy-io.mjs';

test('parseEnv читает ключи, снимает кавычки и пропускает комментарии', () => {
  const env = parseEnv(
    ['# комментарий', 'A=1', "B='два слова'", 'C="три"', '', 'D=', 'E=a=b'].join('\n'),
  );
  assert.equal(env.A, '1');
  assert.equal(env.B, 'два слова');
  assert.equal(env.C, 'три');
  assert.equal(env.D, '');
  assert.equal(env.E, 'a=b');
});

test('replaceEnvValue меняет ровно одну строку и не трогает остальные', () => {
  const before = 'A=1\nNODUS_VERSION=0.4.0\nB=2\n';
  const after = replaceEnvValue(before, 'NODUS_VERSION', '0.5.0');
  assert.equal(after, 'A=1\nNODUS_VERSION=0.5.0\nB=2\n');
});

test('replaceEnvValue добавляет ключ, если его нет', () => {
  assert.equal(replaceEnvValue('A=1\n', 'NODUS_VERSION', '0.5.0'), 'A=1\nNODUS_VERSION=0.5.0\n');
  assert.equal(replaceEnvValue('', 'NODUS_VERSION', '0.5.0'), 'NODUS_VERSION=0.5.0\n');
});

test('replaceEnvValue отвергает дубли ключа', () => {
  assert.throws(
    () => replaceEnvValue('NODUS_VERSION=1\nNODUS_VERSION=2\n', 'NODUS_VERSION', '3'),
    /несколько строк/,
  );
});

test('isAbsoluteHostPath принимает Windows и POSIX, отвергает относительный', () => {
  assert.equal(isAbsoluteHostPath('D:/NodusProd/desktop'), true);
  assert.equal(isAbsoluteHostPath('D:\\NodusProd\\desktop'), true);
  assert.equal(isAbsoluteHostPath('/srv/nodus/desktop'), true);
  assert.equal(isAbsoluteHostPath('./infra/desktop-dist'), false);
  assert.equal(isAbsoluteHostPath('infra/desktop-dist'), false);
  assert.equal(isAbsoluteHostPath(''), false);
});

test('imageLabelFormat — ровно Go-шаблон без лишних символов', () => {
  // Регрессия #570: лишние кавычки/скобки в формате давали пустую метку,
  // и выкатка падала «образ собран из —» при правильном образе.
  assert.equal(
    imageLabelFormat('org.opencontainers.image.revision'),
    '{{index .Config.Labels "org.opencontainers.image.revision"}}',
  );
});

test('sanitizeEnv не пропускает прод-переменные и секреты оператора', () => {
  const env = sanitizeEnv({
    PATH: '/usr/bin',
    HOME: '/home/agent',
    NODUS_VERSION: '9.9.9',
    NODUS_REGISTRY: 'evil.example',
    COMPOSE_PROFILES: 'sandbox',
    JWT_SECRET: 'secret',
    POSTGRES_PASSWORD: 'secret',
  });
  assert.equal(env.PATH, '/usr/bin');
  assert.equal(env.HOME, '/home/agent');
  assert.equal(env.NODUS_VERSION, undefined);
  assert.equal(env.NODUS_REGISTRY, undefined);
  assert.equal(env.COMPOSE_PROFILES, undefined);
  assert.equal(env.JWT_SECRET, undefined);
  assert.equal(env.POSTGRES_PASSWORD, undefined);
});

test('buildComposeArgs собирает оверлей, env-файл и профили', () => {
  const args = buildComposeArgs({
    prodDir: 'D:/NodusProd',
    kitDir: 'D:/NodusProd/kit/v0.5.0',
    profiles: ['office', 'tunnel'],
  });
  assert.deepEqual(args, [
    '-p',
    'nodus',
    '--project-directory',
    'D:/NodusProd',
    '--env-file',
    'D:/NodusProd/.env',
    '-f',
    'D:/NodusProd/kit/v0.5.0/docker-compose.yml',
    '-f',
    'D:/NodusProd/kit/v0.5.0/compose.prod.yaml',
    '--profile',
    'office',
    '--profile',
    'tunnel',
  ]);
});

test('validateProdEnv требует абсолютный NODUS_CADDYFILE только при профиле caddy', () => {
  assert.deepEqual(
    validateProdEnv(
      { NODUS_DESKTOP_DIR: '/srv/nodus/desktop', COMPOSE_PROFILES: 'office,tunnel' },
      '/srv/nodus/.env',
    ),
    ['office', 'tunnel'],
  );
  assert.throws(
    () =>
      validateProdEnv(
        {
          NODUS_DESKTOP_DIR: '/srv/nodus/desktop',
          COMPOSE_PROFILES: 'office,caddy',
          NODUS_CADDYFILE: './infra/caddy/Caddyfile.example',
        },
        '/srv/nodus/.env',
      ),
    /NODUS_CADDYFILE/,
  );
  assert.deepEqual(
    validateProdEnv(
      {
        NODUS_DESKTOP_DIR: '/srv/nodus/desktop',
        COMPOSE_PROFILES: 'office,caddy',
        NODUS_CADDYFILE: '/srv/nodus/caddy/Caddyfile',
      },
      '/srv/nodus/.env',
    ),
    ['office', 'caddy'],
  );
  assert.throws(
    () =>
      validateProdEnv(
        {
          NODUS_DESKTOP_DIR: '/srv/nodus/desktop',
          COMPOSE_PROFILES: 'office,caddy',
          NODUS_CADDYFILE: '/srv/nodus/caddy/Caddyfile',
          NODUS_WEB_BIND: '0.0.0.0',
        },
        '/srv/nodus/.env',
      ),
    /NODUS_WEB_BIND/,
  );
  assert.deepEqual(
    validateProdEnv(
      {
        NODUS_DESKTOP_DIR: '/srv/nodus/desktop',
        COMPOSE_PROFILES: 'office,caddy',
        NODUS_CADDYFILE: '/srv/nodus/caddy/Caddyfile',
        NODUS_WEB_BIND: '127.0.0.1',
      },
      '/srv/nodus/.env',
    ),
    ['office', 'caddy'],
  );
});

test('resolveHealthContainers включает инфраструктуру и активные профили (caddy, ИИ)', () => {
  assert.deepEqual(resolveHealthContainers(['office', 'tunnel']), [
    'nodus_postgres',
    'nodus_redis',
    'nodus_minio',
    'nodus_gotenberg',
    'nodus_web',
    'nodus_api',
    'nodus_gateway',
  ]);
  assert.deepEqual(resolveHealthContainers(['office', 'caddy', 'ai-ocr', 'ai-stt', 'ai-search']), [
    'nodus_postgres',
    'nodus_redis',
    'nodus_minio',
    'nodus_gotenberg',
    'nodus_web',
    'nodus_api',
    'nodus_gateway',
    'nodus_caddy',
    'nodus_ocr',
    'nodus_stt',
    'nodus_embed',
    'nodus_rerank',
  ]);
  assert.deepEqual(resolveHealthContainers(['office'], { hasGotenbergHealth: false }), [
    'nodus_postgres',
    'nodus_redis',
    'nodus_minio',
    'nodus_web',
    'nodus_api',
    'nodus_gateway',
  ]);
});

test('resolveDeployServices включает postgres и ocr по профилям и поддерживает откат на старый kit', () => {
  assert.deepEqual(
    resolveDeployServices(['office', 'caddy', 'ai-ocr']).map((s) => s.image),
    ['web', 'api', 'gateway', 'postgres', 'ocr'],
  );
  assert.deepEqual(
    resolveDeployServices(['office', 'caddy']).map((s) => s.image),
    ['web', 'api', 'gateway', 'postgres'],
  );
  // Старый compose.prod.yaml без nodus-postgres и nodus-ocr
  assert.deepEqual(
    resolveDeployServices(['office', 'ai-ocr'], 'nodus-web:1\nnodus-api:1\nnodus-gateway:1').map(
      (s) => s.image,
    ),
    ['web', 'api', 'gateway'],
  );
});

test('buildSmokeArgs учитывает CLI-флаг, NODUS_PUBLIC_URL и --allow-no-desktop', () => {
  assert.deepEqual(
    buildSmokeArgs({
      smokePath: '/srv/nodus/kit/v1.0.0/prod-smoke.mjs',
      envPublicUrl: 'https://nodus.example.by',
      allowNoDesktop: true,
    }),
    [
      '/srv/nodus/kit/v1.0.0/prod-smoke.mjs',
      '--base',
      'https://nodus.example.by',
      '--allow-no-desktop',
    ],
  );
  assert.deepEqual(
    buildSmokeArgs({
      smokePath: '/srv/nodus/kit/v1.0.0/prod-smoke.mjs',
      smokeBase: 'https://test.nodus.by',
      envPublicUrl: 'https://nodus.example.by',
    }),
    ['/srv/nodus/kit/v1.0.0/prod-smoke.mjs', '--base', 'https://test.nodus.by'],
  );
});

test('hasServiceHealthcheck не путает GOTENBERG_URL и api.healthcheck с healthcheck gotenberg (#1264)', () => {
  const v0241Compose = [
    'services:',
    '  api:',
    '    environment:',
    '      GOTENBERG_URL: ${GOTENBERG_URL:-http://gotenberg:3000}',
    '    healthcheck:',
    '      test: ["CMD", "curl", "-sf", "http://127.0.0.1:3000/health"]',
    '  gotenberg:',
    '    image: gotenberg/gotenberg:8',
    '    networks: [nodus_internal]',
    '  gotenberg-sandbox:',
    '    image: gotenberg/gotenberg:8',
  ].join('\n');
  assert.equal(hasServiceHealthcheck(v0241Compose, 'gotenberg'), false);
  assert.equal(hasServiceHealthcheck(v0241Compose, 'api'), true);

  const v0242Compose = [
    'services:',
    '  api:',
    '    environment:',
    '      GOTENBERG_URL: http://gotenberg:3000',
    '  gotenberg:',
    '    image: gotenberg/gotenberg:8',
    '    healthcheck:',
    '      test: ["CMD", "curl", "-sf", "http://127.0.0.1:3000/health"]',
    '    networks: [nodus_converter_internal]',
    'networks:',
    '  nodus_converter_internal:',
  ].join('\n');
  assert.equal(hasServiceHealthcheck(v0242Compose, 'gotenberg'), true);
});

test('verifyDigestMap и mergeDigestMap совместимы со старым digests.json на откате и при добавлении ai-ocr (#1264)', () => {
  const services = resolveDeployServices(['office', 'ai-ocr']);
  const legacyPinned = {
    web: 'ghcr.io/passat-project/nodus-web@sha256:aaa',
    api: 'ghcr.io/passat-project/nodus-api@sha256:bbb',
    gateway: 'ghcr.io/passat-project/nodus-gateway@sha256:ccc',
  };
  const actual = {
    ...legacyPinned,
    postgres: 'ghcr.io/passat-project/nodus-postgres@sha256:ddd',
    ocr: 'ghcr.io/passat-project/nodus-ocr@sha256:eee',
  };
  // Откат на v0.24.1 со старым digests.json без postgres/ocr не падает
  assert.doesNotThrow(() =>
    verifyDigestMap({ pinned: legacyPinned, actual, services, target: '0.24.1' }),
  );
  // Дозапись новых ключей не затирает старые
  const merged = mergeDigestMap({ existing: legacyPinned, actual, services });
  assert.equal(merged.changed, true);
  assert.equal(merged.next.postgres, actual.postgres);
  assert.equal(merged.next.ocr, actual.ocr);
  // Подмена уже запиненного образа ловится жёстко
  assert.throws(
    () =>
      verifyDigestMap({
        pinned: merged.next,
        actual: { ...actual, postgres: 'ghcr.io/passat-project/nodus-postgres@sha256:evil' },
        services,
        target: '0.24.2',
      }),
    /подменён/,
  );
  // Отсутствие базового образа (api) в pinned всегда падает
  assert.throws(
    () =>
      verifyDigestMap({
        pinned: { web: legacyPinned.web, gateway: legacyPinned.gateway },
        actual,
        services,
        target: '0.24.1',
      }),
    /не прочитан/,
  );
});
