import assert from 'node:assert/strict';
import test from 'node:test';

import { pruneOldNodusImages, selectObsoleteNodusImages } from './prod-deploy-prune.mjs';

const REGISTRY = 'ghcr.io/passat-project';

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

test('selectObsoleteNodusImages защищает старую версию при откате (activeRefs)', () => {
  const images = [
    { repo: `${REGISTRY}/nodus-api`, tag: '0.35.0', createdMs: 5000 },
    { repo: `${REGISTRY}/nodus-api`, tag: '0.34.1', createdMs: 4000 },
    { repo: `${REGISTRY}/nodus-api`, tag: '0.34.0', createdMs: 3000 },
    { repo: `${REGISTRY}/nodus-api`, tag: '0.30.0', createdMs: 1000 },
  ];

  const obsolete = selectObsoleteNodusImages({
    images,
    registry: REGISTRY,
    activeRefs: [`${REGISTRY}/nodus-api:0.30.0`],
  });

  // 0.30.0 защищена как активная; остаются 0.35.0 и 0.34.1 (всего 3); удаляется 0.34.0.
  assert.deepEqual(obsolete, [`${REGISTRY}/nodus-api:0.34.0`]);
});

test('pruneOldNodusImages вызывает docker image rm без -f и не падает при ошибке удаления', () => {
  const calls = [];
  const logs = [];
  const warnings = [];
  const fakeExec = (bin, args) => {
    calls.push([bin, ...args]);
    if (args[0] === 'images') {
      return [
        `${REGISTRY}/nodus-api\t0.35.0\tid5`,
        `${REGISTRY}/nodus-api\t0.34.1\tid4`,
        `${REGISTRY}/nodus-api\t0.34.0\tid3`,
        `${REGISTRY}/nodus-api\t0.33.0\tid2`,
        `redis\t8-alpine\tidr`,
      ].join('\n');
    }
    if (args[0] === 'image' && args[1] === 'inspect') {
      return [
        `${REGISTRY}/nodus-api:0.35.0\t2026-12-22T18:00:00Z`,
        `${REGISTRY}/nodus-api:0.34.1\t2026-12-21T18:00:00Z`,
        `${REGISTRY}/nodus-api:0.34.0\t2026-12-20T18:00:00Z`,
        `${REGISTRY}/nodus-api:0.33.0\t2026-12-19T18:00:00Z`,
      ].join('\n');
    }
    if (args[0] === 'image' && args[1] === 'rm') {
      throw new Error('image is being used by running container');
    }
    throw new Error(`unexpected: ${args.join(' ')}`);
  };

  const result = pruneOldNodusImages({
    registry: REGISTRY,
    activeRefs: [`${REGISTRY}/nodus-api:0.35.0`],
    exec: fakeExec,
    log: { log: (m) => logs.push(m), warn: (m) => warnings.push(m) },
  });

  assert.deepEqual(result.removed, []);
  assert.deepEqual(result.failed, [`${REGISTRY}/nodus-api:0.33.0`]);
  assert.deepEqual(calls[2], ['docker', 'image', 'rm', `${REGISTRY}/nodus-api:0.33.0`]);
  assert.equal(warnings.length, 1);
  assert.equal(logs.length, 0);
});
