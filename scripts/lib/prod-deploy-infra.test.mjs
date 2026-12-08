import assert from 'node:assert/strict';
import { dirname, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  composeServiceUsesVar,
  resolveDeployServices,
  resolveServiceRefs,
} from './prod-deploy.mjs';
import { resolveInfraTags } from './prod-deploy-runtime.mjs';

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
