/* eslint-disable nodus-internal/max-lines-warn -- сквозной интеграционный сценарий исходящих писем #464 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  DELIVERY_METHOD_DICTIONARY_CODE,
  ErrorCode,
  OUTGOING_FIELD_IDS,
  Permission,
  executeLetterTransitionResultSchema,
  letterDetailSchema,
  letterListItemSchema,
  paginatedSchema,
  projectDetailSchema,
  workflowTransitionSchema,
  type LetterDetail,
  type WorkflowTransition,
} from '@nodus/contracts';
import { z } from 'zod';

import { TokenService } from '../../src/modules/auth/token.service.js';
import { LetterFileAccess } from '../../src/modules/correspondence/access/letter-file-access.js';
import { LetterOutgoingMailService } from '../../src/modules/correspondence/mail/letter-outgoing-mail.service.js';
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
const SCAN_DOC = {
  name: 'signed-scan.pdf',
  mime: 'application/pdf',
  bytes: new Uint8Array([37, 80, 68, 70, 45, 49, 46, 53]),
};

/**
 * Сквозной интеграционный тест исходящих писем (#464) на живых HTTP/PG/Redis:
 * - ответ на входящее (наследование, связь `reply_to`, отметка «Ответ: Исх-…»);
 * - видимость черновика (404 чужому, отсутствие в списках и счётчике CRM);
 * - файлы черновика, запрет выхода без документа, заморозка ONLYOFFICE (`LetterFileAccess`);
 * - согласование `all` (0/2 → 1/2 → возврат → 2/2 → автопереход «На подпись»);
 * - конкурентная подпись `any` (первый побеждает, у второго раунд закрыт);
 * - конкурентная регистрация 2 исходящих → соседние номера «Исх» без пропусков;
 * - блок «Отправить по почте» без скана → загрузка скана → `onSent` / `onFailed`;
 * - «Отправлено иначе» и аннулирование (снятие отметки «Ответ: Исх-…»).
 */
describe.skipIf(!process.env.DATABASE_URL)(
  'исходящее письмо: полный маршрут, файлы, подпись, регистрация и отправка (integration, #464)',
  () => {
    let c: CorrespondenceFixture;
    let office: ChatUser;
    let projectId: string;
    let incomingLetterId: string;
    let counterpartyId: string;
    const createdLetterIds: string[] = [];
    const projectIds: string[] = [];

    beforeAll(async () => {
      process.env.MAIL_SMTP_MODE = 'stub';
      c = await setupCorrespondenceFixture();
      // В stub-режиме отправка разрешена без флага `mail-reception`, чтобы тест
      // не запускал фоновое IMAP-соединение во внешнюю сеть.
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
            permissions: [Permission.CORRESPONDENCE_REGISTER, Permission.PROJECT_CREATE],
          },
          'integration-test-session',
        ),
      };
      const typesRes = await c.api(office, 'GET', '/projects/types');
      expect(typesRes.status, await typesRes.clone().text()).toBe(200);
      const projectTypeId = z.array(z.object({ id: z.uuid() })).parse(await typesRes.json())[0]?.id;
      if (!projectTypeId) throw new Error('seed project type missing');
      const prRes = await c.api(office, 'POST', '/projects', {
        body: {
          typeId: projectTypeId,
          code: `OUT-${c.fx.runId}`,
          name: `Исходящие ${c.fx.runId}`,
          managerId: c.employee.id,
        },
        key: `it-out-project-${c.fx.runId}`,
      });
      expect(prRes.status, await prRes.clone().text()).toBe(201);
      projectId = projectDetailSchema.parse(await prRes.json()).id;
      projectIds.push(projectId);

      // Создаём и регистрируем входящее письмо с проектом, на которое будем отвечать.
      const createdIn = await c.createLetter(c.registrar, [PDF_DOC]);
      expect(createdIn.status, await createdIn.clone().text()).toBe(201);
      incomingLetterId = letterDetailSchema.parse(await createdIn.json()).id;
      createdLetterIds.push(incomingLetterId);

      const baseReg = await c.registrationPayload();
      counterpartyId = baseReg.counterpartyId as string;
      const regPayload = { ...baseReg, projectId };
      const regRes = await c.register(c.registrar, incomingLetterId, regPayload);
      expect(regRes.status, await regRes.clone().text()).toBe(200);
      registrationResult.parse(await regRes.json());
      await c.flushLetterEvents(incomingLetterId);
    }, 180_000);

    afterAll(async () => {
      delete process.env.MAIL_SMTP_MODE;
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
      if (projectIds.length > 0) {
        await c.fx.prisma.conversation.deleteMany({
          where: { projectId: { in: projectIds }, type: 'project_channel' },
        });
        await c.fx.prisma.project.deleteMany({ where: { id: { in: projectIds } } });
      }
      await c.cleanup();
    });

    async function detail(user: ChatUser, id: string): Promise<LetterDetail> {
      const res = await c.api(user, 'GET', `/letters/${id}`);
      expect(res.status, await res.clone().text()).toBe(200);
      return letterDetailSchema.parse(await res.json());
    }

    async function transitionsOf(user: ChatUser, id: string): Promise<WorkflowTransition[]> {
      const res = await c.api(user, 'GET', `/letters/${id}/transitions`);
      expect(res.status, await res.clone().text()).toBe(200);
      return z.array(workflowTransitionSchema).parse(await res.json());
    }

    async function uploadFile(
      user: ChatUser,
      letterId: string,
      role: 'main' | 'attachment' | 'signed_scan',
      file = PDF_DOC,
    ): Promise<Response> {
      const form = new FormData();
      form.append('role', role);
      form.append('files', new Blob([file.bytes], { type: file.mime }), file.name);
      return fetch(`${c.fx.baseUrl}/letters/${letterId}/attachments`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${user.token}`,
          'idempotency-key': `it-att-${crypto.randomUUID()}`,
        },
        body: form,
      });
    }

    async function runTransition(
      user: ChatUser,
      letterId: string,
      name: string,
      body: Record<string, unknown> = {},
      key = `it-tr-${crypto.randomUUID()}`,
    ): Promise<Response> {
      const list = await transitionsOf(user, letterId);
      const tr = list.find((t) => t.name === name);
      if (!tr) {
        throw new Error(
          `Переход «${name}» недоступен. Доступные: ${list.map((t) => t.name).join(', ')}`,
        );
      }
      return c.api(user, 'POST', `/letters/${letterId}/transitions/${tr.id}`, { body, key });
    }

    it('сквозной путь: ответ на входящее → черновик/видимость/заморозка → согласование all → подпись any → регистрация → скан и отправка', async () => {
      // 1. Сотрудник (bob) создаёт ответное исходящее на зарегистрированное входящее.
      const createRes = await c.api(c.employee, 'POST', '/letters/outgoing', {
        body: { replyToLetterId: incomingLetterId },
        key: `it-out-create-${crypto.randomUUID()}`,
      });
      expect(createRes.status, await createRes.clone().text()).toBe(201);
      const draft = letterDetailSchema.parse(await createRes.json());
      createdLetterIds.push(draft.id);

      expect(draft.direction).toBe('outgoing');
      expect(draft.stage.systemState).toBe('backlog');
      expect(draft.counterparty?.id).toBe(counterpartyId);
      expect(draft.project?.id).toBe(projectId);
      expect(draft.replyTo?.id).toBe(incomingLetterId);
      expect(draft.subject).toContain('На №');
      expect(draft.access.canEditFiles).toBe(true);
      await c.flushLetterEvents(draft.id);

      // Чужому (resolver и даже канцелярии, пока в «Черновике» backlog) черновик не виден (404).
      const hiddenForResolver = await c.api(c.resolver, 'GET', `/letters/${draft.id}`);
      expect(hiddenForResolver.status).toBe(404);
      const hiddenForRegistrar = await c.api(c.registrar, 'GET', `/letters/${draft.id}`);
      expect(hiddenForRegistrar.status).toBe(404);

      // В счётчике контрагента черновик не числится до регистрации.
      const usageBefore = await c.fx.prisma.counterpartyUsage.findFirst({
        where: { sourceKind: 'letter', sourceId: draft.id },
      });
      expect(usageBefore).toBeNull();

      // 2. Без основного документа выйти из черновика нельзя (LETTER_DOCUMENT_REQUIRED).
      const noDocRes = await runTransition(c.employee, draft.id, 'На согласование', {
        form: {
          fields: {
            customFields: {
              [OUTGOING_FIELD_IDS.approvers]: [c.resolver.id, c.registrar.id],
              [OUTGOING_FIELD_IDS.signers]: [c.resolver.id, c.registrar.id],
            },
          },
        },
      });
      expect(noDocRes.status, await noDocRes.clone().text()).toBe(422);
      expect(((await noDocRes.json()) as { code: string }).code).toBe(
        ErrorCode.LETTER_DOCUMENT_REQUIRED,
      );

      // Загружаем основной документ в черновик — проверяем LetterFileAccess (разморожен для автора).
      const upMain = await uploadFile(c.employee, draft.id, 'main', PDF_DOC);
      expect(upMain.status, await upMain.clone().text()).toBe(200);
      const withMain = letterDetailSchema.parse(await upMain.json());
      const mainFileId = withMain.attachments.find((a) => a.role === 'main')!.fileId;

      const fileAccess = c.fx.app.get(LetterFileAccess);
      const accessInDraft = await fileAccess.check(mainFileId, c.employee.id);
      expect(accessInDraft).toMatchObject({ canView: true, canEdit: true, immutable: false });

      // 3. Отправляем «На согласование» двум согласующим (resolver + registrar).
      const toApproval = await runTransition(c.employee, draft.id, 'На согласование', {
        form: {
          fields: {
            customFields: {
              [OUTGOING_FIELD_IDS.approvers]: [c.resolver.id, c.registrar.id],
              [OUTGOING_FIELD_IDS.signers]: [c.resolver.id, c.registrar.id],
            },
          },
        },
      });
      expect(toApproval.status, await toApproval.clone().text()).toBe(200);
      const onApproval = executeLetterTransitionResultSchema.parse(await toApproval.json()).letter;
      expect(onApproval.stage.name).toBe('На согласовании');
      expect(onApproval.access.canEditFiles).toBe(false);
      expect(onApproval.press?.total).toBe(2);
      expect(onApproval.press?.pressed).toBe(0);

      // После выхода из черновика файл заморожен в LetterFileAccess.
      const accessFrozen = await fileAccess.check(mainFileId, c.employee.id);
      expect(accessFrozen).toMatchObject({ canView: true, canEdit: false, immutable: true });

      // Первый согласующий (resolver) нажимает «Согласовать» → 1/2.
      const press1 = await c.api(c.resolver, 'POST', `/letters/${draft.id}/press/submit`, {
        body: { comment: 'Ок с моей стороны' },
        key: `it-ap1-${crypto.randomUUID()}`,
      });
      expect(press1.status, await press1.clone().text()).toBe(200);
      const afterP1 = executeLetterTransitionResultSchema.parse(await press1.json()).letter;
      expect(afterP1.stage.name).toBe('На согласовании');
      expect(afterP1.press?.pressed).toBe(1);

      // Второй согласующий (registrar) возвращает автору с комментарием.
      const retRes = await runTransition(c.registrar, draft.id, 'Вернуть автору', {
        form: { comment: 'Поправить реквизиты' },
      });
      expect(retRes.status, await retRes.clone().text()).toBe(200);
      const backInDraft = executeLetterTransitionResultSchema.parse(await retRes.json()).letter;
      expect(backInDraft.stage.systemState).toBe('backlog');
      // Для автора карточка и файл снова разморожены; согласующий править черновик не может.
      expect(backInDraft.access.canEditFiles).toBe(false);
      const authorDraftAgain = await detail(c.employee, draft.id);
      expect(authorDraftAgain.access.canEditFiles).toBe(true);
      expect(await fileAccess.check(mainFileId, c.employee.id)).toMatchObject({
        canView: true,
        canEdit: true,
        immutable: false,
      });

      // Снова отправляем на согласование и собираем 2/2 → автопереход «На подпись»
      // (заранее зададим подписантов — resolver и registrar — чтобы гейт пропустил).
      const patchSigners = await c.api(c.employee, 'PATCH', `/letters/${draft.id}`, {
        body: {
          customFields: {
            [OUTGOING_FIELD_IDS.signers]: [c.resolver.id, c.registrar.id],
          },
        },
        key: `it-signers-${crypto.randomUUID()}`,
      });
      expect(patchSigners.status, await patchSigners.clone().text()).toBe(200);

      const toApproval2 = await runTransition(c.employee, draft.id, 'На согласование', {
        form: {
          fields: {
            customFields: {
              [OUTGOING_FIELD_IDS.approvers]: [c.resolver.id, c.registrar.id],
            },
          },
        },
      });
      expect(toApproval2.status, await toApproval2.clone().text()).toBe(200);

      const ap1 = await c.api(c.resolver, 'POST', `/letters/${draft.id}/press/submit`, {
        body: {},
        key: `it-ap2-1-${crypto.randomUUID()}`,
      });
      expect(ap1.status, await ap1.clone().text()).toBe(200);
      const ap2 = await c.api(c.registrar, 'POST', `/letters/${draft.id}/press/submit`, {
        body: {},
        key: `it-ap2-2-${crypto.randomUUID()}`,
      });
      expect(ap2.status, await ap2.clone().text()).toBe(200);
      const onSig = executeLetterTransitionResultSchema.parse(await ap2.json()).letter;
      expect(onSig.stage.name).toBe('На подписи');
      expect(onSig.press?.quorum).toEqual({ kind: 'any' });

      // 4. Запрет обхода: автор (не-подписант) не может подписать (403/409).
      const fakeSign = await c.api(c.employee, 'POST', `/letters/${draft.id}/press/submit`, {
        body: { confirmActor: { method: 'paper' } },
        key: `it-fake-sign-${crypto.randomUUID()}`,
      });
      expect(fakeSign.status).toBeGreaterThanOrEqual(400);

      // Конкурентное подписание: оба подписанта жмут «Подписать» одновременно —
      // ровно один успевает, письмо переходит «На регистрацию».
      const [s1, s2] = await Promise.all([
        c.api(c.resolver, 'POST', `/letters/${draft.id}/press/submit`, {
          body: { confirmActor: { method: 'paper' } },
          key: `it-sign-r-${crypto.randomUUID()}`,
        }),
        c.api(c.registrar, 'POST', `/letters/${draft.id}/press/submit`, {
          body: { confirmActor: { method: 'paper' } },
          key: `it-sign-a-${crypto.randomUUID()}`,
        }),
      ]);
      const okSigns = [s1, s2].filter((r) => r.status === 200);
      expect(okSigns.length).toBe(1);

      const onReg = await detail(c.registrar, draft.id);
      expect(onReg.stage.name).toBe('На регистрации');
      expect(onReg.signMethod).toBe('paper');
      expect([c.resolver.id, c.registrar.id]).toContain(onReg.signedBy?.id);

      // 5. Запрет обхода: автор не может зарегистрировать исходящее (нет права).
      const empTransitions = await transitionsOf(c.employee, draft.id);
      expect(empTransitions.some((t) => t.name === 'Зарегистрировать')).toBe(false);

      // Регистрация канцелярией → номер «Исх-...», стадия «Готово к отправке».
      const regOutRes = await runTransition(c.registrar, draft.id, 'Зарегистрировать');
      expect(regOutRes.status, await regOutRes.clone().text()).toBe(200);
      const readyToSend = executeLetterTransitionResultSchema.parse(await regOutRes.json()).letter;
      expect(readyToSend.regNumber).toMatch(/^Исх-\d{4}\/\d+$/);
      expect(readyToSend.stage.name).toBe('Готово к отправке');
      expect(readyToSend.access.canUploadSignedScan).toBe(true);
      await c.flushLetterEvents(draft.id);

      // Во входящем появилась отметка «Ответ: Исх-...», а в CRM появилась строка использования.
      const incomingAfterReg = await detail(c.employee, incomingLetterId);
      expect(incomingAfterReg.replies?.some((r) => r.id === draft.id)).toBe(true);
      const usageAfter = await c.fx.prisma.counterpartyUsage.findFirst({
        where: { sourceKind: 'letter', sourceId: draft.id },
      });
      expect(usageAfter?.counterpartyId).toBe(counterpartyId);

      // 6. Без скана бумажной подписи «Отправить по почте» блокируется (LETTER_SIGNED_SCAN_REQUIRED).
      const sendNoScan = await runTransition(c.registrar, draft.id, 'Отправить по почте', {
        form: {
          deliveryMail: {
            to: ['partner@example.by'],
            subject: `Письмо ${readyToSend.regNumber}`,
            body: 'Направляем письмо',
            attachmentIds: [withMain.attachments[0]!.id],
          },
        },
      });
      expect(sendNoScan.status).toBe(422);
      expect(((await sendNoScan.json()) as { code: string }).code).toBe(
        ErrorCode.LETTER_SIGNED_SCAN_REQUIRED,
      );

      // Автор не может загрузить скан подписи (только канцелярия).
      const empScan = await uploadFile(c.employee, draft.id, 'signed_scan', SCAN_DOC);
      expect(empScan.status).toBe(409);

      // Канцелярия загружает скан подписи.
      const upScan = await uploadFile(c.registrar, draft.id, 'signed_scan', SCAN_DOC);
      expect(upScan.status, await upScan.clone().text()).toBe(200);
      const withScan = letterDetailSchema.parse(await upScan.json());
      const scanAtt = withScan.attachments.find((a) => a.role === 'signed_scan');
      expect(scanAtt).toBeDefined();

      // «Отправить по почте» → «Отправляется», затем проверяем fail/return и успешный onSent.
      const sendMailRes = await runTransition(c.registrar, draft.id, 'Отправить по почте', {
        form: {
          deliveryMail: {
            to: ['partner@example.by'],
            subject: `Письмо ${readyToSend.regNumber}`,
            body: 'Направляем письмо',
            attachmentIds: [scanAtt!.id],
          },
        },
      });
      expect(sendMailRes.status, await sendMailRes.clone().text()).toBe(200);
      const sending = executeLetterTransitionResultSchema.parse(await sendMailRes.json()).letter;
      expect(sending.stage.name).toBe('Отправляется');

      const mailService = c.fx.app.get(LetterOutgoingMailService);
      // Имитируем провал SMTP → возврат в «Готово к отправке» и сохранение sendError.
      await mailService.onFailed(
        {
          letterId: draft.id,
          actorId: c.registrar.id,
          to: ['partner@example.by'],
          subject: 'test',
          text: 'test',
          attachmentFileIds: [],
        },
        '554 Mailbox unavailable',
      );
      const afterFail = await detail(c.registrar, draft.id);
      expect(afterFail.stage.name).toBe('Готово к отправке');
      expect(afterFail.sendError).toContain('554');

      // Повторно отправляем и подтверждаем доставку onSent → «Отправлено».
      const sendAgain = await runTransition(c.registrar, draft.id, 'Отправить по почте', {
        form: {
          deliveryMail: {
            to: ['partner@example.by'],
            subject: `Письмо ${readyToSend.regNumber}`,
            body: 'Направляем повторно',
            attachmentIds: [scanAtt!.id],
          },
        },
      });
      expect(sendAgain.status, await sendAgain.clone().text()).toBe(200);
      await mailService.onSent(
        {
          letterId: draft.id,
          actorId: c.registrar.id,
          to: ['partner@example.by'],
          subject: 'test',
          text: 'test',
          attachmentFileIds: [],
        },
        { messageId: '<out-464@nodus.local>', accepted: ['partner@example.by'], rejected: [] },
      );
      const sent = await detail(c.employee, draft.id);
      expect(sent.stage.name).toBe('Отправлено');
      expect(sent.sentAt).not.toBeNull();
      expect(sent.sendError).toBeNull();
    }, 60_000);

    it('конкурентная регистрация 2 исходящих, «Отправлено иначе» и аннулирование снимает отметку ответа', async () => {
      // Проверка гейта «У письма указан проект»: без проекта «На подпись» не пускает (409).
      const noProjRes = await c.api(c.employee, 'POST', '/letters/outgoing', {
        body: {
          subject: 'Черновик без проекта',
          counterpartyId,
          customFields: { [OUTGOING_FIELD_IDS.signers]: [c.resolver.id] },
        },
        key: `it-noproj-${crypto.randomUUID()}`,
      });
      expect(noProjRes.status, await noProjRes.clone().text()).toBe(201);
      const noProjId = letterDetailSchema.parse(await noProjRes.json()).id;
      createdLetterIds.push(noProjId);
      expect((await uploadFile(c.employee, noProjId, 'main', PDF_DOC)).status).toBe(200);
      const blockedNoProj = await runTransition(c.employee, noProjId, 'На подпись');
      expect(blockedNoProj.status).toBe(409);
      expect(((await blockedNoProj.json()) as { code: string }).code).toBe(
        ErrorCode.WORKFLOW_TRANSITION_BLOCKED,
      );

      // Создаём 2 исходящих с проектом, доводим до «На регистрацию» через «Подписано на бумаге» канцелярией.
      const makeOnRegistration = async (subject: string, replyTo?: string): Promise<string> => {
        const res = await c.api(c.employee, 'POST', '/letters/outgoing', {
          body: {
            subject,
            counterpartyId,
            projectId,
            ...(replyTo ? { replyToLetterId: replyTo } : {}),
            customFields: { [OUTGOING_FIELD_IDS.signers]: [c.resolver.id] },
          },
          key: `it-pair-${crypto.randomUUID()}`,
        });
        expect(res.status, await res.clone().text()).toBe(201);
        const id = letterDetailSchema.parse(await res.json()).id;
        createdLetterIds.push(id);
        expect((await uploadFile(c.employee, id, 'main', PDF_DOC)).status).toBe(200);
        const toSign = await runTransition(c.employee, id, 'На подпись');
        expect(toSign.status, await toSign.clone().text()).toBe(200);
        const paperRes = await runTransition(c.registrar, id, 'Подписано на бумаге', {
          form: { confirmActor: { method: 'paper', actorUserId: c.resolver.id } },
        });
        expect(paperRes.status, await paperRes.clone().text()).toBe(200);
        return id;
      };

      const [idA, idB] = await Promise.all([
        makeOnRegistration('Исходящее A (иным способом)'),
        makeOnRegistration('Исходящее B (под аннулирование)', incomingLetterId),
      ]);

      // Конкурентная регистрация обоих исходящих — соседние номера без дублей.
      const [regA, regB] = await Promise.all([
        runTransition(c.registrar, idA, 'Зарегистрировать'),
        runTransition(c.registrar, idB, 'Зарегистрировать'),
      ]);
      expect(regA.status, await regA.clone().text()).toBe(200);
      expect(regB.status, await regB.clone().text()).toBe(200);
      const letterA = executeLetterTransitionResultSchema.parse(await regA.json()).letter;
      const letterB = executeLetterTransitionResultSchema.parse(await regB.json()).letter;
      expect(letterA.regNumber).not.toBe(letterB.regNumber);
      const seqA = Number(letterA.regNumber!.split('/')[1]);
      const seqB = Number(letterB.regNumber!.split('/')[1]);
      expect(Math.abs(seqA - seqB)).toBe(1);

      // Отправляем A иным способом (из справочника `delivery-method`).
      const dictRes = await c.api(
        c.registrar,
        'GET',
        `/dictionaries/${DELIVERY_METHOD_DICTIONARY_CODE}/items`,
      );
      expect(dictRes.status).toBe(200);
      const { items } = z
        .object({ items: z.array(z.object({ id: z.uuid(), code: z.string().nullable() })) })
        .parse(await dictRes.json());
      const courier = items.find((i) => i.code === 'courier') ?? items[0]!;
      const otherRes = await runTransition(c.registrar, idA, 'Отправлено иначе', {
        form: {
          deliveryOther: {
            sendMethodId: courier.id,
            sentAt: new Date().toISOString().slice(0, 10),
            note: 'Трек BY123456',
          },
        },
      });
      expect(otherRes.status, await otherRes.clone().text()).toBe(200);
      const sentOther = executeLetterTransitionResultSchema.parse(await otherRes.json()).letter;
      expect(sentOther.stage.name).toBe('Отправлено');
      expect(sentOther.sendMethod?.id).toBe(courier.id);
      expect(sentOther.sendNote).toBe('Трек BY123456');

      // Проверяем, что B появилось в списке `box=outgoing` и в отметке ответа входящего.
      const outList = await c.api(c.employee, 'GET', '/letters?box=outgoing&limit=50');
      expect(outList.status).toBe(200);
      const parsedOut = paginatedSchema(letterListItemSchema).parse(await outList.json());
      expect(parsedOut.items.some((i) => i.id === idB)).toBe(true);

      const inBeforeAnnul = await detail(c.employee, incomingLetterId);
      expect(inBeforeAnnul.replies?.some((r) => r.id === idB)).toBe(true);

      // Аннулируем B → отметка «Ответ: Исх-…» по B исчезает во входящем!
      const annulRes = await runTransition(c.registrar, idB, 'Аннулировать', {
        form: { comment: 'Ошибочная регистрация' },
      });
      expect(annulRes.status, await annulRes.clone().text()).toBe(200);
      const annulled = executeLetterTransitionResultSchema.parse(await annulRes.json()).letter;
      expect(annulled.stage.name).toBe('Аннулировано');
      expect(annulled.closedReason).toBe('Ошибочная регистрация');

      const inAfterAnnul = await detail(c.employee, incomingLetterId);
      expect(inAfterAnnul.replies?.some((r) => r.id === idB)).toBe(false);
    }, 60_000);
  },
);
