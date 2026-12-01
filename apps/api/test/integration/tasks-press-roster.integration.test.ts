import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  Permission,
  pressExecuteResultSchema,
  taskDetailSchema,
  taskListItemSchema,
  type PressConfig,
} from '@nodus/contracts';

import { TokenService } from '../../src/modules/auth/token.service.js';
import { setupChatFixture, type ChatTestFixture, type ChatUser } from './chat-fixtures.js';

/**
 * Состав раунда сбора у живой задачи (#434/#965): добавленный соисполнитель
 * получает отметку «ждём», снятый с задачи уходит из кворума и не сохраняет
 * доступ через участие в сборе.
 */
describe.skipIf(!process.env.DATABASE_URL)('tasks press roster (integration)', () => {
  let fx: ChatTestFixture<'alice' | 'bob' | 'carol'>;
  let alice: ChatUser;
  let bob: ChatUser;
  const taskIds: string[] = [];

  const press: PressConfig = {
    sources: [{ kind: 'coexecutors' }],
    quorum: { kind: 'all' },
    order: 'parallel',
    excludeAuthor: true,
  };
  const form = { enabled: true, sections: [{ kind: 'result' as const }] };
  let workflowId: string;
  let completeId: string;
  let originalPress: unknown = null;
  let originalForm: unknown = null;

  beforeAll(async () => {
    fx = await setupChatFixture(['alice', 'bob', 'carol']);
    await fx.prisma.featureFlag.upsert({
      where: { key: 'tasks' },
      update: { enabled: true },
      create: { key: 'tasks', enabled: true },
    });
    const tokens = fx.app.get(TokenService);
    const withCreate = async (u: ChatUser): Promise<ChatUser> => ({
      ...u,
      token: await tokens.signAccessToken(
        {
          id: u.id,
          email: u.email,
          displayName: u.displayName,
          permissions: [Permission.TASK_CREATE],
        },
        'integration-test-session',
      ),
    });
    alice = await withCreate(fx.users.alice);
    bob = await withCreate(fx.users.bob);

    const workflow = await fx.prisma.workflow.findUniqueOrThrow({
      where: { code: 'task.default' },
    });
    workflowId = workflow.id;
    const transition = await fx.prisma.workflowTransition.findFirstOrThrow({
      where: { workflowId, code: 'complete', archivedAt: null },
    });
    completeId = transition.id;
    originalPress = transition.press;
    originalForm = transition.form;
    await fx.prisma.workflowTransition.update({
      where: { id: completeId },
      data: { press: press as never, form: form as never },
    });
  }, 120_000);

  afterAll(async () => {
    if (fx) {
      await fx.prisma.pressRound.deleteMany({ where: { entityId: { in: taskIds } } });
      await fx.prisma.task.deleteMany({ where: { id: { in: taskIds } } });
      await fx.prisma.workflowTransition.update({
        where: { id: completeId },
        data: { press: originalPress as never, form: originalForm as never },
      });
      await fx.cleanup();
    }
  });

  it('добавленный соисполнитель входит в сбор, снятый уходит из кворума', async () => {
    const created = await fx.api(alice, 'POST', '/tasks', {
      body: {
        title: `Состав сбора ${fx.runId}`,
        assigneeId: alice.id,
        coexecutorIds: [bob.id],
      },
      key: `press-roster-create-${fx.runId}`,
    });
    expect(created.status).toBe(201);
    const task = taskListItemSchema.parse(await created.json());
    taskIds.push(task.id);
    const transitions = await fx.api(alice, 'GET', `/tasks/${task.id}/transitions`);
    const start = ((await transitions.json()) as Array<{ id: string; toStageState: string }>).find(
      (transition) => transition.toStageState === 'active',
    );
    await fx.api(alice, 'POST', `/tasks/${task.id}/transitions/${start!.id}`, {
      body: {},
      key: `press-roster-start-${fx.runId}`,
    });

    const added = await fx.api(alice, 'POST', `/tasks/${task.id}/participants`, {
      body: { userId: fx.users.carol.id, role: 'coexecutor' },
      key: `press-roster-add-${fx.runId}`,
    });
    expect(added.status).toBe(201);
    const carolView = taskDetailSchema.parse(
      await (await fx.api(fx.users.carol, 'GET', `/tasks/${task.id}`)).json(),
    );
    expect(carolView.press).toMatchObject({ total: 2, canSubmit: true });

    // Борис пишет результат в карточке — он сразу виден в его отметке,
    // а пустое окно сбора не затирает его (#965).
    const cardResult = await fx.api(bob, 'POST', `/tasks/${task.id}/results`, {
      body: { text: 'Борис из карточки', messageIds: [] },
      key: `press-roster-result-${fx.runId}`,
    });
    expect(cardResult.status).toBe(201);
    const bobView = taskDetailSchema.parse(
      await (await fx.api(bob, 'GET', `/tasks/${task.id}`)).json(),
    );
    expect(bobView.press?.entries.find((entry) => entry.userId === bob.id)?.result?.text).toBe(
      'Борис из карточки',
    );

    // Борис сдаёт, затем убираем ещё ждущую Каролину: в раунде остаётся
    // только сдавший Борис, и снятие само добивает кворум (#965).
    const submitted = await fx.api(bob, 'POST', `/tasks/${task.id}/press/submit`, {
      body: {},
      key: `press-roster-submit-${fx.runId}`,
    });
    expect(submitted.status).toBe(200);
    expect(pressExecuteResultSchema.parse(await submitted.json()).press).toMatchObject({
      pressed: 1,
      total: 2,
      completed: false,
    });

    const removed = await fx.api(
      alice,
      'DELETE',
      `/tasks/${task.id}/participants/${fx.users.carol.id}`,
      {
        key: `press-roster-remove-${fx.runId}`,
      },
    );
    expect(removed.status).toBe(200);
    const after = taskDetailSchema.parse(await removed.json());
    expect(after.stage.systemState).not.toBe('active');
  });
});
