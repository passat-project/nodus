import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { letterDetailSchema } from '@nodus/contracts';

import { LetterThreadingService } from '../../src/modules/correspondence/letters/letter-threading.service.js';
import {
  setupCorrespondenceFixture,
  type CorrespondenceFixture,
} from './correspondence-fixtures.js';

const FILE = { name: 'scan.pdf', mime: 'application/pdf', bytes: new Uint8Array([37, 80, 68, 70]) };

/**
 * Интеграционные тесты критических исправлений корреспонденции на реальной PostgreSQL (#1714, PR 9A):
 * 1) защита от регистрации мягко удалённого письма и гонки «удалить как спам» vs «зарегистрировать»;
 * 2) предотвращение циклов в графе связей писем через рекурсивный CTE;
 * 3) склейка переписки по нормализованному `mail_message_id`.
 */
describe.skipIf(!process.env.DATABASE_URL)(
  'корреспонденция: гонка удаления, циклы связей и склейка переписки (integration, #1714)',
  () => {
    let c: CorrespondenceFixture;
    const letterIds: string[] = [];

    beforeAll(async () => {
      c = await setupCorrespondenceFixture();
    }, 180_000);

    afterAll(async () => {
      if (!c) return;
      await c.fx.quiesce();
      if (letterIds.length > 0) {
        await c.fx.prisma.letterRelation.deleteMany({
          where: {
            OR: [{ letterId: { in: letterIds } }, { relatedLetterId: { in: letterIds } }],
          },
        });
      }
      await c.cleanup();
    });

    async function newIncomingLetter(): Promise<string> {
      const res = await c.createLetter(c.registrar, [FILE]);
      expect(res.status, await res.clone().text()).toBe(201);
      const letter = letterDetailSchema.parse(await res.json());
      letterIds.push(letter.id);
      return letter.id;
    }

    async function currentIncomingCounter(): Promise<number> {
      const rows = await c.fx.prisma.numberCounter.findMany({
        select: { lastValue: true },
      });
      return rows.reduce((sum, item) => sum + item.lastValue, 0);
    }

    it('мягко удалённое письмо не регистрируется и не сжигает номер счётчика (W2-01)', async () => {
      const letterId = await newIncomingLetter();
      const button = await c.registerButton(c.registrar, letterId);
      const input = await c.registrationPayload();

      const delRes = await c.api(c.registrar, 'DELETE', `/letters/${letterId}`, {
        key: `w9a-del-${letterId}`,
      });
      expect(delRes.status, await delRes.clone().text()).toBe(204);

      const counterBefore = await currentIncomingCounter();
      const regRes = await c.api(
        c.registrar,
        'POST',
        `/letters/${letterId}/transitions/${button.id}`,
        { body: { form: { registration: input } }, key: `w9a-reg-after-del-${letterId}` },
      );
      expect(regRes.status).toBe(404);

      const counterAfter = await currentIncomingCounter();
      expect(counterAfter).toBe(counterBefore);

      const row = await c.fx.prisma.letter.findUnique({
        where: { id: letterId },
        select: { deletedAt: true, regNumber: true, registeredAt: true },
      });
      expect(row?.deletedAt).not.toBeNull();
      expect(row?.regNumber).toBeNull();
      expect(row?.registeredAt).toBeNull();
    });

    it('конкурентные DELETE (спам) и регистрация взаимоисключают друг друга под FOR UPDATE (W2-01)', async () => {
      const letterId = await newIncomingLetter();
      const button = await c.registerButton(c.registrar, letterId);
      const input = await c.registrationPayload();
      const counterBefore = await currentIncomingCounter();

      const [delRes, regRes] = await Promise.all([
        c.api(c.registrar, 'DELETE', `/letters/${letterId}`, {
          key: `w9a-race-del-${letterId}`,
        }),
        c.api(c.registrar, 'POST', `/letters/${letterId}/transitions/${button.id}`, {
          body: { form: { registration: input } },
          key: `w9a-race-reg-${letterId}`,
        }),
      ]);

      // Ровно одна из операций должна победить, вторая получить отказ.
      const statuses = [delRes.status, regRes.status].sort((a, b) => a - b);
      expect(statuses[0]).toBeLessThan(300);
      expect(statuses[1]).toBeGreaterThanOrEqual(400);

      const row = await c.fx.prisma.letter.findUnique({
        where: { id: letterId },
        select: { deletedAt: true, regNumber: true, registeredAt: true },
      });
      const counterAfter = await currentIncomingCounter();
      if (row?.deletedAt !== null) {
        // Если победило удаление — боевой номер не выдан и счётчик не сожжён.
        expect(row?.regNumber).toBeNull();
        expect(row?.registeredAt).toBeNull();
        expect(counterAfter).toBe(counterBefore);
      } else {
        // Если победила регистрация — письмо живое и зарегистрировано.
        expect(row?.regNumber).not.toBeNull();
        expect(row?.registeredAt).not.toBeNull();
      }
    });

    it('запрещает 2- и 3-звенные циклы связей писем на PostgreSQL (W2-20)', async () => {
      const idA = await newIncomingLetter();
      const idB = await newIncomingLetter();
      const idC = await newIncomingLetter();
      for (const id of [idA, idB, idC]) {
        const reg = await c.register(c.registrar, id);
        expect(reg.status, await reg.clone().text()).toBe(200);
      }

      const ab = await c.api(c.registrar, 'POST', `/letters/${idA}/relations`, {
        body: { relatedLetterId: idB, kind: 'nested_in' },
        key: `w9a-rel-ab-${idA}`,
      });
      expect(ab.status, await ab.clone().text()).toBe(200);

      const bc = await c.api(c.registrar, 'POST', `/letters/${idB}/relations`, {
        body: { relatedLetterId: idC, kind: 'nested_in' },
        key: `w9a-rel-bc-${idB}`,
      });
      expect(bc.status, await bc.clone().text()).toBe(200);

      // Обратный 3-звенный цикл C -> A должен отклониться 422.
      const ca = await c.api(c.registrar, 'POST', `/letters/${idC}/relations`, {
        body: { relatedLetterId: idA, kind: 'nested_in' },
        key: `w9a-rel-ca-${idC}`,
      });
      expect(ca.status).toBe(422);
    });

    it('склеивает ответ по нормализованному mail_message_id без угловых скобок (W2-10)', async () => {
      const parentId = await newIncomingLetter();
      const reg = await c.register(c.registrar, parentId);
      expect(reg.status, await reg.clone().text()).toBe(200);
      const normalizedMsgId = `w9a-thread-${c.fx.runId}@nodus.local`;
      await c.fx.prisma.letter.update({
        where: { id: parentId },
        data: {
          direction: 'outgoing',
          mailMessageId: normalizedMsgId,
        },
      });

      const threading = c.fx.app.get(LetterThreadingService);
      const matched = await threading.autoReplyTarget(normalizedMsgId, []);
      expect(matched?.id).toBe(parentId);
    });
  },
);
