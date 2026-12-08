import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  composeServiceUsesVar,
  resolveDeployServices,
  resolveServiceRefs,
} from './prod-deploy.mjs';
import {
  resolveInfraTags,
  restoreEnv,
  verifyImages,
  writeDeployEnv,
} from './prod-deploy-runtime.mjs';

const repoDir = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

test('resolveDeployServices: новый compose тегирует infra content-hash, старый — версией (#1324)', () => {
  const newCompose = [
    'services:',
    '  postgres:',
    '    image: ghcr.io/passat-project/nodus-postgres:${NODUS_POSTGRES_TAG:?tag}',
    '  ocr:',
    '    image: ghcr.io/passat-project/nodus-ocr:${NODUS_OCR_TAG:?tag}',
  ].join('\n');
  const services = resolveDeployServices(['office', 'ai-ocr'], newCompose);
  assert.equal(services.find((s) => s.image === 'postgres').tagVar, 'NODUS_POSTGRES_TAG');
  assert.equal(services.find((s) => s.image === 'ocr').tagVar, 'NODUS_OCR_TAG');

  const legacy = resolveDeployServices(
    ['office', 'ai-ocr'],
    'image: ghcr.io/passat-project/nodus-postgres:${NODUS_VERSION}',
  );
  assert.equal(legacy.find((s) => s.image === 'postgres').tagVar, null);
});

test('resolveServiceRefs: infra — content-hash, портал и старый kit — версия (#1324)', () => {
  const services = resolveDeployServices(
    ['office', 'ai-ocr'],
    [
      'services:',
      '  postgres:',
      '    image: ghcr.io/passat-project/nodus-postgres:${NODUS_POSTGRES_TAG:?tag}',
      '  ocr:',
      '    image: ghcr.io/passat-project/nodus-ocr:${NODUS_OCR_TAG:?tag}',
    ].join('\n'),
  );
  const refs = Object.fromEntries(
    resolveServiceRefs({
      registry: 'ghcr.io/passat-project',
      target: '0.25.0',
      services,
      infraTags: {
        postgres: 'infra-aaaaaaaaaaaaaaaaaaaaaaaa',
        ocr: 'infra-bbbbbbbbbbbbbbbbbbbbbbbb',
      },
    }).map((service) => [service.image, service.ref]),
  );
  assert.equal(
    refs.postgres,
    'ghcr.io/passat-project/nodus-postgres:infra-aaaaaaaaaaaaaaaaaaaaaaaa',
  );
  assert.equal(refs.ocr, 'ghcr.io/passat-project/nodus-ocr:infra-bbbbbbbbbbbbbbbbbbbbbbbb');
  assert.equal(refs.web, 'ghcr.io/passat-project/nodus-web:0.25.0');
  assert.equal(refs.api, 'ghcr.io/passat-project/nodus-api:0.25.0');
  assert.equal(refs.gateway, 'ghcr.io/passat-project/nodus-gateway:0.25.0');
});

test('resolveInfraTags: обычная выкатка перезаписывает .env, --current сверяет (#1324)', () => {
  const tags = resolveInfraTags({
    repoDir,
    tag: 'HEAD',
    images: ['postgres', 'ocr'],
    env: {},
  });
  assert.match(tags.postgres, /^infra-[0-9a-f]{24}$/);
  assert.match(tags.ocr, /^infra-[0-9a-f]{24}$/);
  assert.notEqual(tags.postgres, tags.ocr);

  // Новая версия с изменившимся infra: старый тег в .env не блокирует выкатку.
  assert.deepEqual(
    resolveInfraTags({
      repoDir,
      tag: 'HEAD',
      images: ['postgres', 'ocr'],
      env: { NODUS_POSTGRES_TAG: 'infra-000000000000000000000000' },
    }),
    tags,
  );

  // --current: пустое значение = ещё не записано; расхождение — стоп.
  assert.deepEqual(
    resolveInfraTags({
      repoDir,
      tag: 'HEAD',
      images: ['postgres', 'ocr'],
      env: { NODUS_POSTGRES_TAG: '', NODUS_OCR_TAG: tags.ocr },
      current: true,
    }),
    tags,
  );
  assert.throws(
    () =>
      resolveInfraTags({
        repoDir,
        tag: 'HEAD',
        images: ['postgres'],
        env: { NODUS_POSTGRES_TAG: 'infra-000000000000000000000000' },
        current: true,
      }),
    /расходится с content-hash/,
  );
});

test('composeServiceUsesVar: переменная только в image своего сервиса (#1324)', () => {
  const old = [
    'services:',
    '  postgres:',
    '    image: ghcr.io/passat-project/nodus-postgres:${NODUS_VERSION}',
    '    # NODUS_POSTGRES_TAG в комментарии не считается',
  ].join('\n');
  assert.equal(composeServiceUsesVar(old, 'postgres', 'NODUS_POSTGRES_TAG'), false);

  const current = [
    'services:',
    '  postgres:',
    '    image: ghcr.io/passat-project/nodus-postgres:${NODUS_POSTGRES_TAG:?tag}',
    '  ocr:',
    '    image: ghcr.io/passat-project/nodus-ocr:${NODUS_VERSION}',
  ].join('\n');
  assert.equal(composeServiceUsesVar(current, 'postgres', 'NODUS_POSTGRES_TAG'), true);
  assert.equal(composeServiceUsesVar(current, 'ocr', 'NODUS_OCR_TAG'), false);
});

test('resolveServiceRefs: fail-fast при отсутствующем content-hash теге infra (#1324)', () => {
  const services = [
    {
      container: 'nodus_postgres',
      image: 'postgres',
      composeService: 'postgres',
      kind: 'infra',
      tagVar: 'NODUS_POSTGRES_TAG',
    },
  ];
  assert.throws(
    () =>
      resolveServiceRefs({
        registry: 'ghcr.io/passat-project',
        target: '0.25.0',
        services,
        infraTags: {},
      }),
    /NODUS_POSTGRES_TAG/,
  );
});

test('verifyImages: сверяет contentHash для infra и revision для портала (#1324)', () => {
  const services = [
    {
      image: 'api',
      tagVar: null,
      ref: 'ghcr.io/passat-project/nodus-api:0.25.0',
    },
    {
      image: 'postgres',
      tagVar: 'NODUS_POSTGRES_TAG',
      ref: 'ghcr.io/passat-project/nodus-postgres:infra-aaaaaaaaaaaaaaaaaaaaaaaa',
    },
  ];
  const labels = {
    'ghcr.io/passat-project/nodus-api:0.25.0|org.opencontainers.image.revision': 'deadbeef',
    'ghcr.io/passat-project/nodus-postgres:infra-aaaaaaaaaaaaaaaaaaaaaaaa|org.nodus.infra.contentHash':
      'infra-aaaaaaaaaaaaaaaaaaaaaaaa',
  };
  const readLabel = (ref, key) => labels[`${ref}|${key}`] ?? '';

  verifyImages({
    tag: 'v0.25.0',
    commit: 'deadbeef',
    services,
    infraTags: { postgres: 'infra-aaaaaaaaaaaaaaaaaaaaaaaa' },
    readLabel,
  });

  assert.throws(
    () =>
      verifyImages({
        tag: 'v0.25.0',
        commit: 'deadbeef',
        services,
        infraTags: { postgres: 'infra-bbbbbbbbbbbbbbbbbbbbbbbb' },
        readLabel,
      }),
    /content-hash каталога infra\/postgres/,
  );

  assert.throws(
    () =>
      verifyImages({
        tag: 'v0.25.0',
        commit: 'other-sha',
        services,
        infraTags: { postgres: 'infra-aaaaaaaaaaaaaaaaaaaaaaaa' },
        readLabel,
      }),
    /образы и kit разошлись/,
  );
});

test('writeDeployEnv и restoreEnv: атомарная запись и побайтовый откат .env (#1324)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'nodus-env-test-'));
  try {
    const envPath = join(dir, '.env');
    const original = 'NODUS_VERSION=0.25.0\nPOSTGRES_DB=nodus\n';
    writeFileSync(envPath, original);

    writeDeployEnv(envPath, original, {
      NODUS_VERSION: '0.26.0',
      NODUS_POSTGRES_TAG: 'infra-aaaaaaaaaaaaaaaaaaaaaaaa',
    });
    const updated = readFileSync(envPath, 'utf8');
    assert.match(updated, /NODUS_VERSION=0.26.0/);
    assert.match(updated, /NODUS_POSTGRES_TAG=infra-aaaaaaaaaaaaaaaaaaaaaaaa/);

    restoreEnv(envPath, original);
    assert.equal(readFileSync(envPath, 'utf8'), original);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
