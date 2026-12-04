import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  buildProfileMatrix,
  buildSyntheticComposeEnv,
  extractComposeSpecs,
  isOwnReleaseImage,
  serializeEnvFile,
  validateDockerfilesExist,
} from './check-compose.mjs';

describe('check-compose (#1245)', () => {
  it('корректно отличает собственные образы Nodus от сторонних', () => {
    assert.equal(isOwnReleaseImage('ghcr.io/passat-project/nodus-api:0.23.1'), true);
    assert.equal(isOwnReleaseImage('ghcr.io/passat-project/nodus-web:0.0.0-ci'), true);
    assert.equal(isOwnReleaseImage('ghcr.io/passat-project/nodus-gateway:0.23.1'), true);
    assert.equal(isOwnReleaseImage('ghcr.io/passat-project/nodus-ocr:0.24.0'), true);
    assert.equal(isOwnReleaseImage('postgres:18-alpine'), false);
    assert.equal(
      isOwnReleaseImage(
        'vvpreo/up-and-run-stt:cuda12@sha256:f51c77fcd8be686d5645fd5c56d2f110739228e5a9180b1323313d239dcca80e',
      ),
      false,
    );
  });

  it('извлекает сторонние образы, профили и Dockerfile, отсекая собственные образы Nodus', () => {
    const validDigest =
      'vvpreo/up-and-run-stt:cuda12@sha256:f51c77fcd8be686d5645fd5c56d2f110739228e5a9180b1323313d239dcca80e';
    const specs = extractComposeSpecs({
      services: {
        api: {
          image: 'ghcr.io/passat-project/nodus-api:0.0.0-ci',
          build: { context: '/repo', dockerfile: 'apps/api/Dockerfile' },
        },
        postgres: { image: 'postgres:18-alpine' },
        stt: { image: validDigest, profiles: ['ai-stt'] },
        ocr: { image: 'ghcr.io/passat-project/nodus-ocr:0.0.0-ci', profiles: ['ai-ocr'] },
      },
    });

    assert.deepEqual(specs.errors, []);
    assert.deepEqual(specs.externalImages, ['postgres:18-alpine', validDigest]);
    assert.deepEqual(specs.profiles, ['ai-ocr', 'ai-stt']);
    assert.equal(specs.dockerfiles.length, 1);
    assert.ok(specs.dockerfiles[0].endsWith('Dockerfile'));
  });

  it('ловит битый формат sha256-digest в стороннем образе', () => {
    const specs = extractComposeSpecs({
      services: {
        stt: {
          image: 'vvpreo/up-and-run-stt:cuda12@sha256:short-broken-digest',
        },
      },
    });

    assert.equal(specs.errors.length, 1);
    assert.match(specs.errors[0], /некорректный формат digest/u);
    assert.deepEqual(specs.externalImages, []);
  });

  it('проверяет существование Dockerfile на диске', () => {
    const missing = validateDockerfilesExist(['/ok/Dockerfile', '/missing/Dockerfile'], (p) =>
      p.startsWith('/ok'),
    );
    assert.deepEqual(missing, ['/missing/Dockerfile']);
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
