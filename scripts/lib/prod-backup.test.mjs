// Юнит-тесты чистых функций GFS-бэкапов (#472, #1221).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  assertSafeBucketName,
  assertSafePgIdentifier,
  formatBackupName,
  parseBackupFile,
  planDailyRetention,
  planPreReleaseRetention,
} from './prod-backup.mjs';

describe('prod-backup: именование и парсинг', () => {
  it('formatBackupName формирует UTC-имя для pg и pre', () => {
    const dt = new Date(Date.UTC(2026, 11, 3, 3, 5));
    assert.equal(formatBackupName('pg', dt), 'pg-20261203-0305.sql.gz');
    assert.equal(formatBackupName('pre', dt), 'pre-20261203-0305.sql.gz');
    assert.throws(() => formatBackupName('bad', dt), /неизвестный префикс/);
  });

  it('parseBackupFile различает воскресенья и 1-е число месяца, игнорирует мусор', () => {
    // 2026-11-01 — воскресенье И 1-е число месяца.
    const parsed = parseBackupFile('pg-20261101-0300.sql.gz');
    assert.ok(parsed);
    assert.equal(parsed.isSunday, true);
    assert.equal(parsed.isMonthStart, true);
    assert.equal(parsed.dayKey, '2026-11-01');
    assert.equal(parsed.monthKey, '2026-11');

    assert.equal(parseBackupFile('notes.txt'), null);
    assert.equal(parseBackupFile('pg-20260230-0300.sql.gz'), null);
  });
});

describe('prod-backup: GFS-ротация (7д / 4н / 3м)', () => {
  it('сохраняет 7 дневных, 4 воскресных и 3 месячных копии, остальное удаляет', () => {
    // Генерируем 100 ежедневных дампов с 2026-08-26 по 2026-12-03.
    const files = [];
    const start = Date.UTC(2026, 7, 26, 3, 0);
    for (let day = 0; day < 100; day += 1) {
      files.push(formatBackupName('pg', new Date(start + day * 86_400_000)));
    }
    files.push('README.txt', 'pre-20261201-1200.sql.gz');

    const { keep, remove } = planDailyRetention(files);

    // Посторонние и pre-* файлы вообще не попадают в GFS-план.
    assert.ok(!keep.includes('README.txt') && !remove.includes('README.txt'));
    assert.ok(
      !keep.includes('pre-20261201-1200.sql.gz') && !remove.includes('pre-20261201-1200.sql.gz'),
    );

    // Последние 7 дней обязаны сохраниться.
    assert.ok(keep.includes('pg-20261203-0300.sql.gz'));
    assert.ok(keep.includes('pg-20261127-0300.sql.gz'));

    // 3 последних первых числа (дек, ноя, окт) сохранены, сентябрь (4-й месяц) удалён.
    assert.ok(keep.includes('pg-20261201-0300.sql.gz'));
    assert.ok(keep.includes('pg-20261101-0300.sql.gz'));
    assert.ok(keep.includes('pg-20261001-0300.sql.gz'));
    assert.ok(remove.includes('pg-20260901-0300.sql.gz'));

    // Суммарно компактный набор (<= 14 файлов) вместо 100.
    assert.ok(keep.length <= 14, `ожидалось <= 14, получено ${keep.length}`);
    assert.equal(keep.length + remove.length, 100);
  });

  it('никогда не удаляет единственный свежий дамп даже при нулевой политике', () => {
    const { keep, remove } = planDailyRetention(['pg-20261203-0300.sql.gz'], {
      daily: 0,
      weekly: 0,
      monthly: 0,
    });
    assert.deepEqual(keep, ['pg-20261203-0300.sql.gz']);
    assert.deepEqual(remove, []);
  });

  it('planPreReleaseRetention оставляет последние N предрелизных дампов', () => {
    const files = [
      'pre-20261201-1000.sql.gz',
      'pre-20261202-1000.sql.gz',
      'pre-20261203-1000.sql.gz',
      'pre-20261204-1000.sql.gz',
      'pg-20261204-0300.sql.gz',
    ];
    const { keep, remove } = planPreReleaseRetention(files, 2);
    assert.deepEqual(keep, ['pre-20261204-1000.sql.gz', 'pre-20261203-1000.sql.gz']);
    assert.deepEqual(remove, ['pre-20261202-1000.sql.gz', 'pre-20261201-1000.sql.gz']);
  });
});

describe('prod-backup: валидация идентификаторов', () => {
  it('принимает валидные имена и отвергает инъекции', () => {
    assert.equal(assertSafePgIdentifier('nodus', 'POSTGRES_DB'), 'nodus');
    assert.throws(() => assertSafePgIdentifier('nodus; DROP TABLE', 'POSTGRES_DB'));
    assert.equal(assertSafeBucketName('nodus-files'), 'nodus-files');
    assert.throws(() => assertSafeBucketName('bad/bucket'));
  });
});
