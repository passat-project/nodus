import { describe, expect, it, vi } from 'vitest';
import { TASK_EVENTS, type DomainEvent } from '@nodus/contracts';

import type { ConditionRecordsReader } from '../../custom-fields/ports/condition-records.port.js';
import type { FieldBindingTargetReader } from '../../projects/ports/field-binding-targets.port.js';
import type { TaskOriginReader } from '../../tasks/ports/task-origin-reader.port.js';
import type { ProcessTypesRepository } from '../types/process-types.repository.js';
import type { WorkflowRepository } from '../workflow/workflow.repository.js';
import {
  ProjectCreatedRuleHandler,
  ProjectStageChangedRuleHandler,
  RuleEventWriter,
} from './workflow-rule-events.handler.js';
import type { WorkflowRulesQueue } from './workflow-rules.queue.js';
import type { WorkflowRulesRepository } from './workflow-rules.repository.js';

const P_ID = '11111111-1111-4111-8111-111111111111';
const PT_ID = '22222222-2222-4222-8222-222222222222';
const WF_ID = '33333333-3333-4333-8333-333333333333';
const ST_1 = '44444444-4444-4444-8444-444444444441';
const ST_2 = '44444444-4444-4444-8444-444444444442';
const ST_3 = '44444444-4444-4444-8444-444444444443';

describe('RuleEventWriter: проекты (#856) и одноразовый result_issued (#557)', () => {
  function setup(opts: {
    recordKind: 'project' | 'task';
    rules: { id: string; enabled?: boolean; event: unknown }[];
    stages?: {
      id: string;
      sortOrder: number;
      systemState: string;
      outcome: string | null;
      resultIssued: boolean;
    }[];
  }) {
    const enqueue = vi.fn(async () => undefined);
    const writer = new RuleEventWriter(
      { publishedRules: vi.fn(async () => opts.rules) } as unknown as WorkflowRulesRepository,
      { enqueue } as unknown as WorkflowRulesQueue,
      { workflowIdOf: vi.fn(async () => WF_ID) } as unknown as ProcessTypesRepository,
      {
        findStages: vi.fn(async () => opts.stages ?? []),
        findStageById: vi.fn(async () => null),
      } as unknown as WorkflowRepository,
      {
        selection: vi.fn(async () => ({
          records: [{ kind: opts.recordKind, id: P_ID, typeId: PT_ID, stageId: ST_2, values: {} }],
        })),
      } as unknown as ConditionRecordsReader,
      { originOf: vi.fn(async () => null) } as unknown as TaskOriginReader,
      { setContext: vi.fn(), warn: vi.fn() } as never,
      {
        projectTypes: vi.fn(async () => [{ id: PT_ID, workflowId: WF_ID }]),
      } as unknown as FieldBindingTargetReader,
    );
    return { writer, enqueue };
  }

  it('ProjectCreatedRuleHandler и ProjectStageChangedRuleHandler ставят в очередь правила маршрута проекта', async () => {
    const { writer, enqueue } = setup({
      recordKind: 'project',
      rules: [
        { id: 'r-created', event: { kind: 'record_created' } },
        { id: 'r-stage', event: { kind: 'stage_reached', stageId: ST_2 } },
      ],
    });

    await new ProjectCreatedRuleHandler(writer).handle({
      id: 'e1',
      type: 'project.created',
      actorId: 'u1',
      aggregateType: 'project',
      aggregateId: P_ID,
      payload: { projectId: P_ID },
      createdAt: '2026-12-07T00:00:00.000Z',
    });
    expect(enqueue).toHaveBeenCalledWith([
      expect.objectContaining({ workflowId: WF_ID, ruleIds: ['r-created'], recordKind: 'project' }),
    ]);

    await new ProjectStageChangedRuleHandler(writer).handle({
      id: 'e2',
      type: 'project.stage_changed',
      actorId: 'u1',
      aggregateType: 'project',
      aggregateId: P_ID,
      payload: { projectId: P_ID, fromStageId: ST_1, toStageId: ST_2 },
      createdAt: '2026-12-07T00:00:00.000Z',
    });
    expect(enqueue).toHaveBeenLastCalledWith([
      expect.objectContaining({ workflowId: WF_ID, ruleIds: ['r-stage'], recordKind: 'project' }),
    ]);
  });

  it('result_issued срабатывает при входе «не выдано → выдано» и НЕ повторяется внутри выданной зоны', async () => {
    const stages = [
      { id: ST_1, sortOrder: 0, systemState: 'active', outcome: null, resultIssued: false },
      { id: ST_2, sortOrder: 1, systemState: 'active', outcome: null, resultIssued: true },
      { id: ST_3, sortOrder: 2, systemState: 'active', outcome: null, resultIssued: true },
    ];
    const { writer, enqueue } = setup({
      recordKind: 'task',
      rules: [{ id: 'r-issued', event: { kind: 'result_issued' } }],
      stages,
    });

    const mkStageEvent = (
      fromStageId: string,
      toStageId: string,
    ): DomainEvent<Record<string, unknown>> => ({
      id: `ev-${fromStageId}-${toStageId}`,
      type: TASK_EVENTS.STAGE_CHANGED,
      actorId: 'u1',
      aggregateType: 'task',
      aggregateId: P_ID,
      payload: { taskId: P_ID, fromStageId, toStageId },
      createdAt: '2026-12-07T00:00:00.000Z',
    });

    await writer.write(mkStageEvent(ST_1, ST_2));
    expect(enqueue).toHaveBeenLastCalledWith([expect.objectContaining({ ruleIds: ['r-issued'] })]);

    // Повторный переход между двумя выданными стадиями ST_2 → ST_3 не должен стрелять триггер повторно.
    await writer.write(mkStageEvent(ST_2, ST_3));
    expect(enqueue).toHaveBeenLastCalledWith([]);
  });
});
