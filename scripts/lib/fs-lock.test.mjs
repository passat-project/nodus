// Юнит-тесты файловых блокировок и атомарной записи (`scripts/lib/fs-lock.mjs`, #1706 W17-23, W17-24).

import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import { acquireFileLock, writeFileAtomically } from './fs-lock.mjs';

describe('scripts/lib/fs-lock.mjs (W17-23, W17-24)', () => {
  it('acquireFileLock блокирует конкурентный захват живого PID и освобождает файл в release()', () => {
    const dir = mkdtempSync(join(tmpdir(), 'nodus-fslock-'));
    try {
      const lockPath = join(dir, '.deploy.lock');
      const release = acquireFileLock(lockPath, { label: 'деплой' });
      assert.equal(existsSync(lockPath), true);

      // Повторный захват тем же живым процессом должен отклоняться.
      assert.throws(() => acquireFileLock(lockPath, { label: 'деплой' }), /деплой уже выполняется/);

      release();
      assert.equal(existsSync(lockPath), false);

      // Повторный вызов release() идемпотентен.
      assert.doesNotThrow(() => release());
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('release() старого владельца не удаляет lock-файл, перехваченный новым процессом', () => {
    const dir = mkdtempSync(join(tmpdir(), 'nodus-fslock-token-'));
    try {
      const lockPath = join(dir, '.deploy.lock');
      const releaseFirst = acquireFileLock(lockPath, { label: 'деплой' });
      // Имитируем перехват lock-файла другим процессом после staleMs (другой token).
      writeFileSync(
        lockPath,
        JSON.stringify({
          pid: process.pid,
          token: 'new-owner-token',
          startedAt: new Date().toISOString(),
        }),
      );
      releaseFirst();
      assert.equal(existsSync(lockPath), true);
      const current = JSON.parse(readFileSync(lockPath, 'utf8'));
      assert.equal(current.token, 'new-owner-token');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('acquireFileLock автоматически снимает stale-lock мёртвого PID', () => {
    const dir = mkdtempSync(join(tmpdir(), 'nodus-fslock-stale-'));
    try {
      const lockPath = join(dir, '.backup.lock');
      // Заведомо несуществующий PID.
      writeFileSync(
        lockPath,
        JSON.stringify({ pid: 999_999_999, startedAt: '2020-01-01T00:00:00.000Z' }),
      );
      const release = acquireFileLock(lockPath, { label: 'бэкап' });
      const meta = JSON.parse(readFileSync(lockPath, 'utf8'));
      assert.equal(meta.pid, process.pid);
      release();
      assert.equal(existsSync(lockPath), false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('writeFileAtomically перезаписывает целевой файл без оставления .tmp-* артефактов', () => {
    const dir = mkdtempSync(join(tmpdir(), 'nodus-atomic-'));
    try {
      const target = join(dir, 'status.json');
      writeFileAtomically(target, '{"ok":false}\n', 0o600);
      writeFileAtomically(target, '{"ok":true}\n', 0o600);
      assert.equal(readFileSync(target, 'utf8'), '{"ok":true}\n');
      assert.deepEqual(readdirSync(dir), ['status.json']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
