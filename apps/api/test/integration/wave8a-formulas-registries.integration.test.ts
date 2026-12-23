import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { Prisma } from '../../src/generated/prisma/client.js';
import { withSavepoint } from '../../src/core/database/savepoint.js';
import { TransactionRunner } from '../../src/core/database/transaction-runner.js';
import {
  safeIsoDateExpr,
  safeIsoTimestampInTzExpr,
  safeIsoTimestamptzExpr,
} from '../../src/core/lists/bi-query-date-sql.js';
import { RegistryRowsRepository } from '../../src/modules/registries/registry-rows.repository.js';
import { setupChatFixture, type ChatTestFixture } from './chat-fixtures.js';

/**
 * Интеграционные проверки Волны 8A на реальной PostgreSQL:
 * - `withSavepoint`: сбой FK `23503` внутри вложенной итерации не переводит транзакцию в `25P02`;
 * - `RegistryRowsRepository.findIdsReferencingValue`: keyset-пагинация читает > 500 ссылок без потерь;
 * - `safeIsoDateExpr` / `safeIsoTimestamptzExpr` / `safeIsoTimestampInTzExpr`: календарно невалидные
 *   и повреждённые даты в JSONB не роняют запрос PG, а високосный 29 февраля и ISO-моменты парсятся.
 */
describe.skipIf(!process.env.DATABASE_URL)(
  'Волна 8A: SAVEPOINT, keyset-пагинация ссылок и безопасные SQL-касты дат (PostgreSQL)',
  () => {
    let fx: ChatTestFixture;
    let txRunner: TransactionRunner;
    let rowsRepo: RegistryRowsRepository;
    const registryIds: string[] = [];

    beforeAll(async () => {
      fx = await setupChatFixture(['alice']);
      txRunner = fx.app.get(TransactionRunner);
      rowsRepo = fx.app.get(RegistryRowsRepository);
    }, 120_000);

    afterAll(async () => {
      if (fx && registryIds.length > 0) {
        await fx.prisma.registryRow.deleteMany({ where: { registryId: { in: registryIds } } });
        await fx.prisma.registry.deleteMany({ where: { id: { in: registryIds } } });
      }
      await fx?.cleanup();
    });

    it('withSavepoint: сбой FK 23503 в одной итерации откатывает только savepoint, соседние строки коммитятся', async () => {
      const userId = fx.users.alice!.id;
      const regId = randomUUID();
      registryIds.push(regId);
      await fx.prisma.registry.create({
        data: {
          id: regId,
          name: `W8A-SP-${fx.runId}`,
          accessJson: { view: { mode: 'all' } },
          formJson: { fields: [] },
          createdBy: userId,
        },
      });

      const okRow1 = randomUUID();
      const okRow2 = randomUUID();
      const missingReg = randomUUID();

      let caughtFk = false;
      await txRunner.run(async (tx) => {
        await withSavepoint(tx, 'row_1', () =>
          rowsRepo.create(
            {
              id: okRow1,
              registryId: regId,
              projectId: null,
              nodeId: null,
              taskId: null,
              letterId: null,
              customFields: { marker: 'first' },
              createdBy: userId,
            },
            tx,
          ),
        );

        try {
          await withSavepoint(tx, 'row_bad', () =>
            rowsRepo.create(
              {
                id: randomUUID(),
                registryId: missingReg,
                projectId: null,
                nodeId: null,
                taskId: null,
                letterId: null,
                customFields: {},
                createdBy: userId,
              },
              tx,
            ),
          );
        } catch {
          caughtFk = true;
        }

        // Если savepoint не сработал, эта операция упадёт с 25P02.
        await withSavepoint(tx, 'row_2', () =>
          rowsRepo.create(
            {
              id: okRow2,
              registryId: regId,
              projectId: null,
              nodeId: null,
              taskId: null,
              letterId: null,
              customFields: { marker: 'second' },
              createdBy: userId,
            },
            tx,
          ),
        );
      });

      expect(caughtFk).toBe(true);
      const saved = await fx.prisma.registryRow.findMany({ where: { registryId: regId } });
      expect(saved.map((r) => r.id).sort()).toEqual([okRow1, okRow2].sort());
    });

    it('findIdsReferencingValue keyset-пагинацией возвращает все 505 ссылок без обрезки на 500', async () => {
      const userId = fx.users.alice!.id;
      const regId = randomUUID();
      const targetUuid = randomUUID();
      const fieldId = randomUUID();
      registryIds.push(regId);

      await fx.prisma.registry.create({
        data: {
          id: regId,
          name: `W8A-Keyset-${fx.runId}`,
          accessJson: { view: { mode: 'all' } },
          formJson: { fields: [] },
          createdBy: userId,
        },
      });

      const totalRows = 505;
      const batchData = Array.from({ length: totalRows }, () => ({
        id: randomUUID(),
        registryId: regId,
        customFields: { [fieldId]: targetUuid },
        createdBy: userId,
      }));
      await fx.prisma.registryRow.createMany({ data: batchData });

      const found: string[] = [];
      let afterId: string | undefined;
      while (true) {
        const chunk = await rowsRepo.findIdsReferencingValue(regId, targetUuid, undefined, {
          afterId,
          limit: 100,
        });
        if (chunk.length === 0) break;
        found.push(...chunk);
        if (chunk.length < 100) break;
        afterId = chunk[chunk.length - 1];
      }

      expect(found).toHaveLength(totalRows);
      expect(new Set(found).size).toBe(totalRows);
    });

    it('safeIsoDateExpr / safeIsoTimestamptzExpr / safeIsoTimestampInTzExpr не падают на битых датах', async () => {
      const cases = [
        { raw: '0000-01-01', validDate: false, validTs: false },
        { raw: '0000-02-29', validDate: false, validTs: false },
        { raw: '0000-01-01T00:00:00Z', validDate: false, validTs: false },
        { raw: '2026-02-31', validDate: false, validTs: false },
        { raw: '2025-02-29', validDate: false, validTs: false },
        { raw: '2026-04-31', validDate: false, validTs: false },
        { raw: '2026-01-01 прим.', validDate: true, validTs: false },
        { raw: 'не дата вообще', validDate: false, validTs: false },
        { raw: '2024-02-29', validDate: true, validTs: true },
        { raw: '2026-06-15T10:30:00+03:00', validDate: true, validTs: true },
        // Нативный формат PostgreSQL `timestamptz::text` с двухзначным смещением (+00/+03).
        { raw: '2026-05-01 12:34:56.789+00', validDate: true, validTs: true },
        { raw: '2026-05-01 12:34:56+03', validDate: true, validTs: true },
        { raw: '2026-05-01 12:34:56+25', validDate: true, validTs: false },
        { raw: '2026-05-01 12:34:56+03:99', validDate: true, validTs: false },
      ];

      for (const item of cases) {
        const col = Prisma.sql`${item.raw}::text`;
        const [row] = await fx.prisma.$queryRaw<
          { d: Date | null; ts: Date | null; tz: Date | null }[]
        >`
          SELECT
            ${safeIsoDateExpr(col)} AS d,
            ${safeIsoTimestamptzExpr(col)} AS ts,
            ${safeIsoTimestampInTzExpr(col, 'Europe/Minsk')} AS tz
        `;
        expect(row?.d !== null).toBe(item.validDate);
        expect(row?.ts !== null).toBe(item.validTs);
        expect(row?.tz !== null).toBe(item.validTs);
      }

      // Нативный `NOW()::text` PostgreSQL обязан парситься в непустой timestamptz/timestamp.
      const nowCol = Prisma.sql`NOW()::text`;
      const [nowRow] = await fx.prisma.$queryRaw<{ ts: Date | null; tz: Date | null }[]>`
        SELECT
          ${safeIsoTimestamptzExpr(nowCol)} AS ts,
          ${safeIsoTimestampInTzExpr(nowCol, 'Europe/Minsk')} AS tz
      `;
      expect(nowRow?.ts).not.toBeNull();
      expect(nowRow?.tz).not.toBeNull();
    });
  },
);
