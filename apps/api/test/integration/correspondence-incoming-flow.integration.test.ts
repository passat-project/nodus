/* eslint-disable nodus-internal/max-lines-warn -- сквозной сценарий входящего #463: шесть связанных шагов одной фикстуры */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ErrorCode,
  Permission,
  apiErrorResponseSchema,
  conversationListItemSchema,
  executeLetterTransitionResultSchema,
  executeTransitionResultSchema,
  letterAssignmentsSchema,
  letterDetailSchema,
  messageSchema,
  paginatedSchema,
  projectDetailSchema,
  workflowActionSchema,
  workflowTransitionSchema,
  type ChatMessage,
  type LetterDetail,
  type TaskListItem,
  type WorkflowAction,
  type WorkflowTransition,
} from '@nodus/contracts';
import { z } from 'zod';

import { TokenService } from '../../src/modules/auth/token.service.js';
import { catalogUuid } from '../../src/modules/workflows/catalog/catalog-ids.js';
import type { ChatUser } from './chat-fixtures.js';
import {
  registrationResult,
  setupCorrespondenceFixture,
  type CorrespondenceFixture,
} from './correspondence-fixtures.js';
import { dispatchOwnEvent } from './outbox-test-utils.js';

const FILE = { name: 'scan.pdf', mime: 'application/pdf', bytes: new Uint8Array([37, 80, 68, 70]) };

/** Правило «Все поручения с итогом» (#463): id правила — uuid v5 от кодов каталога. */
const RULE_ALL_DONE = catalogUuid('letter.incoming', 'rule', 'all_assignments_done');

/** ISO-момент срока окна (`z.iso.datetime`), дни вперёд. */
const deadlineIn = (days: number): string => new Date(Date.now() + days * 86_400_000).toISOString();

/**
 * Маршрут входящего письма на живом HTTP (#463): регистрация → «На
 * исполнение» с окном полей резолюции → поручения действием «+ Поручение» →
 * итоги поручений будят правило «Все поручения с итогом» → закрытие без
 * зарегистрированного ответа (обход гейта расписавшим), «Расписать сразу»
 * строками и «Ознакомление» со сбором отметок. Проверяется то, что видит
 * человек: стадии, реквизиты карточки, держатели «требует моего действия»,
 * кнопки, поручения и сообщение шага правила в чате письма.
 */
describe.skipIf(!process.env.DATABASE_URL)(
  'входящее письмо: резолюция, поручения, ознакомление (integration, #463)',
  () => {
    let c: CorrespondenceFixture;
    /** Канцелярия с правом создания проекта (фикстура даёт только регистрацию). */
    let office: ChatUser;
    let projectId: string;
    /** Письмо сквозного сценария 1–4: резолюция → поручения → итоги → закрытие. */
    let flowLetterId: string;
    /** Поручения сквозного сценария: задача и её исполнитель из окна. */
    const assignments: { taskId: string; assigneeId: string; title: string }[] = [];
    const letterIds: string[] = [];
    const projectIds: string[] = [];

    beforeAll(async () => {
      c = await setupCorrespondenceFixture();
      // Поручения — задачи, проект письма — проект: модули за своими флагами.
      for (const flag of ['tasks', 'projects']) {
        await c.fx.prisma.featureFlag.upsert({
          where: { key: flag },
          update: { enabled: true },
          create: { key: flag, enabled: true },
        });
      }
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
      projectId = await createProject();
    }, 180_000);

    afterAll(async () => {
      if (!c) return;
      // Гасим фоновый outbox до ручного удаления писем/проектов (защита от deadlock на teardown).
      await c.fx.quiesce();
      // Свои строки — до уборки фикстуры: задачи и проекты держат пользователей.
      await c.fx.prisma.pressRound.deleteMany({
        where: { entityKind: 'letter', entityId: { in: letterIds } },
      });
      await c.fx.prisma.workflowRuleRun.deleteMany({
        where: { recordKind: 'letter', recordId: { in: letterIds } },
      });
      const taskIds = assignments.map((item) => item.taskId);
      if (taskIds.length > 0) {
        await c.fx.prisma.task.updateMany({
          where: { parentId: { in: taskIds } },
          data: { parentId: null },
        });
        await c.fx.prisma.task.deleteMany({ where: { id: { in: taskIds } } });
      }
      if (projectIds.length > 0) {
        await c.fx.prisma.conversation.deleteMany({
          where: { projectId: { in: projectIds }, type: 'project_channel' },
        });
        await c.fx.prisma.project.deleteMany({ where: { id: { in: projectIds } } });
      }
      await c.cleanup();
    });

    async function createProject(): Promise<string> {
      const typesRes = await c.api(office, 'GET', '/projects/types');
      expect(typesRes.status, await typesRes.clone().text()).toBe(200);
      const typeId = z.array(z.object({ id: z.uuid() })).parse(await typesRes.json())[0]?.id;
      if (!typeId) throw new Error('seed project type missing');
      const res = await c.api(office, 'POST', '/projects', {
        // Шифр — обязательный слот формы типа «Договор» (сид-тип каталога).
        // Руководитель — исполнитель письма: руководство проекта получает
        // роль «постановщик» на задачах проекта (#12), а поручения должны
        // проходить обычный маршрут «сдал исполнитель — утвердил постановщик».
        body: {
          typeId,
          code: `IT-${c.fx.runId}`,
          name: `Письма ${c.fx.runId}`,
          managerId: c.employee.id,
        },
        key: `it-inflow-project-${c.fx.runId}`,
      });
      expect(res.status, await res.clone().text()).toBe(201);
      const project = projectDetailSchema.parse(await res.json());
      projectIds.push(project.id);
      return project.id;
    }

    async function newLetter(): Promise<string> {
      const res = await c.createLetter(c.registrar, [FILE]);
      expect(res.status, await res.clone().text()).toBe(201);
      const id = letterDetailSchema.parse(await res.json()).id;
      letterIds.push(id);
      return id;
    }

    /** Регистрация канцелярией: адресат — фикстурный «решающий». */
    async function registerLetter(letterId: string): Promise<void> {
      const res = await c.register(c.registrar, letterId);
      expect(res.status, await res.clone().text()).toBe(200);
      const { letter } = registrationResult.parse(await res.json());
      expect(letter.addressee?.id).toBe(c.resolver.id);
      await c.flushLetterEvents(letterId);
    }

    async function letterDetail(user: ChatUser, letterId: string): Promise<LetterDetail> {
      const res = await c.api(user, 'GET', `/letters/${letterId}`);
      expect(res.status, await res.clone().text()).toBe(200);
      return letterDetailSchema.parse(await res.json());
    }

    async function letterTransitions(
      user: ChatUser,
      letterId: string,
    ): Promise<WorkflowTransition[]> {
      const res = await c.api(user, 'GET', `/letters/${letterId}/transitions`);
      expect(res.status, await res.clone().text()).toBe(200);
      return z.array(workflowTransitionSchema).parse(await res.json());
    }

    async function letterActions(user: ChatUser, letterId: string): Promise<WorkflowAction[]> {
      const res = await c.api(user, 'GET', `/letters/${letterId}/actions`);
      expect(res.status, await res.clone().text()).toBe(200);
      return z.array(workflowActionSchema).parse(await res.json());
    }

    /** Нажать кнопку маршрута письма по имени; ответ — карточка после перехода. */
    async function executeLetter(
      user: ChatUser,
      letterId: string,
      name: string,
      body: Record<string, unknown>,
    ): Promise<LetterDetail> {
      const button = (await letterTransitions(user, letterId)).find((item) => item.name === name);
      expect(button, `кнопка «${name}»`).toBeDefined();
      const res = await c.api(user, 'POST', `/letters/${letterId}/transitions/${button!.id}`, {
        body,
        key: `it-inflow-${crypto.randomUUID()}`,
      });
      expect(res.status, await res.clone().text()).toBe(200);
      return executeLetterTransitionResultSchema.parse(await res.json()).letter;
    }

    /** Нажать действие письма (без смены статуса) по имени. */
    async function pressLetterAction(
      user: ChatUser,
      letterId: string,
      name: string,
      body: Record<string, unknown>,
    ): Promise<LetterDetail> {
      const action = (await letterActions(user, letterId)).find((item) => item.name === name);
      expect(action, `действие «${name}»`).toBeDefined();
      const res = await c.api(user, 'POST', `/letters/${letterId}/actions/${action!.id}/press`, {
        body,
        key: `it-inflow-${crypto.randomUUID()}`,
      });
      expect(res.status, await res.clone().text()).toBe(200);
      return executeLetterTransitionResultSchema.parse(await res.json()).letter;
    }

    async function pressTask(
      user: ChatUser,
      taskId: string,
      name: string,
      body: Record<string, unknown> = {},
    ): Promise<TaskListItem> {
      const listRes = await c.api(user, 'GET', `/tasks/${taskId}/transitions`);
      expect(listRes.status, await listRes.clone().text()).toBe(200);
      const buttons = z.array(workflowTransitionSchema).parse(await listRes.json());
      const button = buttons.find((item) => item.name === name);
      expect(
        button,
        `кнопка «${name}» задачи; доступны: ${buttons.map((item) => item.name).join(', ')}`,
      ).toBeDefined();
      const res = await c.api(user, 'POST', `/tasks/${taskId}/transitions/${button!.id}`, {
        body,
        key: `it-inflow-task-${crypto.randomUUID()}`,
      });
      expect(res.status, await res.clone().text()).toBe(200);
      return executeTransitionResultSchema.parse(await res.json()).task;
    }

    /** Довезти события задачи до обработчиков: правила слушают outbox (#448). */
    async function flushTaskEvents(taskId: string): Promise<void> {
      const events = await c.fx.prisma.event.findMany({
        where: { aggregateType: 'task', aggregateId: taskId },
        select: { id: true },
      });
      for (const event of events) await dispatchOwnEvent(c.dispatcher, c.fx.prisma, event.id);
    }

    /** Поручение до итога своим маршрутом: исполнитель сдаёт, постановщик утверждает. */
    async function closeAssignment(
      assignee: ChatUser,
      taskId: string,
      resultText: string,
    ): Promise<void> {
      const started = await pressTask(assignee, taskId, 'Взять в работу');
      expect(started.stage.name).toBe('В работе');
      const submitted = await pressTask(assignee, taskId, 'Завершить', {
        form: { result: { text: resultText, messageIds: [] } },
      });
      expect(submitted.stage.name).toBe('На утверждении');
      // Постановщик поручения — исполнитель письма (нажимал «+ Поручение»).
      const accepted = await pressTask(c.employee, taskId, 'Утвердить');
      expect(accepted.stage.name).toBe('Завершена');
      await flushTaskEvents(taskId);
    }

    /** Ждать исполнения правила: воркер очереди — отдельный цикл, опрос журнала. */
    async function waitForRule(letterId: string, ruleId: string): Promise<void> {
      const deadline = Date.now() + 20_000;
      let last: unknown = 'нет запуска';
      while (Date.now() < deadline) {
        const run = await c.fx.prisma.workflowRuleRun.findFirst({
          where: { recordKind: 'letter', recordId: letterId, ruleId },
          orderBy: { createdAt: 'desc' },
        });
        if (run?.status === 'done') return;
        if (run?.status === 'failed') {
          throw new Error(`Правило ${ruleId} упало: ${JSON.stringify(run.reason)}`);
        }
        if (run) last = { status: run.status, reason: run.reason };
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      throw new Error(`Правило ${ruleId} не выполнилось за 20 с: ${JSON.stringify(last)}`);
    }

    async function letterChatMessages(letterId: string): Promise<ChatMessage[]> {
      const conversationRes = await c.api(
        c.employee,
        'GET',
        `/chat/conversations/by-letter/${letterId}`,
      );
      expect(conversationRes.status, await conversationRes.clone().text()).toBe(200);
      const conversation = conversationListItemSchema.parse(await conversationRes.json());
      const res = await c.api(
        c.employee,
        'GET',
        `/chat/conversations/${conversation.id}/messages?limit=50`,
      );
      expect(res.status, await res.clone().text()).toBe(200);
      return paginatedSchema(messageSchema).parse(await res.json()).items;
    }

    it('1. «На исполнение»: окно полей пишет резолюцию, стадия «Расписывается», держатель — исполнитель', async () => {
      flowLetterId = await newLetter();
      await registerLetter(flowLetterId);

      const resolution = `Рассмотреть и доложить ${c.fx.runId}`;
      const letter = await executeLetter(c.resolver, flowLetterId, 'На исполнение', {
        form: {
          fields: {
            resolution,
            executorId: c.employee.id,
            projectId,
            deadline: deadlineIn(7),
          },
        },
      });
      expect(letter.stage.name).toBe('Расписывается');
      expect(letter.executor?.id).toBe(c.employee.id);
      expect(letter.resolver?.id).toBe(c.resolver.id);
      expect(letter.resolution).toBe(resolution);
      expect(letter.resolvedAt).not.toBeNull();
      expect(letter.project?.id).toBe(projectId);
      expect(letter.responseDeadline).not.toBeNull();

      // Держатели «требует моего действия» — проекция по событиям письма.
      await c.flushLetterEvents(flowLetterId);
      const fresh = await letterDetail(c.resolver, flowLetterId);
      expect(fresh.awaiting.map((person) => person.id)).toEqual([c.employee.id]);
    });

    it('2. «+ Поручение» дважды: два поручения с названиями из окна, «Поручения расписаны» → «В работе»', async () => {
      const rows = [
        { title: `Подготовить ответ ${c.fx.runId}`, assigneeId: c.registrar.id },
        { title: `Собрать документы ${c.fx.runId}`, assigneeId: c.resolver.id },
      ];
      for (const row of rows) {
        const letter = await pressLetterAction(c.employee, flowLetterId, 'Создать поручение', {
          form: { steps: { add_assignment: { task: row } } },
        });
        expect(letter.stage.name).toBe('Расписывается');
      }
      await c.flushLetterEvents(flowLetterId);

      const res = await c.api(c.employee, 'GET', `/letters/${flowLetterId}/assignments`);
      expect(res.status, await res.clone().text()).toBe(200);
      const list = letterAssignmentsSchema.parse(await res.json());
      // Порядок поручений — (created_at, id): одна транзакция даёт один
      // created_at, поэтому сверяем набор, а не последовательность.
      expect(list.items.map((item) => item.title).sort()).toEqual(
        rows.map((row) => row.title).sort(),
      );
      expect(list.closed).toBe(0);
      for (const item of list.items) {
        const row = rows.find((candidate) => candidate.title === item.title);
        if (!row) throw new Error(`Неожиданное поручение: ${item.title}`);
        assignments.push({ taskId: item.taskId, assigneeId: row.assigneeId, title: item.title });
      }

      const letter = await executeLetter(c.employee, flowLetterId, 'Поручения расписаны', {});
      expect(letter.stage.name).toBe('В работе');
    });

    it('3. Итоги обоих поручений: правило ведёт письмо в «Ждёт закрытия», в чате — сообщение шага с итогом', async () => {
      for (const [index, item] of assignments.entries()) {
        const assignee = item.assigneeId === c.registrar.id ? c.registrar : c.resolver;
        await closeAssignment(assignee, item.taskId, `Итог поручения ${index + 1} ${c.fx.runId}`);
      }
      await waitForRule(flowLetterId, RULE_ALL_DONE);
      await c.flushLetterEvents(flowLetterId);

      const letter = await letterDetail(c.resolver, flowLetterId);
      expect(letter.stage.name).toBe('Ждёт закрытия');
      // Закрывает письмо только расписавший — он и ждёт кнопку.
      expect(letter.awaiting.map((person) => person.id)).toEqual([c.resolver.id]);

      const messages = await letterChatMessages(flowLetterId);
      const results = messages.flatMap((message) =>
        message.block?.kind === 'step_message' && message.block.eventResult
          ? [message.block.eventResult]
          : [],
      );
      expect(
        results.length,
        `сообщение шага правила в чате письма; виды сообщений в ленте: ${JSON.stringify(
          messages.map((message) => message.kind),
        )}`,
      ).toBeGreaterThanOrEqual(1);
      const snapshot = results[0]!;
      expect(assignments.map((item) => item.taskId)).toContain(snapshot.taskId);
      expect(snapshot.stageName).toBe('Завершена');
      expect(snapshot.outcome).toBe('success');
      expect(snapshot.text).toContain('Итог поручения');
    });

    it('4. «Закрыто: ответ направлен» без ответа: расписавший проходит с причиной обхода, постороннему кнопки нет', async () => {
      const buttons = await letterTransitions(c.resolver, flowLetterId);
      const close = buttons.find((item) => item.name === 'Закрыто: ответ направлен');
      expect(close, 'кнопка закрытия расписавшему').toBeDefined();
      // Гейт «Есть зарегистрированный ответ» не пройден: ответа нет.
      expect(close!.blockedBy.map((reason) => reason.kind)).toContain('records');
      expect(close!.canOverride).toBe(true);

      // Посторонний (без роли письма) кнопки не видит и нажать её не может.
      const strangerButtons = await letterTransitions(c.employee, flowLetterId);
      expect(strangerButtons.map((item) => item.name)).not.toContain('Закрыто: ответ направлен');
      const direct = await c.api(
        c.employee,
        'POST',
        `/letters/${flowLetterId}/transitions/${close!.id}`,
        {
          body: { override: true, reason: 'Обойду гейт' },
          key: `it-inflow-direct-${c.fx.runId}`,
        },
      );
      expect(direct.status, await direct.clone().text()).toBe(409);
      expect(apiErrorResponseSchema.parse(await direct.json()).code).toBe(
        ErrorCode.WORKFLOW_TRANSITION_NOT_ALLOWED,
      );

      const letter = await executeLetter(c.resolver, flowLetterId, 'Закрыто: ответ направлен', {
        override: true,
        reason: 'Ответ направим без регистрации (проба обхода)',
      });
      expect(letter.stage.name).toBe('Закрыто: ответ направлен');
    });

    it('5. «Расписать сразу» строками: по задаче на строку, письмо «В работе»', async () => {
      const letterId = await newLetter();
      await registerLetter(letterId);
      const rows = [
        {
          title: `Расписать: ответ ${c.fx.runId}`,
          assigneeId: c.registrar.id,
          deadline: deadlineIn(3),
        },
        { title: `Расписать: документы ${c.fx.runId}`, assigneeId: c.employee.id },
      ];
      const letter = await executeLetter(c.resolver, letterId, 'Расписать сразу', {
        form: {
          fields: {
            resolution: `Расписать сразу ${c.fx.runId}`,
            projectId,
            deadline: deadlineIn(5),
          },
          steps: { distribute_now: { rows } },
        },
      });
      expect(letter.stage.name).toBe('В работе');
      // «Расписать сразу» делает нажавшего и расписавшим, и исполнителем письма.
      expect(letter.resolver?.id).toBe(c.resolver.id);
      expect(letter.executor).toBeNull();

      const res = await c.api(c.resolver, 'GET', `/letters/${letterId}/assignments`);
      expect(res.status, await res.clone().text()).toBe(200);
      const list = letterAssignmentsSchema.parse(await res.json());
      expect(list.items.map((item) => item.title).sort()).toEqual(
        rows.map((row) => row.title).sort(),
      );
      for (const item of list.items) {
        const row = rows.find((candidate) => candidate.title === item.title);
        if (!row) throw new Error(`Неожиданное поручение: ${item.title}`);
        assignments.push({ taskId: item.taskId, assigneeId: row.assigneeId, title: item.title });
      }
    });

    it('6. «Для ознакомления» двоим: сбор отметок — после первой «Ознакомление», после второй «Ознакомлены»', async () => {
      const letterId = await newLetter();
      await registerLetter(letterId);
      const firstReader = c.employee;
      const secondReader = c.registrar;
      const letter = await executeLetter(c.resolver, letterId, 'Для ознакомления', {
        form: { fields: { readerIds: [firstReader.id, secondReader.id] } },
      });
      expect(letter.stage.name).toBe('Ознакомление');
      expect(letter.readers.map((person) => person.id).sort()).toEqual(
        [firstReader.id, secondReader.id].sort(),
      );
      expect(letter.press).toMatchObject({ total: 2, pressed: 0, completed: false });

      const first = await c.api(firstReader, 'POST', `/letters/${letterId}/press/submit`, {
        body: {},
        key: `it-inflow-press-${crypto.randomUUID()}`,
      });
      expect(first.status, await first.clone().text()).toBe(200);
      const afterFirst = executeLetterTransitionResultSchema.parse(await first.json()).letter;
      expect(afterFirst.stage.name).toBe('Ознакомление');
      expect(afterFirst.press).toMatchObject({ pressed: 1, total: 2, completed: false });

      const second = await c.api(secondReader, 'POST', `/letters/${letterId}/press/submit`, {
        body: {},
        key: `it-inflow-press-${crypto.randomUUID()}`,
      });
      expect(second.status, await second.clone().text()).toBe(200);
      const afterSecond = executeLetterTransitionResultSchema.parse(await second.json()).letter;
      expect(afterSecond.stage.name).toBe('Ознакомлены');
      expect(afterSecond.press).toMatchObject({ pressed: 2, completed: true });
    });
  },
);
