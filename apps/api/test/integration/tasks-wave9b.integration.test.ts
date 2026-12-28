import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Permission, taskListItemSchema } from '@nodus/contracts';

import { TokenService } from '../../src/modules/auth/token.service.js';
import { setupChatFixture, type ChatTestFixture, type ChatUser } from './chat-fixtures.js';

/**
 * Интеграционная проверка Волны 9B (Part of #1714) на реальной PostgreSQL:
 * - W3-01/W3-06: доступ к чату задачи закрытого проекта и отказ `/join`;
 * - W3-02: запрет закрытой целевой стадии и смены типа при открытом сборе;
 * - W3-03: отказ 422 при циклической `defaultFormula` привязки;
 * - W3-19: `pause`/`resume` таймера без потери накопленных секунд;
 * - W3-23: права на обе стороны, запрет циклов `blocks` и обратных дублей `relates`.
 */
describe.skipIf(!process.env.DATABASE_URL)('Волна 9B — задачи и чат (integration)', () => {
  let fx: ChatTestFixture<'admin' | 'member' | 'outsider'>;
  let admin: ChatUser;
  let member: ChatUser;
  let outsider: ChatUser;

  const projectIds: string[] = [];
  const taskIds: string[] = [];
  const defIds: string[] = [];
  const createTask = async (actor: ChatUser, body: Record<string, unknown>, suffix: string) => {
    const res = await fx.api(actor, 'POST', '/tasks', {
      body,
      key: `w9b-task-${fx.runId}-${suffix}`,
    });
    expect(res.status).toBe(201);
    const created = taskListItemSchema.parse(await res.json());
    taskIds.push(created.id);
    return created;
  };

  beforeAll(async () => {
    fx = await setupChatFixture(['admin', 'member', 'outsider']);
    for (const flag of ['tasks', 'projects', 'chat']) {
      await fx.prisma.featureFlag.upsert({
        where: { key: flag },
        update: { enabled: true },
        create: { key: flag, enabled: true },
      });
    }
    const tokens = fx.app.get(TokenService);
    const mint = async (u: ChatUser, permissions: Permission[]): Promise<ChatUser> => ({
      ...u,
      token: await tokens.signAccessToken(
        { id: u.id, email: u.email, displayName: u.displayName, permissions },
        'w9b-integration-session',
      ),
    });
    admin = await mint(fx.users.admin, [
      Permission.TASK_CREATE,
      Permission.TASK_MANAGE_ANY,
      Permission.PROJECT_CREATE,
      Permission.PROJECT_MANAGE,
      Permission.CUSTOM_FIELD_MANAGE,
      Permission.WORKFLOW_MANAGE,
    ]);
    member = await mint(fx.users.member, [Permission.TASK_CREATE]);
    outsider = await mint(fx.users.outsider, [Permission.TASK_CREATE]);
  }, 120_000);

  afterAll(async () => {
    if (!fx) return;
    // Гасим фоновый outbox (TaskRelationFormulaHandler) до удаления задач, чтобы избежать deadlock.
    await fx.quiesce();
    if (taskIds.length > 0) {
      await fx.prisma.pressRound.deleteMany({ where: { entityId: { in: taskIds } } });
      await fx.prisma.timeEntry.deleteMany({ where: { taskId: { in: taskIds } } });
      await fx.prisma.taskRelation.deleteMany({
        where: { OR: [{ fromTaskId: { in: taskIds } }, { toTaskId: { in: taskIds } }] },
      });
      await fx.prisma.conversation.deleteMany({ where: { taskId: { in: taskIds } } });
      await fx.prisma.task.deleteMany({ where: { id: { in: taskIds } } });
    }
    if (defIds.length > 0) {
      await fx.prisma.fieldDefinition.deleteMany({ where: { id: { in: defIds } } });
    }
    if (projectIds.length > 0) {
      await fx.prisma.project.deleteMany({ where: { id: { in: projectIds } } });
    }
    await fx.cleanup();
  });

  it('W3-01: исключённый из закрытого проекта не читает чат закрытой задачи', async () => {
    const typesRes = await fx.api(admin, 'GET', '/projects/types');
    expect(typesRes.status).toBe(200);
    const projectTypeId = ((await typesRes.json()) as { id: string }[])[0]!.id;

    const projRes = await fx.api(admin, 'POST', '/projects', {
      body: {
        typeId: projectTypeId,
        name: `Секретный ${fx.runId}`,
        code: `W9S-${fx.runId}`,
        visibility: 'secret',
        managerId: admin.id,
        assistantIds: [member.id],
      },
      key: `w9b-proj-${fx.runId}`,
    });
    expect(projRes.status).toBe(201);
    const secretProjectId = ((await projRes.json()) as { id: string }).id;
    projectIds.push(secretProjectId);

    const task = await createTask(
      admin,
      { title: `Секретная задача ${fx.runId}`, projectId: secretProjectId, assigneeId: member.id },
      'secret-chat',
    );
    const convRes = await fx.api(member, 'GET', `/chat/conversations/by-task/${task.id}`);
    expect(convRes.status).toBe(200);
    const conversationId = ((await convRes.json()) as { id: string }).id;

    const sendRes = await fx.api(member, 'POST', `/chat/conversations/${conversationId}/messages`, {
      body: { text: 'Рабочее сообщение' },
      key: `w9b-msg-${fx.runId}`,
    });
    expect(sendRes.status).toBe(201);

    // Переводим задачу в закрытое состояние и снимаем member из проекта —
    // доступ к чату закрывается синхронно (W3-01), без 5-секундного окна кэша.
    await fx.prisma.task.update({ where: { id: task.id }, data: { systemState: 'closed' } });
    await fx.prisma.projectParticipant.deleteMany({
      where: { projectId: secretProjectId, userId: member.id },
    });

    const deniedList = await fx.api(
      member,
      'GET',
      `/chat/conversations/${conversationId}/messages`,
    );
    expect(deniedList.status).toBe(404);

    // Посторонний не может вступить в задачу секретного проекта через /join (W3-06).
    const deniedJoin = await fx.api(
      outsider,
      'POST',
      `/chat/conversations/by-task/${task.id}/join`,
      {
        key: `w9b-join-${fx.runId}`,
      },
    );
    expect([403, 404]).toContain(deniedJoin.status);
  });

  it('W3-02: POST /tasks/:id/type отклоняет закрытую стадию (422) и открытый сбор (409)', async () => {
    const typesRes = await fx.api(admin, 'GET', '/workflows/types?category=task');
    expect(typesRes.status).toBe(200);
    const allTypes = (await typesRes.json()) as { id: string; workflowId: string }[];
    expect(allTypes.length).toBeGreaterThanOrEqual(2);
    const [typeA, typeB] = [allTypes[0]!, allTypes[1]!];

    const stagesB = await fx.prisma.workflowStage.findMany({
      where: { workflowId: typeB.workflowId, archivedAt: null },
      select: { id: true, systemState: true, resultIssued: true },
    });
    const closedStage = stagesB.find((s) => s.systemState === 'closed');
    const openStage = stagesB.find((s) => s.systemState !== 'closed' && !s.resultIssued);
    expect(closedStage).toBeDefined();
    expect(openStage).toBeDefined();

    const task = await createTask(
      admin,
      { title: `Смена типа ${fx.runId}`, typeId: typeA.id, assigneeId: admin.id },
      'type-change',
    );

    const closedRes = await fx.api(admin, 'POST', `/tasks/${task.id}/type`, {
      body: { typeId: typeB.id, stageId: closedStage!.id },
      key: `w9b-tc-closed-${fx.runId}`,
    });
    expect(closedRes.status).toBe(422);

    // Открытый раунд сбора блокирует смену типа с кодом 409.
    const anyTransition = await fx.prisma.workflowTransition.findFirst({
      where: { workflowId: typeA.workflowId },
      select: { id: true, name: true },
    });
    expect(anyTransition).toBeDefined();
    await fx.prisma.pressRound.create({
      data: {
        entityKind: 'task',
        entityId: task.id,
        stageId: task.stage.id,
        transitionId: anyTransition!.id,
        transitionName: anyTransition!.name,
        cycle: 1,
        config: { order: 'parallel', quorum: { kind: 'all' }, sources: [{ kind: 'coexecutors' }] },
        form: { enabled: false, sections: [] },
      },
    });
    const openPressRes = await fx.api(admin, 'POST', `/tasks/${task.id}/type`, {
      body: { typeId: typeB.id, stageId: openStage!.id },
      key: `w9b-tc-press-${fx.runId}`,
    });
    expect(openPressRes.status).toBe(409);
  });

  it('W3-03: циклическая defaultFormula между двумя полями одного типа отклоняется 422', async () => {
    const typesRes = await fx.api(admin, 'GET', '/workflows/types?category=task');
    const targetTypeId = ((await typesRes.json()) as { id: string }[])[0]!.id;

    const createNumDef = async (suffix: string) => {
      const res = await fx.api(admin, 'POST', '/custom-fields/definitions', {
        body: {
          name: `W9B Число ${suffix} ${fx.runId}`,
          type: 'number',
          bindings: {
            processTypeIds: [targetTypeId],
            projectTypeIds: [],
            nodeKindIds: [],
          },
        },
        key: `w9b-cf-${suffix}-${fx.runId}`,
      });
      expect(res.status, await res.clone().text()).toBe(201);
      const def = (await res.json()) as { id: string; number: number };
      defIds.push(def.id);
      return def;
    };

    const defA = await createNumDef('A');
    const defB = await createNumDef('B');

    const okRes = await fx.api(
      admin,
      'PUT',
      `/custom-fields/definitions/${defA.id}/binding-formulas/${targetTypeId}`,
      {
        body: { ast: { kind: 'field', source: { kind: 'self' }, number: defB.number, name: 'B' } },
        key: `w9b-f1-${fx.runId}`,
      },
    );
    expect(okRes.status, await okRes.clone().text()).toBe(200);

    const cycleRes = await fx.api(
      admin,
      'PUT',
      `/custom-fields/definitions/${defB.id}/binding-formulas/${targetTypeId}`,
      {
        body: { ast: { kind: 'field', source: { kind: 'self' }, number: defA.number, name: 'A' } },
        key: `w9b-f2-${fx.runId}`,
      },
    );
    expect(cycleRes.status).toBe(422);
  });

  it('W3-19: pause и resume таймера сохраняют накопленные секунды', async () => {
    const task = await createTask(
      member,
      { title: `Таймер ${fx.runId}`, assigneeId: member.id },
      'timer-aba',
    );
    // Переводим задачу в «В работе» — живой таймер доступен только в active (#1974).
    const trList = (await (
      await fx.api(member, 'GET', `/tasks/${task.id}/transitions`)
    ).json()) as {
      id: string;
      toStageState: string;
    }[];
    const toActive = trList.find((t) => t.toStageState === 'active');
    expect(toActive).toBeTruthy();
    const moveRes = await fx.api(member, 'POST', `/tasks/${task.id}/transitions/${toActive!.id}`, {
      body: {},
      key: `w9b-tactive-${fx.runId}`,
    });
    expect(moveRes.status).toBe(200);

    const startRes = await fx.api(member, 'POST', `/tasks/${task.id}/timer/start`, {
      key: `w9b-tstart-${fx.runId}`,
    });
    expect([200, 201]).toContain(startRes.status);
    const started = (await startRes.json()) as { entryId: string };

    // Имитируем 120 секунд работы до паузы.
    await fx.prisma.timeEntry.update({
      where: { id: started.entryId },
      data: { startedAt: new Date(Date.now() - 120_000) },
    });
    const pauseRes = await fx.api(member, 'POST', '/tasks/timer/pause', {
      key: `w9b-tpause-${fx.runId}`,
    });
    expect(pauseRes.status).toBe(200);
    const paused = (await pauseRes.json()) as { accumulatedSeconds: number; pausedAt: string };
    expect(paused.pausedAt).toBeTruthy();
    expect(paused.accumulatedSeconds).toBeGreaterThanOrEqual(115);

    const resumeRes = await fx.api(member, 'POST', '/tasks/timer/resume', {
      key: `w9b-tresume-${fx.runId}`,
    });
    expect(resumeRes.status).toBe(200);
    const resumed = (await resumeRes.json()) as { accumulatedSeconds: number; pausedAt: null };
    expect(resumed.pausedAt).toBeNull();
    expect(resumed.accumulatedSeconds).toBe(paused.accumulatedSeconds);

    const stopRes = await fx.api(member, 'POST', '/tasks/timer/stop', {
      key: `w9b-tstop-${fx.runId}`,
    });
    expect(stopRes.status).toBe(204);
  });

  it('W3-23: RelationsService запрещает циклы blocks (409), обратные дубли relates и чужую задачу без canEdit (403)', async () => {
    const taskA = await createTask(
      member,
      { title: `Связь A ${fx.runId}`, assigneeId: member.id },
      'rel-a',
    );
    const taskB = await createTask(
      member,
      { title: `Связь B ${fx.runId}`, assigneeId: member.id },
      'rel-b',
    );
    const foreignTask = await createTask(
      outsider,
      { title: `Чужая ${fx.runId}`, assigneeId: outsider.id, observerIds: [member.id] },
      'rel-foreign',
    );

    // Наблюдатель чужой задачи не может ставить направленную зависимость blocks без canEdit (403, W3-23),
    // но может добавить обычную перекрёстную связь relates к видимой задаче (201, #1965).
    const forbiddenOrder = await fx.api(member, 'POST', `/tasks/${taskA.id}/relations`, {
      body: { toTaskId: foreignTask.id, kind: 'blocks' },
      key: `w9b-rel-forb-${fx.runId}`,
    });
    expect(forbiddenOrder.status).toBe(403);

    const allowedRelates = await fx.api(member, 'POST', `/tasks/${taskA.id}/relations`, {
      body: { toTaskId: foreignTask.id, kind: 'relates' },
      key: `w9b-rel-ok-${fx.runId}`,
    });
    expect(allowedRelates.status).toBe(201);

    // Цикл A blocks B → B blocks A отклоняется 409.
    const block1 = await fx.api(member, 'POST', `/tasks/${taskA.id}/relations`, {
      body: { toTaskId: taskB.id, kind: 'blocks' },
      key: `w9b-rel-b1-${fx.runId}`,
    });
    expect(block1.status).toBe(201);
    const blockCycle = await fx.api(member, 'POST', `/tasks/${taskB.id}/relations`, {
      body: { toTaskId: taskA.id, kind: 'blocks' },
      key: `w9b-rel-b2-${fx.runId}`,
    });
    expect(blockCycle.status).toBe(409);

    // Симметричный дубль A relates B + B relates A оставляет одну запись в БД.
    const rel1 = await fx.api(member, 'POST', `/tasks/${taskA.id}/relations`, {
      body: { toTaskId: taskB.id, kind: 'relates' },
      key: `w9b-rel-r1-${fx.runId}`,
    });
    expect(rel1.status).toBe(201);
    const relReverse = await fx.api(member, 'POST', `/tasks/${taskB.id}/relations`, {
      body: { toTaskId: taskA.id, kind: 'relates' },
      key: `w9b-rel-r2-${fx.runId}`,
    });
    expect(relReverse.status).toBe(201);
    const relatesCount = await fx.prisma.taskRelation.count({
      where: {
        kind: 'relates',
        OR: [
          { fromTaskId: taskA.id, toTaskId: taskB.id },
          { fromTaskId: taskB.id, toTaskId: taskA.id },
        ],
      },
    });
    expect(relatesCount).toBe(1);
  });
});
