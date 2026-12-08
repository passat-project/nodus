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

test('computeInfraImageTag: правка README/тестов не меняет тег, правка Dockerfile/кода меняет, флаг в treeish отвергается (#1324)', () => {
  assert.throws(
    () => computeInfraImageTag({ repoDir, treeish: '--help', dir: 'infra/postgres' }),
    /недопустимый treeish/,
  );

  const dir = mkdtempSync(join(tmpdir(), 'nodus-infra-ignore-'));
  try {
    mkdirSync(join(dir, 'infra', 'postgres'), { recursive: true });
    mkdirSync(join(dir, 'infra', 'ocr'), { recursive: true });
    writeFileSync(join(dir, 'infra', 'postgres', 'Dockerfile'), 'FROM postgres:18-alpine\n');
    writeFileSync(join(dir, 'infra', 'postgres', 'README.md'), 'v1\n');
    writeFileSync(join(dir, 'infra', 'ocr', 'Dockerfile'), 'FROM python:3.12-slim\n');
    writeFileSync(join(dir, 'infra', 'ocr', 'app.py'), 'print(1)\n');
    writeFileSync(join(dir, 'infra', 'ocr', 'test_ocr_service.py'), 'assert True\n');

    const git = (...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim();
    const commit = (msg) => {
      git('add', '.');
      git(
        '-c',
        'user.email=test@nodus.local',
        '-c',
        'user.name=Nodus Test',
        'commit',
        '-q',
        '-m',
        msg,
      );
    };
    git('init', '-q');
    commit('init');

    const pgV1 = computeInfraImageTag({ repoDir: dir, treeish: 'HEAD', dir: 'infra/postgres' });
    const ocrV1 = computeInfraImageTag({ repoDir: dir, treeish: 'HEAD', dir: 'infra/ocr' });

    // Правка README и unit-теста не должна менять content-hash образов.
    writeFileSync(join(dir, 'infra', 'postgres', 'README.md'), 'v2 updated docs\n');
    writeFileSync(join(dir, 'infra', 'ocr', 'test_ocr_service.py'), 'assert 1 == 1\n');
    commit('docs and tests only');

    assert.equal(
      computeInfraImageTag({ repoDir: dir, treeish: 'HEAD', dir: 'infra/postgres' }),
      pgV1,
    );
    assert.equal(computeInfraImageTag({ repoDir: dir, treeish: 'HEAD', dir: 'infra/ocr' }), ocrV1);

    // Правка Dockerfile / app.py меняет тег.
    writeFileSync(
      join(dir, 'infra', 'postgres', 'Dockerfile'),
      'FROM postgres:18-alpine\nRUN true\n',
    );
    writeFileSync(join(dir, 'infra', 'ocr', 'app.py'), 'print(2)\n');
    commit('runtime change');

    assert.notEqual(
      computeInfraImageTag({ repoDir: dir, treeish: 'HEAD', dir: 'infra/postgres' }),
      pgV1,
    );
    assert.notEqual(
      computeInfraImageTag({ repoDir: dir, treeish: 'HEAD', dir: 'infra/ocr' }),
      ocrV1,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
