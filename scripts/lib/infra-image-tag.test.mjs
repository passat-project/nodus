import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { computeInfraImageTag } from './infra-image-tag.mjs';

const repoDir = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

test('computeInfraImageTag: git-tree тег стабилен и различает postgres/ocr (#1324)', () => {
  const postgres = computeInfraImageTag({ repoDir, treeish: 'HEAD', dir: 'infra/postgres' });
  const ocr = computeInfraImageTag({ repoDir, treeish: 'HEAD', dir: 'infra/ocr' });
  assert.match(postgres, /^infra-[0-9a-f]{24}$/);
  assert.match(ocr, /^infra-[0-9a-f]{24}$/);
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

test('computeInfraImageTag: blob вместо tree отвергается (#1324)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'nodus-infra-tag-'));
  try {
    mkdirSync(join(dir, 'infra'));
    writeFileSync(join(dir, 'infra', 'postgres'), 'not a directory\n');
    const git = (...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim();
    git('init', '-q');
    git('add', '.');
    git(
      '-c',
      'user.email=test@nodus.local',
      '-c',
      'user.name=Nodus Test',
      'commit',
      '-q',
      '-m',
      'blob',
    );
    assert.throws(
      () => computeInfraImageTag({ repoDir: dir, treeish: 'HEAD', dir: 'infra/postgres' }),
      /не tree-объект/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
