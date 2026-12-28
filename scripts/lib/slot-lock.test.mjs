// Юнит-тесты очереди слотов `scripts/lib/slot-lock.mjs` и `resolveLocalMaxWorkers` (#1986).

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';

import {
  DEFAULT_LOCAL_VITEST_MAX_WORKERS,
  resolveLocalMaxWorkers,
} from '../../packages/config/test-env.mjs';
import {
  acquireSlotLock,
  DEFAULT_GATE_MAX_SLOTS,
  resolveGateMaxSlots,
  withSlotLock,
} from './slot-lock.mjs';

describe('scripts/lib/slot-lock.mjs (#1986)', () => {
  it('resolveGateMaxSlots возвращает дефолт 2 и валидирует границы 1..8', () => {
    assert.equal(resolveGateMaxSlots({}), DEFAULT_GATE_MAX_SLOTS);
    assert.equal(resolveGateMaxSlots({ NODUS_GATE_MAX_SLOTS: '3' }), 3);
    assert.equal(resolveGateMaxSlots({ NODUS_GATE_MAX_SLOTS: '0' }), DEFAULT_GATE_MAX_SLOTS);
    assert.equal(resolveGateMaxSlots({ NODUS_GATE_MAX_SLOTS: '99' }), DEFAULT_GATE_MAX_SLOTS);
    assert.equal(resolveGateMaxSlots({ NODUS_GATE_MAX_SLOTS: 'abc' }), DEFAULT_GATE_MAX_SLOTS);
    assert.equal(resolveGateMaxSlots({ NODUS_GATE_MAX_SLOTS: '1.5' }), DEFAULT_GATE_MAX_SLOTS);
  });

  it('acquireSlotLock занимает свободные слоты, ждёт освобождения и чистит файлы', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nodus-slots-'));
    try {
      const first = await acquireSlotLock(dir, { maxSlots: 2, pollMs: 15, label: 'cov' });
      const second = await acquireSlotLock(dir, { maxSlots: 2, pollMs: 15, label: 'cov' });
      assert.equal(first.slot, 0);
      assert.equal(second.slot, 1);

      let waitCalls = 0;
      const timer = setTimeout(() => first.release(), 45);
      const third = await acquireSlotLock(dir, {
        maxSlots: 2,
        pollMs: 15,
        label: 'cov',
        onWait: () => {
          waitCalls += 1;
        },
      });
      clearTimeout(timer);

      assert.equal(third.slot, 0);
      assert.equal(third.maxSlots, 2);
      assert.ok(waitCalls >= 1, 'ожидался хотя бы один вызов onWait при занятых слотах');
      third.release();
      second.release();

      assert.equal(existsSync(join(dir, 'slot-0.lock')), false);
      assert.equal(existsSync(join(dir, 'slot-1.lock')), false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('acquireSlotLock нормализует maxSlots (верхняя граница 8 и NaN → дефолт 2)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nodus-slots-cap-'));
    try {
      const lease = await acquireSlotLock(dir, { maxSlots: 99, pollMs: 15, label: 'cov' });
      assert.equal(lease.maxSlots, 8);
      lease.release();

      const nanLease = await acquireSlotLock(dir, {
        maxSlots: Number.NaN,
        pollMs: 15,
        label: 'cov',
      });
      assert.equal(nanLease.maxSlots, DEFAULT_GATE_MAX_SLOTS);
      nanLease.release();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('withSlotLock освобождает слот при исключении и завершает процесс при SIGINT/SIGTERM', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nodus-slots-with-'));
    try {
      await assert.rejects(
        () =>
          withSlotLock(dir, 'cov', async () => {
            assert.equal(existsSync(join(dir, 'slot-0.lock')), true);
            throw new Error('boom');
          }),
        /boom/,
      );
      assert.equal(existsSync(join(dir, 'slot-0.lock')), false);

      const moduleUrl = pathToFileURL(join(import.meta.dirname, 'slot-lock.mjs')).href;
      const script = [
        `import { withSlotLock } from ${JSON.stringify(moduleUrl)};`,
        `await withSlotLock(${JSON.stringify(dir)}, 'cov', async () => {`,
        `  process.emit('SIGTERM', 'SIGTERM');`,
        `  console.log('SHOULD_NOT_CONTINUE');`,
        `});`,
      ].join('\n');
      const res = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
        encoding: 'utf8',
      });
      assert.equal(res.status, 143);
      assert.equal(res.stdout.includes('SHOULD_NOT_CONTINUE'), false);
      assert.equal(existsSync(join(dir, 'slot-0.lock')), false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('acquireSlotLock завершается с ошибкой по maxWaitMs при всех занятых слотах', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nodus-slots-timeout-'));
    try {
      const first = await acquireSlotLock(dir, { maxSlots: 1, pollMs: 15, label: 'cov' });
      await assert.rejects(
        () => acquireSlotLock(dir, { maxSlots: 1, pollMs: 15, maxWaitMs: 40, label: 'cov' }),
        /Превышено ожидание свободного слота/,
      );
      first.release();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('packages/config/test-env.mjs resolveLocalMaxWorkers (#1986)', () => {
  it('в CI не ограничивает воркеры, а локально держит безопасный дефолт 4', () => {
    assert.equal(resolveLocalMaxWorkers({ CI: 'true' }), undefined);
    assert.equal(resolveLocalMaxWorkers({ CI: '1' }), undefined);
    assert.equal(resolveLocalMaxWorkers({ CI: 'false' }), DEFAULT_LOCAL_VITEST_MAX_WORKERS);
    assert.equal(resolveLocalMaxWorkers({ CI: '0' }), DEFAULT_LOCAL_VITEST_MAX_WORKERS);
    assert.equal(resolveLocalMaxWorkers({}), DEFAULT_LOCAL_VITEST_MAX_WORKERS);
    assert.equal(resolveLocalMaxWorkers({ NODUS_VITEST_MAX_WORKERS: '6' }), 6);
    assert.equal(
      resolveLocalMaxWorkers({ NODUS_VITEST_MAX_WORKERS: '0' }),
      DEFAULT_LOCAL_VITEST_MAX_WORKERS,
    );
    assert.equal(
      resolveLocalMaxWorkers({ NODUS_VITEST_MAX_WORKERS: '64' }),
      DEFAULT_LOCAL_VITEST_MAX_WORKERS,
    );
    assert.equal(
      resolveLocalMaxWorkers({ NODUS_VITEST_MAX_WORKERS: 'oops' }),
      DEFAULT_LOCAL_VITEST_MAX_WORKERS,
    );
  });
});
