import { describe, expect, it, vi } from 'vitest';
import { ErrorCode } from '@nodus/contracts';

import {
  ACT_SIGN,
  baseFacts,
  buildEngine,
  STAGE_ACTIVE,
  STAGE_DONE,
  STAGE_REVIEW,
  stage,
  TR_ACCEPT,
  TR_SUBMIT,
  TX,
  USER,
} from './workflow-engine-fixes.fixture.js';

/**
 * Целевые тесты исправлений движка процессов (#1440):
 * 1. Запрет обхода `decider_vacant` без права `canOverrideGates` (даже с `records`/`formula`).
 * 2. Паритет `approverContext` между `available` и `execute` (учёт `validatorReason` и `conditionsPass`).
 * 3. Паритет `vacancyReasons` в `available`, `execute` (`subject0`) и `executeWorkflowAction` + `canOverride` на действиях.
 * 4. Отсутствие лишних чтений `subject` при `time.mode === 'if_empty'` и пустой форме действия.
 */

describe('WorkflowEngine (#1440): безопасность обхода и паритет проверок', () => {
  it('decider_vacant нельзя обойти без canOverrideGates даже при наличии records-валидатора', async () => {
    const workflow = {
      id: 'wf-1440',
      stages: [stage(STAGE_ACTIVE, 'В работе', 'active'), stage(STAGE_DONE, 'Завершена', 'closed')],
      transitions: [
        {
          id: TR_SUBMIT,
          name: 'Согласовать',
          fromStageId: STAGE_ACTIVE,
          toStageId: STAGE_DONE,
          display: 'primary' as const,
          intent: 'action' as const,
          sortOrder: 0,
          rules: {
            conditions: [{ kind: 'role_in' as const, roles: ['creator'] }],
            validators: [
              {
                kind: 'records' as const,
                title: 'Проверка',
                query: { subject: { kind: 'self' }, where: [], quantifier: 'all' },
                override: { mode: 'default', extraUserIds: [USER.id] },
              },
            ],
            steps: [],
          },
        },
      ],
      actions: [],
    };
    const { engine } = buildEngine(workflow, {
      roles: new Set(['assignee']),
      bypassConditions: true,
      canOverrideGates: false,
      pressTransitionIds: new Set([TR_SUBMIT]),
      vacantDeciderTransitionIds: new Set([TR_SUBMIT]),
    });

    const buttons = await engine.available(TX as never, 't-1', 'task', USER);
    expect(buttons[0]?.blockedBy).toEqual([{ kind: 'decider_vacant' }]);
    expect(buttons[0]?.canOverride).toBe(false);

    await expect(
      engine.execute(
        TX as never,
        't-1',
        'task',
        USER,
        { transitionId: TR_SUBMIT },
        { override: true, reason: 'Попытка без права' },
      ),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
  });

  it('execute не пропускает утверждение при непройденном records-валидаторе целевой кнопки', async () => {
    const workflow = {
      id: 'wf-1440',
      stages: [
        stage(STAGE_ACTIVE, 'В работе', 'active'),
        stage(STAGE_REVIEW, 'На утверждении', 'done'),
        stage(STAGE_DONE, 'Завершена', 'closed'),
      ],
      transitions: [
        {
          id: TR_SUBMIT,
          name: 'Сдать',
          fromStageId: STAGE_ACTIVE,
          toStageId: STAGE_REVIEW,
          display: 'primary' as const,
          intent: 'action' as const,
          sortOrder: 0,
          rules: {
            conditions: [{ kind: 'role_in' as const, roles: ['creator', 'assignee'] }],
            validators: [],
            steps: [
              {
                kind: 'route_if' as const,
                when: 'approver_is_actor' as const,
                toStageId: STAGE_DONE,
              },
            ],
          },
        },
        {
          id: TR_ACCEPT,
          name: 'Утвердить',
          fromStageId: STAGE_REVIEW,
          toStageId: STAGE_DONE,
          display: 'primary' as const,
          intent: 'action' as const,
          sortOrder: 0,
          rules: {
            conditions: [{ kind: 'role_in' as const, roles: ['creator'] }],
            validators: [
              {
                kind: 'records' as const,
                title: 'Все подзадачи приняты',
                query: { subject: { kind: 'self' }, where: [], quantifier: 'all' },
                override: { mode: 'default', extraUserIds: [] },
              },
            ],
            steps: [],
          },
        },
      ],
      actions: [],
    };
    const { engine, adapter } = buildEngine(
      workflow,
      { roles: new Set(['creator']), actsWithoutConditions: false },
      { validatorReason: vi.fn(async () => ({ kind: 'records', title: 'Все подзадачи приняты' })) },
    );

    const buttons = await engine.available(TX as never, 't-1', 'task', USER);
    expect(buttons.find((b) => b.id === TR_SUBMIT)?.toStageId).toBe(STAGE_REVIEW);

    await engine.execute(TX as never, 't-1', 'task', USER, { transitionId: TR_SUBMIT });
    expect(adapter.applyStage).toHaveBeenCalledWith(
      TX,
      't-1',
      expect.objectContaining({ id: STAGE_REVIEW }),
      USER.id,
      expect.anything(),
    );
  });

  it('transitionOptions учитывает conditionsPass при расчёте vacancyReasons и не даёт ложный decider_vacant', async () => {
    const workflow = {
      id: 'wf-1440',
      stages: [stage(STAGE_ACTIVE, 'В работе', 'active'), stage(STAGE_DONE, 'Завершена', 'closed')],
      transitions: [
        {
          id: TR_SUBMIT,
          name: 'Согласовать',
          fromStageId: STAGE_ACTIVE,
          toStageId: STAGE_DONE,
          display: 'primary' as const,
          intent: 'action' as const,
          sortOrder: 0,
          rules: {
            conditions: [
              {
                kind: 'formula' as const,
                formula: { kind: 'literal' as const, value: true },
              },
            ],
            validators: [],
            steps: [],
          },
        },
      ],
      actions: [],
    };
    const { engine } = buildEngine(
      workflow,
      {
        canOverrideGates: true,
        vacantDeciderTransitionIds: new Set([TR_SUBMIT]),
      },
      { conditionPasses: vi.fn(async () => true) },
    );

    const buttons = await engine.available(TX as never, 't-1', 'task', USER);
    expect(buttons[0]?.blockedBy).toEqual([]);
  });

  it('execute оценивает vacancyReasons по subject0 (окно не снимает вакансию)', async () => {
    const workflow = {
      id: 'wf-1440',
      stages: [stage(STAGE_ACTIVE, 'В работе', 'active'), stage(STAGE_DONE, 'Завершена', 'closed')],
      transitions: [
        {
          id: TR_SUBMIT,
          name: 'Согласовать',
          fromStageId: STAGE_ACTIVE,
          toStageId: STAGE_DONE,
          display: 'primary' as const,
          intent: 'action' as const,
          sortOrder: 0,
          form: { enabled: true, sections: [{ kind: 'fields', fields: ['assignee'] }] },
          rules: {
            conditions: [{ kind: 'role_in' as const, roles: ['creator'] }],
            validators: [],
            steps: [],
          },
        },
      ],
      actions: [],
    };
    const { engine, adapter } = buildEngine(workflow);
    adapter.applyForm.mockResolvedValueOnce({
      fields: { assignee: 'u-2' },
      timeEntryId: null,
      result: null,
    });
    adapter.subject
      .mockResolvedValueOnce({
        workflowId: 'wf-1440',
        typeId: 'type-1',
        stageId: STAGE_ACTIVE,
        roles: new Set(['assignee']),
        bypassConditions: false,
        canOverrideGates: true,
        actsWithoutConditions: false,
        vacantDeciderTransitionIds: new Set([TR_SUBMIT]),
        facts: baseFacts,
      })
      .mockResolvedValueOnce({
        workflowId: 'wf-1440',
        typeId: 'type-1',
        stageId: STAGE_ACTIVE,
        roles: new Set(['creator']),
        bypassConditions: false,
        canOverrideGates: true,
        actsWithoutConditions: false,
        vacantDeciderTransitionIds: new Set(),
        facts: baseFacts,
      });

    await expect(
      engine.execute(
        TX as never,
        't-1',
        'task',
        USER,
        { transitionId: TR_SUBMIT },
        { form: { fields: { assigneeId: '00000000-0000-4000-8000-000000000099' } } },
      ),
    ).rejects.toMatchObject({
      code: ErrorCode.WORKFLOW_TRANSITION_BLOCKED,
      details: { reasons: [{ kind: 'decider_vacant' }] },
    });
  });

  it('pressAction проверяет vacancyReasons, отдаёт canOverride в availableActions и не перечитывает subject без формы', async () => {
    const workflow = {
      id: 'wf-1440',
      stages: [stage(STAGE_ACTIVE, 'В работе', 'active')],
      transitions: [],
      actions: [
        {
          id: ACT_SIGN,
          code: null,
          name: 'Подписать',
          stageId: STAGE_ACTIVE,
          display: 'primary' as const,
          intent: 'action' as const,
          sortOrder: 0,
          form: { enabled: false, sections: [] },
          rules: {
            conditions: [{ kind: 'role_in' as const, roles: ['creator'] }],
            validators: [],
            steps: [],
          },
        },
      ],
    };
    const { engine, adapter } = buildEngine(workflow, {
      roles: new Set(['assignee']),
      canOverrideGates: true,
      actsWithoutConditions: false,
      vacantDeciderTransitionIds: new Set([ACT_SIGN]),
    });

    const actions = await engine.availableActions(TX as never, 't-1', 'task', USER);
    expect(actions[0]?.blockedBy).toEqual([{ kind: 'decider_vacant' }]);
    expect(actions[0]?.canOverride).toBe(true);

    adapter.subject.mockClear();
    await expect(
      engine.pressAction(TX as never, 't-1', 'task', USER, ACT_SIGN),
    ).rejects.toMatchObject({
      code: ErrorCode.WORKFLOW_TRANSITION_BLOCKED,
      details: { reasons: [{ kind: 'decider_vacant' }] },
    });
    // Форма не применялась — повторного чтения `adapter.subject` быть не должно.
    expect(adapter.subject).toHaveBeenCalledTimes(1);
  });
});
