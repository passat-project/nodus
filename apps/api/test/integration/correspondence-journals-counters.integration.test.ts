import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  OUTGOING_FIELD_IDS,
  Permission,
  createListExportResultSchema,
  executeLetterTransitionResultSchema,
  letterCountersSchema,
  letterDetailSchema,
  letterListItemSchema,
  listResultSchema,
  projectDetailSchema,
  workflowTransitionSchema,
  type WorkflowTransition,
} from '@nodus/contracts';
import { z } from 'zod';

import { TokenService } from '../../src/modules/auth/token.service.js';
import type { ChatUser } from './chat-fixtures.js';
import {
  registrationResult,
  setupCorrespondenceFixture,
  type CorrespondenceFixture,
} from './correspondence-fixtures.js';

const PDF_DOC = {
  name: 'letter.pdf',
  mime: 'application/pdf',
  bytes: new Uint8Array([37, 80, 68, 70, 45, 49, 46, 52]),
};

/**
 * Интеграционный тест журналов и счётчиков корреспонденции (#465) на живых HTTP/PG/Redis:
 * - единый счётчик `GET /letters/counters` == пресет `action_required`;
 * - «Закрытые без регистрации» (`box=new&preset=closed_unregistered`) с `closedReason`;
 * - «Не отвечено» (`preset=unanswered`) уходит сразу после регистрации ответа;
 * - группировка, итоги `count`/`sum` (поручения и часы), сортировка `regNumber`;
 * - секретность: конфиденциальное письмо и чужой черновик не попадают постороннему
 *   в строки, счётчик, итоги и выгрузку CSV (`POST /views/export`).
 */
describe.skipIf(!process.env.DATABASE_URL)(
  'журналы писем, пресеты, счётчики и CSV без утечек (integration, #465)',
  () => {
    let c: CorrespondenceFixture;
    let office: ChatUser;
    let counterpartyId: string;
    let projectId: string;
    const createdLetterIds: string[] = [];

    beforeAll(async () => {
      c = await setupCorrespondenceFixture();
      await c.fx.prisma.featureFlag.upsert({
        where: { key: 'projects' },
        update: { enabled: true },
        create: { key: 'projects', enabled: true },
      });
      const tokens = c.fx.app.get(TokenService);
      office = {
        ...c.registrar,
        token: await tokens.signAccessToken(
          {
            id: c.registrar.id,
            email: c.registrar.email,
            displayName: c.registrar.displayName,
            permissions: [
              Permission.CORRESPONDENCE_REGISTER,
              Permission.CORRESPONDENCE_RESOLVE,
              Permission.CORRESPONDENCE_VIEW_CONFIDENTIAL,
              Permission.PROJECT_CREATE,
            ],
          },
          'integration-test-465',
        ),
      };
      const typesRes = await c.api(office, 'GET', '/projects/types');
      const projectTypeId = z.array(z.object({ id: z.uuid() })).parse(await typesRes.json())[0]!.id;
      const prRes = await c.api(office, 'POST', '/projects', {
        body: {
          typeId: projectTypeId,
          code: `J465-${c.fx.runId}`,
          name: `Журнал ${c.fx.runId}`,
          managerId: c.employee.id,
        },
        key: `it-465-prj-${c.fx.runId}`,
      });
      expect(prRes.status, await prRes.clone().text()).toBe(201);
      projectId = projectDetailSchema.parse(await prRes.json()).id;
      const baseReg = await c.registrationPayload();
      counterpartyId = baseReg.counterpartyId as string;
    }, 180_000);

    afterAll(async () => {
      if (!c) return;
      // Гасим фоновый outbox до ручного удаления писем/проектов (защита от deadlock на teardown).
      await c.fx.quiesce();
      if (createdLetterIds.length > 0) {
        await c.fx.prisma.pressRound.deleteMany({
          where: { entityKind: 'letter', entityId: { in: createdLetterIds } },
        });
        await c.fx.prisma.letterRelation.deleteMany({
          where: {
            OR: [
              { letterId: { in: createdLetterIds } },
              { relatedLetterId: { in: createdLetterIds } },
            ],
          },
        });
      }
      if (projectId) {
        await c.fx.prisma.conversation.deleteMany({
          where: { projectId, type: 'project_channel' },
        });
        await c.fx.prisma.project.deleteMany({ where: { id: projectId } });
      }
      await c.cleanup();
    });

    async function transitionsOf(actor: ChatUser, letterId: string): Promise<WorkflowTransition[]> {
      const res = await c.api(actor, 'GET', `/letters/${letterId}/transitions`);
      expect(res.status, await res.clone().text()).toBe(200);
      return z.array(workflowTransitionSchema).parse(await res.json());
    }

    async function getCounters(actor: ChatUser) {
      const res = await c.api(actor, 'GET', '/letters/counters');
      expect(res.status, await res.clone().text()).toBe(200);
      return letterCountersSchema.parse(await res.json());
    }

    async function getList(actor: ChatUser, qs: string) {
      const res = await c.api(actor, 'GET', `/letters?${qs}`);
      expect(res.status, await res.clone().text()).toBe(200);
      return listResultSchema(letterListItemSchema).parse(await res.json());
    }

    async function uploadMain(actor: ChatUser, letterId: string) {
      const form = new FormData();
      form.append('role', 'main');
      form.append('files', new Blob([PDF_DOC.bytes], { type: PDF_DOC.mime }), PDF_DOC.name);
      const res = await fetch(`${c.fx.baseUrl}/letters/${letterId}/attachments`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${actor.token}`,
          'idempotency-key': `it-465-att-${crypto.randomUUID()}`,
        },
        body: form,
      });
      expect(res.status, await res.clone().text()).toBe(200);
    }

    async function createAndRegisterIncoming(opts: {
      subject: string;
      addresseeId: string;
      confidential?: boolean;
    }): Promise<string> {
      const createdRes = await c.createLetter(office, [PDF_DOC]);
      expect(createdRes.status, await createdRes.clone().text()).toBe(201);
      const id = letterDetailSchema.parse(await createdRes.json()).id;
      createdLetterIds.push(id);
      const baseReg = await c.registrationPayload();
      const regRes = await c.register(office, id, {
        ...baseReg,
        counterpartyId,
        addresseeId: opts.addresseeId,
        subject: opts.subject,
        confidential: opts.confidential ?? false,
      });
      expect(regRes.status, await regRes.clone().text()).toBe(200);
      registrationResult.parse(await regRes.json());
      await c.flushLetterEvents(id);
      return id;
    }

    it('закрытие без регистрации уменьшает newIncoming и переносит письмо в preset=closed_unregistered', async () => {
      const before = await getCounters(office);
      const createdRes = await c.createLetter(office, [PDF_DOC]);
      expect(createdRes.status).toBe(201);
      const id = letterDetailSchema.parse(await createdRes.json()).id;
      createdLetterIds.push(id);
      await c.flushLetterEvents(id);

      const afterCreate = await getCounters(office);
      expect(afterCreate.newIncoming).toBe(before.newIncoming + 1);

      const trs = await transitionsOf(office, id);
      const closeTr = trs.find((t) => t.name.includes('Закрыть'))!;
      const closeRes = await c.api(office, 'POST', `/letters/${id}/transitions/${closeTr.id}`, {
        body: { form: { comment: 'Ошибочная рассылка' } },
        key: `it-465-close-${crypto.randomUUID()}`,
      });
      expect(closeRes.status, await closeRes.clone().text()).toBe(200);
      await c.flushLetterEvents(id);

      const afterClose = await getCounters(office);
      expect(afterClose.newIncoming).toBe(before.newIncoming);

      const activeNew = await getList(office, 'box=new&limit=100');
      expect(activeNew.items.some((i) => i.id === id)).toBe(false);

      const closedList = await getList(office, 'box=new&preset=closed_unregistered&limit=100');
      expect(closedList.items.find((i) => i.id === id)?.closedReason).toBe('Ошибочная рассылка');
    });

    it('счётчик == пресет action_required, unanswered уходит после ответа, группы/итоги/CSV без утечек', async () => {
      const incId = await createAndRegisterIncoming({
        subject: 'Обычный запрос #465',
        addresseeId: c.resolver.id,
      });

      const resolverCounters = await getCounters(c.resolver);
      const resolverActionList = await getList(
        c.resolver,
        'box=incoming&preset=action_required&limit=100',
      );
      expect(resolverCounters.incomingActionRequired).toBe(resolverActionList.items.length);
      expect(resolverActionList.items.find((i) => i.id === incId)?.requiresMyAction).toBe(true);

      const unansweredBefore = await getList(
        c.resolver,
        'box=incoming&preset=unanswered&limit=100',
      );
      expect(unansweredBefore.items.some((i) => i.id === incId)).toBe(true);

      // Ответное исходящее: черновик не виден постороннему, после регистрации снимает «Не отвечено».
      const outCreate = await c.api(c.resolver, 'POST', '/letters/outgoing', {
        body: {
          replyToLetterId: incId,
          projectId,
          subject: 'Ответ на запрос #465',
          customFields: { [OUTGOING_FIELD_IDS.signers]: [c.resolver.id] },
        },
        key: `it-465-out-${crypto.randomUUID()}`,
      });
      expect(outCreate.status, await outCreate.clone().text()).toBe(201);
      const outId = letterDetailSchema.parse(await outCreate.json()).id;
      createdLetterIds.push(outId);

      const empOutDraft = await getList(c.employee, 'box=outgoing&limit=100');
      expect(empOutDraft.items.some((i) => i.id === outId)).toBe(false);

      await uploadMain(c.resolver, outId);
      const trToSign = (await transitionsOf(c.resolver, outId)).find((t) =>
        t.name.includes('подпись'),
      )!;
      expect(
        (
          await c.api(c.resolver, 'POST', `/letters/${outId}/transitions/${trToSign.id}`, {
            body: {},
            key: `it-465-sign-${crypto.randomUUID()}`,
          })
        ).status,
      ).toBe(200);

      const trPaper = (await transitionsOf(office, outId)).find((t) => t.name.includes('бумаге'))!;
      expect(
        (
          await c.api(office, 'POST', `/letters/${outId}/transitions/${trPaper.id}`, {
            body: { form: { confirmActor: { actorUserId: c.resolver.id, method: 'paper' } } },
            key: `it-465-paper-${crypto.randomUUID()}`,
          })
        ).status,
      ).toBe(200);

      const trRegOut = (await transitionsOf(office, outId)).find(
        (t) => t.name === 'Зарегистрировать',
      )!;
      const regOutRes = await c.api(
        office,
        'POST',
        `/letters/${outId}/transitions/${trRegOut.id}`,
        {
          body: {},
          key: `it-465-reg-${crypto.randomUUID()}`,
        },
      );
      expect(regOutRes.status, await regOutRes.clone().text()).toBe(200);
      executeLetterTransitionResultSchema.parse(await regOutRes.json());
      await c.flushLetterEvents(outId);

      const unansweredAfter = await getList(c.resolver, 'box=incoming&preset=unanswered&limit=100');
      expect(unansweredAfter.items.some((i) => i.id === incId)).toBe(false);

      // Конфиденциальное входящее не утекает постороннему в строки, итоги, группы и CSV.
      const confId = await createAndRegisterIncoming({
        subject: 'Секретный договор #465',
        addresseeId: c.resolver.id,
        confidential: true,
      });
      await c.fx.prisma.letter.update({
        where: { id: incId },
        data: { assignmentsTotal: 2, assignmentsClosed: 1, assignmentsSpentMinutes: 120 },
      });
      await c.fx.prisma.letter.update({
        where: { id: confId },
        data: { assignmentsTotal: 5, assignmentsClosed: 0, assignmentsSpentMinutes: 300 },
      });

      const totalsParam = encodeURIComponent(
        JSON.stringify([
          { fn: 'count' },
          { fn: 'sum', field: 'assignmentsCount' },
          { fn: 'sum', field: 'spentMinutes' },
        ]),
      );
      const groupParam = encodeURIComponent(JSON.stringify({ field: 'correspondent' }));
      const empExt = await getList(
        c.employee,
        `box=incoming&counterpartyId=${counterpartyId}&group=${groupParam}&totals=${totalsParam}&limit=100`,
      );
      expect(empExt.items.map((i) => i.id)).toEqual([incId]);
      expect(empExt.groups).toHaveLength(1);
      expect(empExt.groups![0]!.count).toBe(1);
      expect(empExt.totals?.map((t) => t.value)).toEqual([1, 2, 120]);

      const exportRes = await c.api(c.employee, 'POST', '/views/export', {
        body: {
          entity: 'letter',
          scope: { kind: 'journal' },
          filter: [],
          sort: [{ field: 'regNumber', dir: 'desc' }],
          columns: [{ field: 'regNumber' }, { field: 'subject' }, { field: 'assignmentsCount' }],
          letterJournal: { box: 'incoming', counterpartyId },
        },
        key: `it-465-csv-${crypto.randomUUID()}`,
      });
      expect(exportRes.status, await exportRes.clone().text()).toBe(200);
      const exp = createListExportResultSchema.parse(await exportRes.json());
      expect(exp.status).toBe('done');
      if (exp.status === 'done') {
        const csvRes = await fetch(new URL(exp.url, c.fx.baseUrl).toString(), {
          headers: { authorization: `Bearer ${c.employee.token}` },
        });
        expect(csvRes.status).toBe(200);
        const body = await csvRes.text();
        expect(body).toContain('Обычный запрос #465');
        expect(body).not.toContain('Секретный договор #465');
      }
    });
  },
);
