import assert from 'node:assert/strict';
import test from 'node:test';

import {
  defaultSlugForRoot,
  replaceDatabaseName,
  resolveLiveStackInstance,
} from './live-stack-instance.mjs';

const env = {};

test('основное дерево сохраняет канонический контур', () => {
  assert.equal(defaultSlugForRoot('D:/Project/AI/nodus'), 'main');
  assert.deepEqual(resolveLiveStackInstance({ root: 'D:/Project/AI/nodus', argv: [], env }), {
    slug: 'main',
    slot: 0,
    database: 'nodus_night',
    redisDb: 1,
    ports: { api: 3011, gateway: 3012, web: 4173 },
    isDefault: true,
    explicit: false,
  });
});

test('worktree nodus-1049 получает стабильные отдельные БД, Redis и порты', () => {
  const one = resolveLiveStackInstance({ root: 'D:/Project/AI/nodus-1049', argv: [], env });
  const two = resolveLiveStackInstance({ root: 'D:/Project/AI/nodus-1049', argv: [], env });
  assert.equal(one.slug, '1049');
  assert.equal(one.database, 'nodus_night_1049');
  assert.equal(one.isDefault, false);
  assert.ok(one.slot >= 1 && one.slot <= 8);
  assert.notEqual(one.ports.web, 4173);
  assert.equal(one.ports.api + 1, one.ports.gateway);
  assert.equal(one.redisDb, 1 + one.slot);
  assert.deepEqual(one, two);
});

test('явный instance и slot переопределяют авто-разрешение', () => {
  const instance = resolveLiveStackInstance({
    root: 'D:/Project/AI/nodus-1049',
    argv: ['--instance', 'demo-long', '--slot', '7'],
    env,
  });
  assert.equal(instance.slug, 'demo-long');
  assert.equal(instance.database, 'nodus_night_demo_long');
  assert.equal(instance.slot, 7);
  assert.deepEqual(instance.ports, { api: 3081, gateway: 3082, web: 4243 });
  assert.equal(instance.redisDb, 8);
});

test('env LIVE_STACK_INSTANCE работает как явный override', () => {
  const instance = resolveLiveStackInstance({
    root: 'D:/Project/AI/nodus-1049',
    argv: [],
    env: { LIVE_STACK_INSTANCE: 'hotfix' },
  });
  assert.equal(instance.slug, 'hotfix');
  assert.equal(instance.database, 'nodus_night_hotfix');
});

test('некорректные instance и slot отклоняются громко', () => {
  assert.throws(
    () => resolveLiveStackInstance({ root: 'x', argv: ['--instance', '!!!'], env }),
    /instance/,
  );
  assert.throws(
    () => resolveLiveStackInstance({ root: 'x', argv: ['--instance', 'demo', '--slot', '9'], env }),
    /slot/,
  );
});

test('replaceDatabaseName меняет только pathname и сохраняет query', () => {
  const url = replaceDatabaseName(
    'postgres://u:p@127.0.0.1:5432/nodus?schema=public',
    'nodus_night_1049',
  );
  assert.equal(url, 'postgres://u:p@127.0.0.1:5432/nodus_night_1049?schema=public');
});
