// @vitest-environment jsdom
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { FormulaNode, ProcessType, WorkflowDetail } from '@nodus/contracts';
import { ErrorCode } from '@nodus/contracts';
import { setupServer } from 'msw/node';

import { automationHandlers } from '../features/automation/api/mocks/automation-handlers.js';
import { tasksHandlers } from '../features/tasks/api/mocks/tasks-handlers.js';
import { demoUserCards, userIds } from '../shared/mocks/data/users.js';
import { rememberMockLogin, resetMockLogin } from '../shared/mocks/mock-actor.js';

/**
 * Паритет мок-мира условных веток старта и данных сотрудника с сервером (#1808 §6;
 * размещён в `app/`, т.к. склеивает хендлеры двух фич `automation` + `tasks` по I6):
 * 1) `resolve-creation`: доступ (403), `match_first` по ставке/ролям, маска пресетов без `workflow.manage`;
 * 2) `POST /tasks`: Фаза A (`custom` форма + `required`/`minDate`) и Фаза B (`self`-условие, старт в `done`/`closed`);
 * 3) пиннинг `creationBranchId`: после смены ставки `GET /tasks/:id` и `PATCH /tasks/:id` держат форму ветки;
 * 4) `POST /workflows/:id/publish`: проверка `start_branch_*` (422) и резолв `new:*` → UUID в `createdIds.startBranches`.
 */

const server = setupServer(...automationHandlers, ...tasksHandlers);

const WORK_RATE_LT_ONE: FormulaNode = {
  kind: 'op',
  op: 'lt',
  args: [
    { kind: 'system', source: { kind: 'current_user' }, entity: 'employee', key: 'workRate' },
    { kind: 'literal', value: 1 },
  ],
};

const TITLE_IS_CLOSE: FormulaNode = {
  kind: 'op',
  op: 'eq',
  args: [
    { kind: 'system', source: { kind: 'self' }, entity: 'task', key: 'title' },
    { kind: 'literal', value: 'Срочно закрыть' },
  ],
};

async function jsonPost(url: string, body: unknown) {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

async function jsonPatch(url: string, body: unknown) {
  const response = await fetch(url, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

async function jsonGet(url: string) {
  const response = await fetch(url);
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterAll(() => server.close());

describe('MSW parity: ветки старта, формы и профиль сотрудника (#1808)', () => {
  const savedWorkRates = new Map<string, number | null | undefined>();

  function setWorkRate(userId: string, rate: number | null) {
    const card = demoUserCards.find((u) => u.id === userId)!;
    if (!savedWorkRates.has(userId)) savedWorkRates.set(userId, card.workRate);
    card.workRate = rate;
  }

  afterEach(() => {
    resetMockLogin();
    for (const [userId, rate] of savedWorkRates) {
      const card = demoUserCards.find((u) => u.id === userId);
      if (card) card.workRate = rate ?? null;
    }
    savedWorkRates.clear();
  });

  async function createBranchingType(name: string) {
    resetMockLogin();
    const created = await jsonPost('/api/v1/workflows/types', {
      name,
      category: 'task',
      icon: 'calendar-clock',
      color: 'info',
      base: { kind: 'simple' },
    });
    expect(created.status).toBe(201);
    const type = created.body as unknown as ProcessType;
    const wf = (await jsonGet(`/api/v1/workflows/${type.workflowId}`))
      .body as unknown as WorkflowDetail;
    const initialStage = wf.document.stages.find((s) => s.isInitial)!;
    const activeStage = wf.document.stages.find((s) => s.systemState === 'active')!;
    const closedStage = wf.document.stages.find(
      (s) => s.systemState === 'closed' && s.outcome === 'success',
    )!;
    const reviewStageId = 'new:stage-review';
    const doc = {
      ...wf.document,
      stages: [
        initialStage,
        activeStage,
        closedStage,
        {
          id: reviewStageId,
          code: null,
          name: 'На подтверждении',
          color: 'warning',
          systemState: 'done',
          outcome: null,
          isInitial: false,
          resultIssued: false,
          sortOrder: 0,
        },
      ],
      transitions: [
        ...wf.document.transitions,
        {
          id: 'new:tr-approve',
          code: null,
          name: 'Подтвердить',
          fromStageId: reviewStageId,
          toStageId: closedStage.id,
          display: 'primary',
          intent: 'action',
          sortOrder: 0,
          rules: {
            conditions: [{ kind: 'role_in', roles: ['assignee'] }],
            validators: [],
            steps: [],
          },
          form: { enabled: false, sections: [] },
        },
      ],
      creation: {
        fields: [
          { key: 'deadline', label: null, required: false, preset: null, minDate: 'today' },
          { key: 'description', label: null, required: false, preset: null },
        ],
        chips: [],
      },
      startBranches: [
        {
          id: 'new:branch-part',
          name: 'Неполная ставка',
          toStageId: reviewStageId,
          condition: WORK_RATE_LT_ONE,
          formMode: 'custom',
          form: {
            fields: [
              { key: 'deadline', label: null, required: false, preset: null },
              { key: 'description', label: null, required: true, preset: null },
              { key: 'assignee', label: null, required: false, preset: userIds.klimovich },
            ],
            chips: [],
          },
        },
        {
          id: 'new:branch-self',
          name: 'Сразу закрыть',
          toStageId: closedStage.id,
          condition: TITLE_IS_CLOSE,
          formMode: 'shared',
          form: null,
        },
      ],
    };
    const published = await jsonPost(`/api/v1/workflows/${type.workflowId}/publish`, {
      baseVersion: wf.version,
      document: doc,
      migrations: [],
    });
    expect(published.status, JSON.stringify(published.body)).toBe(200);
    const createdIds = published.body.createdIds as {
      stages: Record<string, string>;
      startBranches: Record<string, string>;
    };
    expect(createdIds.startBranches['new:branch-part']).toBeTruthy();
    expect(createdIds.startBranches['new:branch-self']).toBeTruthy();

    await jsonPatch(`/api/v1/workflows/types/${type.id}`, { creatable: true });
    return {
      typeId: type.id,
      workflowId: type.workflowId,
      initialStageId: initialStage.id,
      reviewStageId: createdIds.stages[reviewStageId]!,
      closedStageId: closedStage.id,
      partBranchId: createdIds.startBranches['new:branch-part']!,
    };
  }

  it('publish отвергает custom-форму с self-условием (422 WORKFLOW_INVALID)', async () => {
    const created = await jsonPost('/api/v1/workflows/types', {
      name: 'Проверка ветки self',
      category: 'task',
      icon: 'calendar-clock',
      color: 'neutral',
      base: { kind: 'simple' },
    });
    const type = created.body as unknown as ProcessType;
    const wf = (await jsonGet(`/api/v1/workflows/${type.workflowId}`))
      .body as unknown as WorkflowDetail;
    const initial = wf.document.stages.find((s) => s.isInitial)!;
    const bad = await jsonPost(`/api/v1/workflows/${type.workflowId}/publish`, {
      baseVersion: wf.version,
      document: {
        ...wf.document,
        startBranches: [
          {
            id: 'new:bad',
            name: 'Плохая ветка',
            toStageId: initial.id,
            condition: TITLE_IS_CLOSE,
            formMode: 'custom',
            form: { fields: [], chips: [] },
          },
        ],
      },
      migrations: [],
    });
    expect(bad.status).toBe(422);
    expect(bad.body.code).toBe(ErrorCode.WORKFLOW_INVALID);
    const problems = (bad.body.details as { problems: { code: string }[] }).problems;
    expect(problems.some((p) => p.code === 'start_branch_custom_form_uses_self')).toBe(true);
  });

  it('resolve-creation проверяет 403, выбирает ветку по ставке и маскирует пресеты без workflow.manage', async () => {
    const setup = await createBranchingType('Переработка resolve');
    await jsonPatch(`/api/v1/workflows/types/${setup.typeId}`, { creatable: false });
    rememberMockLogin('user8@passatproekt.by');
    const denied = await jsonPost(`/api/v1/workflows/types/${setup.typeId}/resolve-creation`, {});
    expect(denied.status).toBe(403);
    expect(denied.body.code).toBe(ErrorCode.PROCESS_TYPE_FORBIDDEN);

    resetMockLogin();
    await jsonPatch(`/api/v1/workflows/types/${setup.typeId}`, { creatable: true });
    setWorkRate(userIds.kuralenya, 0.5);
    rememberMockLogin('user8@passatproekt.by');
    const partRes = await jsonPost(`/api/v1/workflows/types/${setup.typeId}/resolve-creation`, {});
    expect(partRes.status).toBe(200);
    expect(partRes.body.branchId).toBe(setup.partBranchId);
    expect(partRes.body.targetStageId).toBe(setup.reviewStageId);
    const fields = (partRes.body.form as { fields: { key: string; preset: unknown }[] }).fields;
    expect(fields.find((f) => f.key === 'assignee')?.preset).toBe('');

    setWorkRate(userIds.klimovich, 0.5);
    resetMockLogin();
    const adminRes = await jsonPost(`/api/v1/workflows/types/${setup.typeId}/resolve-creation`, {});
    expect(adminRes.status).toBe(200);
    const adminFields = (adminRes.body.form as { fields: { key: string; preset: unknown }[] })
      .fields;
    expect(adminFields.find((f) => f.key === 'assignee')?.preset).toBe(userIds.klimovich);

    setWorkRate(userIds.kuralenya, null);
    rememberMockLogin('user8@passatproekt.by');
    const fullRes = await jsonPost(`/api/v1/workflows/types/${setup.typeId}/resolve-creation`, {});
    expect(fullRes.status).toBe(200);
    expect(fullRes.body.branchId).toBeNull();
    expect(fullRes.body.targetStageId).toBe(setup.initialStageId);
  });

  it('POST /tasks, GET /tasks/:id и PATCH /tasks/:id: Фазы A/B, done/closed и пиннинг ветки после смены ставки', async () => {
    const setup = await createBranchingType('Переработка create');
    setWorkRate(userIds.kuralenya, 0.5);
    rememberMockLogin('user8@passatproekt.by');

    const missingDesc = await jsonPost('/api/v1/tasks', {
      typeId: setup.typeId,
      title: 'Переработка Оли',
      deadline: '2020-01-01T12:00:00.000Z',
    });
    expect(missingDesc.status).toBe(422);
    expect(missingDesc.body.code).toBe(ErrorCode.PROCESS_TYPE_FIELDS_REQUIRED);

    const createdPart = await jsonPost('/api/v1/tasks', {
      typeId: setup.typeId,
      title: 'Переработка Оли',
      deadline: '2020-01-01T12:00:00.000Z',
      description: '3 часа сверх нормы',
    });
    expect(createdPart.status).toBe(201);
    expect((createdPart.body.stage as { id: string; systemState: string }).id).toBe(
      setup.reviewStageId,
    );
    expect((createdPart.body.stage as { systemState: string }).systemState).toBe('done');
    const partTaskId = String(createdPart.body.id);

    setWorkRate(userIds.kuralenya, 1);
    const detail = await jsonGet(`/api/v1/tasks/${partTaskId}`);
    expect(detail.status).toBe(200);
    expect((detail.body.layout as { requiredKeys: string[] }).requiredKeys).toContain(
      'description',
    );

    const cleared = await jsonPatch(`/api/v1/tasks/${partTaskId}`, { description: '' });
    expect(cleared.status).toBe(422);
    expect(cleared.body.code).toBe(ErrorCode.PROCESS_TYPE_FIELDS_REQUIRED);

    const pastDate = await jsonPost('/api/v1/tasks', {
      typeId: setup.typeId,
      title: 'Обычная переработка',
      deadline: '2020-01-01T12:00:00.000Z',
    });
    expect(pastDate.status).toBe(422);
    expect(pastDate.body.code).toBe(ErrorCode.PROCESS_TYPE_DATE_IN_PAST);

    const closedTask = await jsonPost('/api/v1/tasks', {
      typeId: setup.typeId,
      title: 'Срочно закрыть',
    });
    expect(closedTask.status).toBe(201);
    expect((closedTask.body.stage as { id: string; systemState: string }).id).toBe(
      setup.closedStageId,
    );
    const closedDetail = await jsonGet(`/api/v1/tasks/${String(closedTask.body.id)}`);
    expect(closedDetail.body.completedAt).toBeTruthy();
  });
});
