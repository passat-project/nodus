import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

/**
 * CLI-слой `scripts/changed.mjs` (#1401) в изолированном временном
 * git-репозитории: пустой список целей → exit 0; format по изменённому и
 * untracked-файлу; ненулевой код ESLint пробрасывается; ошибки `--base`.
 */

const SCRIPT = fileURLToPath(new URL('./changed.mjs', import.meta.url));

function git(cwd, ...args) {
  return execFileSync('git', ['-c', 'core.quotepath=false', ...args], {
    cwd,
    encoding: 'utf8',
  });
}

function runChanged(cwd, ...args) {
  return spawnSync(process.execPath, [SCRIPT, ...args], { cwd, encoding: 'utf8' });
}

describe('scripts/changed.mjs — CLI (#1401)', () => {
  let repo;

  before(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'nodus-changed-cli-'));
    git(repo, 'init', '--quiet');
    git(repo, 'symbolic-ref', 'HEAD', 'refs/heads/main');
    git(repo, 'config', 'user.email', 'test@nodus.local');
    git(repo, 'config', 'user.name', 'Nodus Test');
    fs.writeFileSync(path.join(repo, 'data.json'), '{ "a": 1 }\n');
    git(repo, 'add', '-A');
    git(repo, 'commit', '-m', 'init', '--quiet');
  });

  after(() => {
    try {
      fs.rmSync(repo, { recursive: true, force: true, maxRetries: 5 });
    } catch {
      // Хвост временного каталога не должен валить прогон тестов.
    }
  });

  beforeEach(() => {
    git(repo, 'checkout', '--', '.');
    git(repo, 'clean', '-fd', '--quiet');
  });

  it('пустой список целей: format / lint / test → exit 0 и понятное сообщение', () => {
    const cases = [
      ['format', /изменённых файлов для Prettier нет/],
      ['lint', /изменённых JS\/TS-файлов нет/],
      ['test', /затронутых vitest-пакетов нет/],
    ];
    for (const [cmd, re] of cases) {
      const res = runChanged(repo, cmd);
      assert.equal(res.status, 0, `${cmd}: ${res.stderr}`);
      assert.match(res.stdout, re);
    }
  });

  it('format:changed форматирует изменённый и untracked-файл (рабочее дерево)', () => {
    fs.writeFileSync(path.join(repo, 'data.json'), '{"a":1}');
    const changed = runChanged(repo, 'format');
    assert.equal(changed.status, 0, changed.stderr);
    assert.equal(fs.readFileSync(path.join(repo, 'data.json'), 'utf8'), '{ "a": 1 }\n');

    fs.writeFileSync(path.join(repo, 'fresh.json'), '{"b":2}');
    const untracked = runChanged(repo, 'format');
    assert.equal(untracked.status, 0, untracked.stderr);
    assert.equal(fs.readFileSync(path.join(repo, 'fresh.json'), 'utf8'), '{ "b": 2 }\n');
  });

  it('lint:changed возвращает ненулевой код, если изменённый JS не проходит ESLint', () => {
    fs.writeFileSync(path.join(repo, 'bad.js'), 'const x = ;\n');
    const res = runChanged(repo, 'lint');
    assert.notEqual(res.status, 0);
  });

  it('--base без значения и неизвестная база — exit 2 с сообщением', () => {
    const missing = runChanged(repo, 'format', '--base');
    assert.equal(missing.status, 2);
    assert.match(missing.stderr, /--base требует значение/);

    const unknown = runChanged(repo, 'format', '--base', 'no-such-ref');
    assert.equal(unknown.status, 2);
    assert.match(unknown.stderr, /не найдена в git/);
  });
});
