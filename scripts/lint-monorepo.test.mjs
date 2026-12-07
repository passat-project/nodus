import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { resolveLintHeapLimitMb } from './lint-monorepo.mjs';

const GIB = 1024 * 1024 * 1024;

describe('resolveLintHeapLimitMb', () => {
  it('уважает явный --max-old-space-size в NODE_OPTIONS и не перезаписывает его', () => {
    assert.equal(resolveLintHeapLimitMb(16 * GIB, '--max-old-space-size=6144'), null);
    assert.equal(
      resolveLintHeapLimitMb(16 * GIB, '--trace-warnings --max_old_space_size=10240'),
      null,
    );
    assert.equal(resolveLintHeapLimitMb(16 * GIB, '--max-old-space-size 7168'), null);
  });

  it('выбирает 8192 МБ на хостах с >= 12 ГБ RAM (публичный ubuntu-latest 16 ГБ и локальные ПК)', () => {
    assert.equal(resolveLintHeapLimitMb(16 * GIB, ''), 8192);
    assert.equal(resolveLintHeapLimitMb(32 * GIB, '--trace-warnings'), 8192);
    assert.equal(resolveLintHeapLimitMb(12 * GIB, ''), 8192);
  });

  it('ограничивает кучу 75% RAM на 8 ГБ хостах для защиты от Linux OOM-killer', () => {
    assert.equal(resolveLintHeapLimitMb(8 * GIB, ''), 6144);
  });

  it('не опускает потолок ниже 4096 МБ на малых контейнерах', () => {
    assert.equal(resolveLintHeapLimitMb(4 * GIB, ''), 4096);
  });
});
