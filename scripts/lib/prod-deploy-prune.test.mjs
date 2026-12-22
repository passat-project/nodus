import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildProtectedImageRefs,
  isVersionAtLeast,
  pruneOldNodusImages,
  selectObsoleteNodusImages,
} from './prod-deploy-prune.mjs';

const REGISTRY = 'ghcr.io/passat-project';

test('isVersionAtLeast корректно сравнивает semver X.Y.Z (#1777)', () => {
  assert.equal(isVersionAtLeast('0.35.0', '0.34.10'), true);
  assert.equal(isVersionAtLeast('0.34.10', '0.34.10'), true);
  assert.equal(isVersionAtLeast('1.0.0', '0.99.99'), true);
  assert.equal(isVersionAtLeast('0.34.9', '0.34.10'), false);
  assert.equal(isVersionAtLeast('0.30.0', '0.31.0'), false);
});

test('buildProtectedImageRefs сохраняет текущий деплой и предыдущую версию для отката (#1777)', () => {
  const refs = buildProtectedImageRefs({
    registry: `${REGISTRY}/`,
    deployServices: [
      { ref: `${REGISTRY}/nodus-api:0.31.0` },
      { ref: `${REGISTRY}/nodus-ocr:infra-new` },
    ],
    previous: '0.30.0',
    env: { NODUS_POSTGRES_TAG: 'infra-pg-prev', NODUS_OCR_TAG: 'infra-ocr-prev' },
  });

  assert.deepEqual(refs, [
    `${REGISTRY}/nodus-api:0.31.0`,
    `${REGISTRY}/nodus-ocr:infra-new`,
    `${REGISTRY}/nodus-web:0.30.0`,
    `${REGISTRY}/nodus-api:0.30.0`,
    `${REGISTRY}/nodus-gateway:0.30.0`,
    `${REGISTRY}/nodus-postgres:infra-pg-prev`,
    `${REGISTRY}/nodus-ocr:infra-ocr-prev`,
  ]);
});

test('selectObsoleteNodusImages оставляет текущую и 2 последние прошлые версии каждого репозитория (#1777)', () => {
  const images = [
    { repo: `${REGISTRY}/nodus-api`, tag: '0.35.0', createdMs: 5000 },
    { repo: `${REGISTRY}/nodus-api`, tag: '0.34.1', createdMs: 4000 },
    { repo: `${REGISTRY}/nodus-api`, tag: '0.34.0', createdMs: 3000 },
    { repo: `${REGISTRY}/nodus-api`, tag: '0.33.0', createdMs: 2000 },
    { repo: `${REGISTRY}/nodus-api`, tag: '0.32.0', createdMs: 1000 },
    { repo: `${REGISTRY}/nodus-web`, tag: '0.35.0', createdMs: 5000 },
    { repo: `${REGISTRY}/nodus-web`, tag: '0.34.1', createdMs: 4000 },
    { repo: `${REGISTRY}/nodus-web`, tag: '0.34.0', createdMs: 3000 },
    { repo: `${REGISTRY}/nodus-web`, tag: '0.33.0', createdMs: 2000 },
    { repo: `${REGISTRY}/nodus-ocr`, tag: 'infra-new', createdMs: 4000 },
    { repo: `${REGISTRY}/nodus-ocr`, tag: 'infra-old', createdMs: 1000 },
    // Сторонние образы и чужой registry никогда не попадают в список удаления.
    { repo: 'onlyoffice/documentserver', tag: '9.4.0.1', createdMs: 100 },
    { repo: 'onlyoffice/documentserver', tag: '10.0.0.1', createdMs: 200 },
    { repo: 'onlyoffice/documentserver', tag: '10.0.0.2', createdMs: 300 },
    { repo: 'onlyoffice/documentserver', tag: '10.0.0.3', createdMs: 400 },
    { repo: 'ghcr.io/other-org/nodus-api', tag: '0.1.0', createdMs: 100 },
    { repo: 'ghcr.io/other-org/nodus-api', tag: '0.2.0', createdMs: 200 },
    { repo: 'ghcr.io/other-org/nodus-api', tag: '0.3.0', createdMs: 300 },
    { repo: 'ghcr.io/other-org/nodus-api', tag: '0.4.0', createdMs: 400 },
    // <none> и невалидные даты безопасно пропускаются.
    { repo: `${REGISTRY}/nodus-api`, tag: '<none>', createdMs: 50 },
    { repo: `${REGISTRY}/nodus-api`, tag: '0.31.0', createdMs: Number.NaN },
  ];

  const obsolete = selectObsoleteNodusImages({
    images,
    registry: `${REGISTRY}/`,
    activeRefs: [`${REGISTRY}/nodus-api:0.35.0`, `${REGISTRY}/nodus-web:0.35.0`],
  });

  assert.deepEqual(obsolete, [
    `${REGISTRY}/nodus-api:0.33.0`,
    `${REGISTRY}/nodus-api:0.32.0`,
    `${REGISTRY}/nodus-web:0.33.0`,
  ]);
});

test('selectObsoleteNodusImages защищает previous после переката с отката (activeRefs)', () => {
  const images = [
    { repo: `${REGISTRY}/nodus-api`, tag: '0.35.0', createdMs: 5000 },
    { repo: `${REGISTRY}/nodus-api`, tag: '0.34.1', createdMs: 4000 },
    { repo: `${REGISTRY}/nodus-api`, tag: '0.34.0', createdMs: 3000 },
    { repo: `${REGISTRY}/nodus-api`, tag: '0.31.0', createdMs: 2000 },
    { repo: `${REGISTRY}/nodus-api`, tag: '0.30.0', createdMs: 1000 },
  ];

  const obsolete = selectObsoleteNodusImages({
    images,
    registry: REGISTRY,
    activeRefs: [`${REGISTRY}/nodus-api:0.31.0`, `${REGISTRY}/nodus-api:0.30.0`],
  });

  // Обе защищённые ссылки (0.31.0 и 0.30.0) сохраняются + самая свежая 0.35.0; удаляются 0.34.1 и 0.34.0.
  assert.deepEqual(obsolete, [`${REGISTRY}/nodus-api:0.34.1`, `${REGISTRY}/nodus-api:0.34.0`]);
});

test('pruneOldNodusImages удаляет старые образы, логирует итог и дедуплицирует кандидатов', () => {
  const calls = [];
  const logs = [];
  const warnings = [];
  const fakeExec = (bin, args) => {
    calls.push([bin, ...args]);
    if (args[0] === 'images') {
      return [
        `${REGISTRY}/nodus-api\t0.35.0\tid5`,
        `${REGISTRY}/nodus-api\t0.35.0\tid5`,
        `${REGISTRY}/nodus-api\t0.34.1\tid4`,
        `${REGISTRY}/nodus-api\t0.34.0\tid3`,
        `${REGISTRY}/nodus-api\t0.33.0\tid2`,
        `redis\t8-alpine\tidr`,
      ].join('\n');
    }
    if (args[0] === 'image' && args[1] === 'inspect') {
      assert.equal(args[3], '{{.Created}}');
      assert.equal(args.length, 8);
      return [
        '2026-12-22T18:00:00Z',
        '2026-12-21T18:00:00Z',
        '2026-12-20T18:00:00Z',
        '2026-12-19T18:00:00Z',
      ].join('\n');
    }
    if (args[0] === 'image' && args[1] === 'rm') return '';
    throw new Error(`unexpected: ${args.join(' ')}`);
  };

  const result = pruneOldNodusImages({
    registry: REGISTRY,
    activeRefs: [`${REGISTRY}/nodus-api:0.35.0`],
    exec: fakeExec,
    log: { log: (m) => logs.push(m), warn: (m) => warnings.push(m) },
  });

  assert.deepEqual(result.removed, [`${REGISTRY}/nodus-api:0.33.0`]);
  assert.deepEqual(result.failed, []);
  assert.deepEqual(calls[2], ['docker', 'image', 'rm', `${REGISTRY}/nodus-api:0.33.0`]);
  assert.equal(logs.length, 1);
  assert.equal(warnings.length, 0);
});

test('pruneOldNodusImages мягко обрабатывает ошибки docker images, inspect и image rm', () => {
  const warnings = [];
  const log = { log: () => {}, warn: (m) => warnings.push(m) };

  const errImages = pruneOldNodusImages({
    registry: REGISTRY,
    exec: () => {
      throw new Error('docker daemon unavailable');
    },
    log,
  });
  assert.deepEqual(errImages, { removed: [], failed: [] });

  const errInspect = pruneOldNodusImages({
    registry: REGISTRY,
    exec: (_bin, args) => {
      if (args[0] === 'images') return `${REGISTRY}/nodus-api\t0.35.0\tid5`;
      throw new Error('inspect failed');
    },
    log,
  });
  assert.deepEqual(errInspect, { removed: [], failed: [] });

  const errRm = pruneOldNodusImages({
    registry: REGISTRY,
    exec: (_bin, args) => {
      if (args[0] === 'images') {
        return [
          `${REGISTRY}/nodus-api\t0.35.0\tid5`,
          `${REGISTRY}/nodus-api\t0.34.1\tid4`,
          `${REGISTRY}/nodus-api\t0.34.0\tid3`,
          `${REGISTRY}/nodus-api\t0.33.0\tid2`,
        ].join('\n');
      }
      if (args[0] === 'image' && args[1] === 'inspect') {
        return [
          '2026-12-22T18:00:00Z',
          '2026-12-21T18:00:00Z',
          '2026-12-20T18:00:00Z',
          '2026-12-19T18:00:00Z',
        ].join('\n');
      }
      throw new Error('image is in use');
    },
    log,
  });
  assert.deepEqual(errRm, { removed: [], failed: [`${REGISTRY}/nodus-api:0.33.0`] });
  assert.equal(warnings.length, 3);
});
