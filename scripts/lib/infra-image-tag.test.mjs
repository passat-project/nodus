import assert from 'node:assert/strict';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import { computeInfraImageTag } from './infra-image-tag.mjs';

const repoDir = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

test('computeInfraImageTag: git-tree тег стабилен и различает postgres/ocr (#1324)', () => {
  const postgres = computeInfraImageTag({ repoDir, treeish: 'HEAD', dir: 'infra/postgres' });
  const ocr = computeInfraImageTag({ repoDir, treeish: 'HEAD', dir: 'infra/ocr' });
  assert.match(postgres, /^infra-[0-9a-f]{16}$/);
  assert.match(ocr, /^infra-[0-9a-f]{16}$/);
  assert.equal(computeInfraImageTag({ repoDir, treeish: 'HEAD', dir: 'infra/postgres' }), postgres);
  assert.notEqual(postgres, ocr);
});

test('computeInfraImageTag: недопустимый каталог отвергается (#1324)', () => {
  assert.throws(
    () => computeInfraImageTag({ repoDir, treeish: 'HEAD', dir: 'infra/../apps' }),
    /недопустимый каталог/,
  );
  assert.throws(
    () => computeInfraImageTag({ repoDir, treeish: 'HEAD', dir: 'infra/missing' }),
    /недопустимый каталог/,
  );
});
