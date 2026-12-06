// Тесты I/O-проверок выкатки прода (`prod-deploy-io.mjs`, #1269).

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  buildPullCommands,
  buildSmokeArgs,
  hasComposeService,
  resolveDeployServices,
  resolveHealthContainers,
  validateProdEnv,
} from './prod-deploy.mjs';
import { verifyAiSearchModelsVolume } from './prod-deploy-io.mjs';

test('validateProdEnv предупреждает о STT_DEVICE=cuda при любом включении ai-stt (в т.ч. без ai-search)', () => {
  const warnings = [];
  const warn = (msg) => warnings.push(msg);

  // 1. Одиночный профиль ai-stt с STT_DEVICE=cuda тоже должен предупреждать: GPU в nodus_stt отключён.
  validateProdEnv(
    {
      NODUS_DESKTOP_DIR: '/srv/nodus/desktop',
      COMPOSE_PROFILES: 'office,ai-stt',
      STT_DEVICE: 'cuda',
    },
    '/srv/nodus/.env',
    { warn },
  );
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /NVIDIA_VISIBLE_DEVICES=void/);
  assert.match(warnings[0], /STT_DEVICE=cpu/);

  // 2. В паре с ai-search дополнительно напоминает о риске CUDA OOM.
  validateProdEnv(
    {
      NODUS_DESKTOP_DIR: '/srv/nodus/desktop',
      COMPOSE_PROFILES: 'office,ai-search,ai-stt',
      STT_DEVICE: 'cuda',
    },
    '/srv/nodus/.env',
    { warn },
  );
  assert.equal(warnings.length, 2);
  assert.match(warnings[1], /NVIDIA_VISIBLE_DEVICES=void/);
  assert.match(warnings[1], /CUDA OOM/);

  // 3. При STT_DEVICE=cpu или без профиля ai-stt предупреждений нет.
  validateProdEnv(
    {
      NODUS_DESKTOP_DIR: '/srv/nodus/desktop',
      COMPOSE_PROFILES: 'office,ai-search,ai-stt',
      STT_DEVICE: 'cpu',
    },
    '/srv/nodus/.env',
    { warn },
  );
  validateProdEnv(
    {
      NODUS_DESKTOP_DIR: '/srv/nodus/desktop',
      COMPOSE_PROFILES: 'office,ai-search',
      STT_DEVICE: 'cuda',
    },
    '/srv/nodus/.env',
    { warn },
  );
  assert.equal(warnings.length, 2);
});

test('verifyAiSearchModelsVolume: nodus_ai_models первый, fail-fast при отсутствии тома и fallback через docker run', () => {
  const inspected = [];
  // 1. При отсутствии обоих томов падает fail-fast.
  assert.throws(
    () =>
      verifyAiSearchModelsVolume({ COMPOSE_PROJECT_NAME: 'nodus' }, '/srv/nodus', {
        probeImageRef: 'ghcr.io/passat-project/nodus-api:1.0.0',
        exec: (_bin, args) => {
          inspected.push(args.join(' '));
          throw new Error('no such volume');
        },
      }),
    /Docker-том моделей не найден/,
  );
  // Имя `nodus_ai_models` проверяется строго ПЕРВЫМ.
  assert.equal(inspected[0], 'volume inspect nodus_ai_models');
  assert.equal(inspected[1], 'volume inspect nodus_nodus_ai_models');

  // 2. Non-root Linux (mountpoint недоступен) → fallback через `docker run --rm --user 0:0 --entrypoint "" ... sh -c ... _ embed rerank`.
  const dockerCalls = [];
  verifyAiSearchModelsVolume({ COMPOSE_PROJECT_NAME: 'nodus' }, '/srv/nodus', {
    probeImageRef: 'ghcr.io/passat-project/nodus-api:1.0.0',
    fsExists: () => false,
    exec: (_bin, args) => {
      dockerCalls.push(args);
      if (args[0] === 'volume' && args[1] === 'inspect' && args[2] === 'nodus_ai_models') {
        return '';
      }
      if (args[0] === 'volume' && args[1] === 'inspect' && args[2] === '-f') {
        return '/var/lib/docker/volumes/nodus_ai_models/_data';
      }
      if (args[0] === 'run') {
        // Оба файла присутствуют и имеют size > 0 → stdout пуст.
        return '';
      }
      throw new Error(`unexpected: ${args.join(' ')}`);
    },
  });
  const runCall = dockerCalls.find((args) => args[0] === 'run');
  assert.deepEqual(runCall, [
    'run',
    '--rm',
    '--user',
    '0:0',
    '--entrypoint',
    '',
    '-v',
    'nodus_ai_models:/models:ro',
    'ghcr.io/passat-project/nodus-api:1.0.0',
    'sh',
    '-c',
    'for f in "$@"; do [ -f "/models/$f" ] && [ -s "/models/$f" ] || echo "$f"; done',
    '_',
    'Qwen3-Embedding-4B-Q4_K_M.gguf',
    'bge-reranker-v2-m3-Q8_0.gguf',
  ]);

  // 3. При отсутствии или пустом размере GGUF-файла в выводе docker run падает с понятной ошибкой.
  assert.throws(
    () =>
      verifyAiSearchModelsVolume({ COMPOSE_PROJECT_NAME: 'nodus' }, '/srv/nodus', {
        probeImageRef: 'ghcr.io/passat-project/nodus-api:1.0.0',
        fsExists: () => false,
        exec: (_bin, args) => {
          if (args[0] === 'run') return 'bge-reranker-v2-m3-Q8_0.gguf\n';
          return '/var/lib/docker/volumes/nodus_ai_models/_data';
        },
      }),
    /отсутствуют или пусты GGUF-файлы: bge-reranker-v2-m3-Q8_0\.gguf/,
  );

  // 4. Хостовая ветка (mountpoint доступен): проверяет isFile() && size > 0 для обоих файлов.
  const hostExec = (_bin, args) => {
    if (args[0] === 'volume' && args[1] === 'inspect' && args[2] === '-f') {
      return '/var/lib/docker/volumes/nodus_ai_models/_data';
    }
    return '';
  };
  verifyAiSearchModelsVolume({ COMPOSE_PROJECT_NAME: 'nodus' }, '/srv/nodus', {
    fsExists: () => true,
    fsStat: () => ({ isFile: () => true, size: 1024 }),
    exec: hostExec,
  });
  assert.throws(
    () =>
      verifyAiSearchModelsVolume({ COMPOSE_PROJECT_NAME: 'nodus' }, '/srv/nodus', {
        fsExists: () => true,
        fsStat: (filePath) =>
          String(filePath).includes('bge-reranker')
            ? { isFile: () => true, size: 0 }
            : { isFile: () => true, size: 1024 },
        exec: hostExec,
      }),
    /отсутствуют или пусты GGUF-файлы: bge-reranker-v2-m3-Q8_0\.gguf/,
  );

  // 5. EACCES / EPERM при statSync хостового mountpoint не считается отсутствием файла — fallback в docker run.
  for (const code of ['EACCES', 'EPERM']) {
    const fallbackCalls = [];
    verifyAiSearchModelsVolume({ COMPOSE_PROJECT_NAME: 'nodus' }, '/srv/nodus', {
      probeImageRef: 'ghcr.io/passat-project/nodus-api:1.0.0',
      fsExists: () => true,
      fsStat: () => {
        const err = new Error(`permission denied (${code})`);
        err.code = code;
        throw err;
      },
      exec: (_bin, args) => {
        fallbackCalls.push(args);
        if (args[0] === 'volume' && args[1] === 'inspect' && args[2] === '-f') {
          return '/var/lib/docker/volumes/nodus_ai_models/_data';
        }
        if (args[0] === 'run') return '';
        return '';
      },
    });
    assert.ok(
      fallbackCalls.some((args) => args[0] === 'run' && args.includes('0:0')),
      `при ${code} обязан сработать fallback через docker run --user 0:0`,
    );
  }

  // 6. Если и docker run недоступен — логирует явный warn и не валит выкатку.
  const warnings = [];
  verifyAiSearchModelsVolume({ COMPOSE_PROJECT_NAME: 'nodus' }, '/srv/nodus', {
    probeImageRef: 'ghcr.io/passat-project/nodus-api:1.0.0',
    fsExists: () => false,
    warn: (msg) => warnings.push(msg),
    exec: (_bin, args) => {
      if (args[0] === 'run') throw new Error('docker run denied');
      return '/var/lib/docker/volumes/nodus_ai_models/_data';
    },
  });
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /docker run/);
});

test('buildPullCommands разделяет явный pull --policy always для своих образов и --policy missing для сторонних/локальных (#1269)', () => {
  const services = resolveDeployServices(['office', 'caddy', 'ai-ocr']);
  assert.deepEqual(buildPullCommands(services), [
    ['pull', '--policy', 'always', 'web', 'api', 'gateway', 'postgres', 'ocr'],
    ['pull', '--policy', 'missing'],
  ]);
  assert.deepEqual(buildPullCommands(services, { current: true }), [
    ['pull', '--policy', 'missing'],
  ]);
});

test('resolveHealthContainers и hasComposeService фильтруют отсутствующие на старом теге сервисы (#1269)', () => {
  const legacyCompose = [
    'services:',
    '  api:',
    '    healthcheck:',
    '      test: ["CMD", "wget", "-qO-", "http://127.0.0.1:3001/api/v1/health"]',
    '  gotenberg:',
    '    image: gotenberg/gotenberg:8',
    '  caddy:',
    '    image: caddy:2.10-alpine',
    'volumes:',
    '  embed:',
  ].join('\n');
  assert.deepEqual(
    resolveHealthContainers(['office', 'caddy', 'ai-ocr', 'ai-stt', 'ai-search'], {
      composeBaseText: legacyCompose,
    }),
    ['nodus_postgres', 'nodus_redis', 'nodus_minio', 'nodus_web', 'nodus_api', 'nodus_gateway'],
  );
  assert.equal(hasComposeService(legacyCompose, 'caddy'), true);
  assert.equal(hasComposeService(legacyCompose, 'embed'), false);
  assert.equal(hasComposeService(legacyCompose, 'rerank'), false);

  const partialAiCompose = [
    'services:',
    '  gotenberg:',
    '    healthcheck:',
    '      test: ["CMD", "curl", "-sf", "http://127.0.0.1:3000/health"]',
    '  caddy:',
    '    healthcheck:',
    '      test: ["CMD", "wget", "-q", "--spider", "http://127.0.0.1:2019/config/"]',
    '  ocr:',
    '    healthcheck:',
    '      test: ["CMD", "python3", "-c", "pass"]',
    '  embed:',
    '    healthcheck:',
    '      test: ["CMD", "curl", "-sf", "http://127.0.0.1:8081/health"]',
    '  rerank:',
    '    image: llama',
  ].join('\n');
  assert.deepEqual(
    resolveHealthContainers(['office', 'caddy', 'ai-ocr', 'ai-stt', 'ai-search'], {
      composeBaseText: partialAiCompose,
    }),
    [
      'nodus_postgres',
      'nodus_redis',
      'nodus_minio',
      'nodus_gotenberg',
      'nodus_web',
      'nodus_api',
      'nodus_gateway',
      'nodus_caddy',
      'nodus_ocr',
      'nodus_embed',
    ],
  );
  assert.equal(hasComposeService(partialAiCompose, 'embed'), true);
  assert.equal(hasComposeService(partialAiCompose, 'rerank'), true);
});

test('buildSmokeArgs учитывает CLI-флаг, NODUS_PUBLIC_URL, NODUS_API_PORT и --allow-no-desktop', () => {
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
      '--api',
      'http://127.0.0.1:3001',
      '--allow-no-desktop',
    ],
  );
  assert.deepEqual(
    buildSmokeArgs({
      smokePath: '/srv/nodus/kit/v1.0.0/prod-smoke.mjs',
      smokeBase: 'https://test.nodus.by',
      envPublicUrl: 'https://nodus.example.by',
      envApiPort: '3011',
    }),
    [
      '/srv/nodus/kit/v1.0.0/prod-smoke.mjs',
      '--base',
      'https://test.nodus.by',
      '--api',
      'http://127.0.0.1:3011',
    ],
  );
});
