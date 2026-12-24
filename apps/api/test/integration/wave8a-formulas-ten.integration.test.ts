import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TASK_EVENTS } from '@nodus/contracts';

import { setupCustomFieldsFixture, type CustomFieldsFixture } from './custom-fields-fixtures.js';
import { dispatchOwnEvent, eventIdOf } from './outbox-test-utils.js';

/** AST формулы «поле #number × 2». */
const doubled = (number: number) => ({
  kind: 'op' as const,
  op: 'mul' as const,
  args: [
    { kind: 'field' as const, source: { kind: 'self' as const }, number },
    { kind: 'literal' as const, value: 2 },
  ],
});

/**
 * Интеграционный тест пересчёта 10 независимых формул на одной задаче:
 * все формулы пересчитываются одним батчем и не получают ложную ошибку `cycle`.
 */
describe.skipIf(!process.env.DATABASE_URL)(
  'Пересчёт 10 независимых формул на одном хосте (PostgreSQL)',
  () => {
    let cf: CustomFieldsFixture;

    beforeAll(async () => {
      cf = await setupCustomFieldsFixture();
    }, 120_000);

    afterAll(async () => {
      await cf?.cleanup();
    });

    it('10 независимых формул на одной задаче не получают ложный cycle при пересчёте', async () => {
      const { fx, admin, dispatcher } = cf;
      const source = await cf.createField({ type: 'number', name: `Пакет ${fx.runId} вход` });
      const taskId = await cf.createTask(`Пакет ${fx.runId} задача`);
      const targets: { id: string; number: number }[] = [];
      for (let i = 0; i < 10; i += 1) {
        const f = await cf.createField({ type: 'number', name: `Пакет ${fx.runId} Ф${i}` });
        targets.push(f);
        const saved = await fx.api(admin, 'PUT', `/tasks/${taskId}/custom-fields/${f.id}/formula`, {
          body: { ast: doubled(source.number) },
          key: `it-formula-ten-${i}-${fx.runId}`,
        });
        expect(saved.status, await saved.clone().text()).toBe(200);
      }

      const patched = await fx.api(admin, 'PATCH', `/tasks/${taskId}`, {
        body: { customFields: { [source.id]: 6 } },
        key: `it-formula-ten-patch-${fx.runId}`,
      });
      expect(patched.status, await patched.clone().text()).toBe(200);
      await dispatchOwnEvent(
        dispatcher,
        fx.prisma,
        await eventIdOf(fx.prisma, { type: TASK_EVENTS.UPDATED, aggregateId: taskId }),
      );

      const taskRow = await fx.prisma.task.findUniqueOrThrow({
        where: { id: taskId },
        select: { customFields: true },
      });
      const cells = await fx.prisma.formulaCell.findMany({
        where: { hostKind: 'task', hostId: taskId },
        select: { fieldId: true, error: true },
      });
      expect(cells).toHaveLength(10);
      for (const target of targets) {
        expect((taskRow.customFields as Record<string, unknown>)[target.id]).toBe(12);
        const cell = cells.find((c) => c.fieldId === target.id);
        expect(cell?.error).toBeNull();
      }
    });
  },
);
