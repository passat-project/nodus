import assert from 'node:assert/strict';
import { dirname, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { resolveDeployServices, resolveServiceRefs } from './prod-deploy.mjs';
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
    'nodus-postgres:${NODUS_POSTGRES_TAG}\nnodus-ocr:${NODUS_OCR_TAG}',
  );
  const refs = Object.fromEntries(
    resolveServiceRefs({
      registry: 'ghcr.io/passat-project',
      target: '0.25.0',
      services,
      infraTags: { postgres: 'infra-aaaaaaaaaaaaaaaa', ocr: 'infra-bbbbbbbbbbbbbbbb' },
    }).map((service) => [service.image, service.ref]),
  );
  assert.equal(refs.postgres, 'ghcr.io/passat-project/nodus-postgres:infra-aaaaaaaaaaaaaaaa');
  assert.equal(refs.ocr, 'ghcr.io/passat-project/nodus-ocr:infra-bbbbbbbbbbbbbbbb');
  assert.equal(refs.web, 'ghcr.io/passat-project/nodus-web:0.25.0');
  assert.equal(refs.api, 'ghcr.io/passat-project/nodus-api:0.25.0');
  assert.equal(refs.gateway, 'ghcr.io/passat-project/nodus-gateway:0.25.0');
});

test('resolveInfraTags: оба infra-образа считаются из тега, --current берёт .env (#1324)', () => {
  const tags = resolveInfraTags({
    repoDir,
    tag: 'HEAD',
    images: ['postgres', 'ocr'],
    env: {},
    current: false,
  });
  assert.match(tags.postgres, /^infra-[0-9a-f]{16}$/);
  assert.match(tags.ocr, /^infra-[0-9a-f]{16}$/);
  assert.notEqual(tags.postgres, tags.ocr);

  assert.deepEqual(
    resolveInfraTags({
      repoDir,
      tag: 'HEAD',
      images: ['postgres', 'ocr'],
      env: {
        NODUS_POSTGRES_TAG: 'infra-aaaaaaaaaaaaaaaa',
        NODUS_OCR_TAG: 'infra-bbbbbbbbbbbbbbbb',
      },
      current: true,
    }),
    { postgres: 'infra-aaaaaaaaaaaaaaaa', ocr: 'infra-bbbbbbbbbbbbbbbb' },
  );
  assert.throws(
    () =>
      resolveInfraTags({
        repoDir,
        tag: 'HEAD',
        images: ['postgres'],
        env: {},
        current: true,
      }),
    /NODUS_POSTGRES_TAG/,
  );
});
