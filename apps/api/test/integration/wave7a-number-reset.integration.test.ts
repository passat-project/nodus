import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ErrorCode, type NumberPeriod } from '@nodus/contracts';

import { TransactionRunner } from '../../src/core/database/transaction-runner.js';
import { NumberSeriesService } from '../../src/modules/workflows/numbering/number-series.service.js';
import {
  NUMBER_SERIES_STORE,
  type NumberSeriesStore,
} from '../../src/modules/workflows/ports/number-series.port.js';
import { setupChatFixture, type ChatTestFixture } from './chat-fixtures.js';

/**
 * Интеграционная проверка миграции Волны 7A на реальной PostgreSQL:
 * - W6-03: создание и обновление счётчиков со всеми периодами (`year`, `quarter`, `month`, `day`, `none`)
 *   через `NUMBER_SERIES_STORE` без падения `number_series_reset_check`;
 * - W6-21: `NumberSeriesService.setNext` при `step > 1` и запрете `nextValue < startValue`;
 * - W6-08: запись и чтение `workflow_stages.migrated_to_stage_id`.
 */
describe.skipIf(!process.env.DATABASE_URL)(
  'Волна 7A: периоды счётчиков, setNext и migratedToStageId (PostgreSQL)',
  () => {
    let fx: ChatTestFixture;
    let store: NumberSeriesStore;
    let numbers: NumberSeriesService;
    let txRunner: TransactionRunner;
    const seriesIds: string[] = [];
    const workflowIds: string[] = [];

    beforeAll(async () => {
      fx = await setupChatFixture([]);
      store = fx.app.get(NUMBER_SERIES_STORE);
      numbers = fx.app.get(NumberSeriesService);
      txRunner = fx.app.get(TransactionRunner);
    }, 120_000);

    afterAll(async () => {
      if (fx && seriesIds.length > 0) {
        await fx.prisma.numberAssignment.deleteMany({ where: { seriesId: { in: seriesIds } } });
        await fx.prisma.numberCounter.deleteMany({ where: { seriesId: { in: seriesIds } } });
        await fx.prisma.numberSeries.deleteMany({ where: { id: { in: seriesIds } } });
      }
      if (fx && workflowIds.length > 0) {
        await fx.prisma.workflowStage.deleteMany({ where: { workflowId: { in: workflowIds } } });
        await fx.prisma.workflow.deleteMany({ where: { id: { in: workflowIds } } });
      }
      await fx?.cleanup();
    });

    it('W6-03: создание и обновление счётчика со всеми периодами (year, quarter, month, day, none)', async () => {
      const periods: NumberPeriod[] = ['year', 'quarter', 'month', 'day', 'none'];
      const createdIds: string[] = [];

      for (const period of periods) {
        const id = await txRunner.run((tx) =>
          store.create(tx, {
            code: `w7a-${period}-${fx.runId}`,
            name: `Тест-${period}-${fx.runId}`,
            rule: {
              containers: [],
              period,
              template: [{ kind: 'counter' }],
              startValue: 1,
              step: 1,
            },
          }),
        );
        seriesIds.push(id);
        createdIds.push(id);
        const loaded = await txRunner.run((tx) => store.byId(tx, id));
        expect(loaded?.period).toBe(period);
      }

      // Обновление периода на каждом созданном счётчике: quarter -> month -> day -> none -> year.
      const firstId = createdIds[0]!;
      for (const nextPeriod of ['quarter', 'month', 'day', 'none', 'year'] as const) {
        await txRunner.run((tx) =>
          store.update(tx, firstId, {
            rule: {
              containers: [],
              period: nextPeriod,
              template: [{ kind: 'counter' }],
              startValue: 1,
              step: 1,
            },
          }),
        );
        const loaded = await txRunner.run((tx) => store.byId(tx, firstId));
        expect(loaded?.period).toBe(nextPeriod);
      }
    });

    it('W6-21: setNext при step > 1 корректно сдвигает счёт и отклоняет nextValue < startValue', async () => {
      const id = await txRunner.run((tx) =>
        store.create(tx, {
          code: `w7a-step5-${fx.runId}`,
          name: `Шаг5-${fx.runId}`,
          rule: {
            containers: [],
            period: 'none',
            template: [{ kind: 'counter' }],
            startValue: 10,
            step: 5,
          },
        }),
      );
      seriesIds.push(id);

      // Меньше startValue -> 409 NUMBER_NEXT_BACKWARDS
      await expect(
        txRunner.run((tx) => numbers.setNext(tx, id, { hits: [], nextValue: 5 })),
      ).rejects.toMatchObject({ code: ErrorCode.NUMBER_NEXT_BACKWARDS });

      // Старт с 10, сдвиг до 20 при step=5 -> next() выдаёт 20, потом 25 (с журналом number_assignments)
      await txRunner.run((tx) => numbers.setNext(tx, id, { hits: [], nextValue: 20 }));
      const mkHost = () => ({
        kind: 'task' as const,
        id: randomUUID(),
        fieldId: null,
        actorId: null,
        source: 'transition' as const,
      });
      const a = await txRunner.run((tx) => numbers.next(tx, id, { hits: [], host: mkHost() }));
      const b = await txRunner.run((tx) => numbers.next(tx, id, { hits: [], host: mkHost() }));
      expect([a.seq, b.seq]).toEqual([20, 25]);

      // Попытка откатить до 25 (уже выдано) -> 409 NUMBER_NEXT_BACKWARDS
      await expect(
        txRunner.run((tx) => numbers.setNext(tx, id, { hits: [], nextValue: 25 })),
      ).rejects.toMatchObject({ code: ErrorCode.NUMBER_NEXT_BACKWARDS });

      // Сдвиг до 26 (> lastValue 25, даже не кратный 5) -> 26, потом 31
      await txRunner.run((tx) => numbers.setNext(tx, id, { hits: [], nextValue: 26 }));
      // Повторный setNext(25) до следующей выдачи обязан упасть 409 (не откатывать ниже выданного 25).
      await expect(
        txRunner.run((tx) => numbers.setNext(tx, id, { hits: [], nextValue: 25 })),
      ).rejects.toMatchObject({ code: ErrorCode.NUMBER_NEXT_BACKWARDS });
      const c = await txRunner.run((tx) => numbers.next(tx, id, { hits: [] }));
      const d = await txRunner.run((tx) => numbers.next(tx, id, { hits: [] }));
      expect([c.seq, d.seq]).toEqual([26, 31]);
    });

    it('W6-08: колонка workflow_stages.migrated_to_stage_id сохраняет целевую стадию архивации', async () => {
      const wf = await fx.prisma.workflow.create({
        data: {
          code: `w7a-test-${fx.runId}-${randomUUID().slice(0, 8)}`,
          name: `W7A тест ${fx.runId}`,
          kind: 'task',
        },
        select: { id: true },
      });
      workflowIds.push(wf.id);

      const target = await fx.prisma.workflowStage.create({
        data: {
          workflowId: wf.id,
          name: 'Целевая',
          color: 'info',
          systemState: 'active',
          sortOrder: 0,
        },
        select: { id: true },
      });
      const archived = await fx.prisma.workflowStage.create({
        data: {
          workflowId: wf.id,
          name: 'Архивная',
          color: 'neutral',
          systemState: 'active',
          sortOrder: 1,
          archivedAt: new Date(),
          migratedToStageId: target.id,
        },
        select: { id: true, migratedToStageId: true },
      });

      expect(archived.migratedToStageId).toBe(target.id);
    });
  },
);
