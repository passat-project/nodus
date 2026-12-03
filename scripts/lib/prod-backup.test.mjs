// Юнит-тесты чистых функций GFS-бэкапов (#472, #1221).

import assert from 'node:assert/strict';
import { Readable, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { describe, it } from 'node:test';

import {
  assertSafeBucketName,
  assertSafePgIdentifier,
  buildSiloHostEnvUrl,
  createByteLimitTransform,
  formatBackupName,
  parseBackupFile,
  parseMigrationCount,
  planDailyRetention,
  planPreReleaseRetention,
  verifyChecksumRecord,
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
  it('сохраняет 7 дневных, 4 последних воскресенья и 3 месячных копии, остальное удаляет', () => {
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

    // 4 последних воскресенья сохранены, 5-е (2026-10-25, вне месячной квоты) удалено.
    assert.ok(keep.includes('pg-20261129-0300.sql.gz'));
    assert.ok(keep.includes('pg-20261122-0300.sql.gz'));
    assert.ok(keep.includes('pg-20261115-0300.sql.gz'));
    assert.ok(keep.includes('pg-20261108-0300.sql.gz'));
    assert.ok(remove.includes('pg-20261025-0300.sql.gz'));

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

describe('prod-backup: безопасность, контрольные суммы и потоковый лимит', () => {
  it('валидирует имена БД/бакета и URL-кодирует креды для MC_HOST_local', () => {
    assert.equal(assertSafePgIdentifier('nodus', 'POSTGRES_DB'), 'nodus');
    assert.throws(() => assertSafePgIdentifier('nodus; DROP TABLE', 'POSTGRES_DB'));
    assert.equal(assertSafeBucketName('nodus-files'), 'nodus-files');
    assert.throws(() => assertSafeBucketName('bad/bucket'));
    assert.equal(
      buildSiloHostEnvUrl('nodus-api', 'p@ss/1:2'),
      'http://nodus-api:p%40ss%2F1%3A2@nodus-minio:9000',
    );
  });

  it('verifyChecksumRecord отклоняет отсутствующий или подменённый дамп', () => {
    const goodHash = 'a'.repeat(64);
    const badHash = 'b'.repeat(64);
    assert.deepEqual(
      verifyChecksumRecord({
        filename: 'pg-20261203-0300.sql.gz',
        actualSha256: goodHash,
        registry: { 'pg-20261203-0300.sql.gz': goodHash },
      }),
      { verified: true, reason: 'ok' },
    );
    assert.throws(
      () =>
        verifyChecksumRecord({
          filename: 'pg-20261203-0300.sql.gz',
          actualSha256: badHash,
          registry: { 'pg-20261203-0300.sql.gz': goodHash },
        }),
      /несовпадение SHA-256/,
    );
    assert.throws(
      () =>
        verifyChecksumRecord({
          filename: 'pg-20990101-0000.sql.gz',
          actualSha256: goodHash,
          registry: {},
        }),
      /отсутствует в локальном реестре/,
    );
    assert.deepEqual(
      verifyChecksumRecord({
        filename: 'pg-20990101-0000.sql.gz',
        actualSha256: goodHash,
        registry: {},
        allowUnverified: true,
      }),
      { verified: false, reason: 'unregistered' },
    );
  });

  it('parseMigrationCount требует целое положительное число из psql -t -A', () => {
    assert.equal(parseMigrationCount('42\n'), 42);
    assert.throws(() => parseMigrationCount('0\n'), /не содержит применённых миграций/);
    assert.throws(() => parseMigrationCount('(1 row)\n'), /неожиданный вывод/);
  });

  it('createByteLimitTransform обрывает поток при превышении лимита (защита от gzip-бомбы)', async () => {
    const chunks = [];
    const sink = (collect) =>
      new Writable({
        write(chunk, _encoding, callback) {
          if (collect) chunks.push(chunk);
          callback();
        },
      });
    await pipeline(
      Readable.from([Buffer.alloc(4), Buffer.alloc(4)]),
      createByteLimitTransform(10),
      sink(true),
    );
    assert.equal(chunks.length, 2);

    await assert.rejects(
      pipeline(
        Readable.from([Buffer.alloc(6), Buffer.alloc(6)]),
        createByteLimitTransform(10),
        sink(false),
      ),
      /превышен лимит распаковки/,
    );
  });
});
