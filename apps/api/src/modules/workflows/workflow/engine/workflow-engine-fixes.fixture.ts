import { vi } from 'vitest';

import type {
  WorkflowActor,
  WorkflowActorSubject,
} from '../../../../core/ports/workflow-entity.port.js';
import type { StepRunner } from '../steps/step-runner.service.js';
import { WorkflowEngine } from './workflow-engine.js';

/** Общие константы и фабрика `WorkflowEngine` для целевых тестов #1440. */
export const TX = { tx: true };
export const STAGE_ACTIVE = '00000000-0000-4000-8000-000000000101';
export const STAGE_REVIEW = '00000000-0000-4000-8000-000000000102';
export const STAGE_DONE = '00000000-0000-4000-8000-000000000103';
export const TR_SUBMIT = '00000000-0000-4000-8000-000000000111';
export const TR_ACCEPT = '00000000-0000-4000-8000-000000000112';
export const ACT_SIGN = '00000000-0000-4000-8000-000000000121';
export const USER: WorkflowActor = { id: 'actor-1', permissions: [] };

export const baseFacts = {
  stageId: STAGE_ACTIVE,
  acceptRequired: false,
  creatorIsAssignee: false,
  openSubtasks: 0,
  reviewSubtasks: 0,
  checklistDone: 0,
  checklistTotal: 0,
  spentMinutes: 0,
  description: '',
  deadline: null,
  assigneeId: 'actor-1',
  plannedMinutes: null,
  hasResult: false,
  resultFileCount: 0,
  customFields: {},
  activeCustomFieldIds: new Set<string>(),
};

/** Фабрика этапа маршрута для тестов движка. */
export const stage = (id: string, name: string, systemState: 'active' | 'done' | 'closed') => ({
  id,
  code: null,
  name,
  systemState,
  archivedAt: null,
  workflowId: 'wf-1440',
  color: 'neutral',
  sortOrder: 0,
  isInitial: id === STAGE_ACTIVE,
  outcome: systemState === 'closed' ? 'success' : null,
});

/** Собирает изолированный `WorkflowEngine` с мок-адаптером и рантаймом условий. */
export function buildEngine(
  workflow: Record<string, unknown>,
  subject: Partial<WorkflowActorSubject> = {},
  conditionsRuntime: Record<string, unknown> = {},
) {
  const adapter = {
    lock: vi.fn(async () => void 0),
    subject: vi.fn(async () => ({
      workflowId: 'wf-1440',
      typeId: 'type-1',
      stageId: STAGE_ACTIVE,
      roles: new Set(['assignee']),
      bypassConditions: false,
      canOverrideGates: false,
      actsWithoutConditions: true,
      facts: baseFacts,
      ...subject,
    })),
    applyStage: vi.fn(async () => void 0),
    applyForm: vi.fn(async () => ({ fields: {}, timeEntryId: null, result: null })),
  };
  const registry = { get: vi.fn(() => adapter) };
  const workflows = { load: vi.fn(async () => structuredClone(workflow)) };
  const records = { insert: vi.fn(async () => void 0) };
  const conditions = {
    runtime: vi.fn(async () => ({
      conditionPasses: vi.fn(async () => false),
      validatorReason: vi.fn(async () => null),
      ...conditionsRuntime,
    })),
  };
  const engine = new WorkflowEngine(
    workflows as never,
    registry as never,
    records as never,
    { nextForType: vi.fn() } as never,
    conditions as never,
    { plan: vi.fn(async () => ({ ok: true, issue: async () => ({}) })) } as never,
    { run: vi.fn().mockResolvedValue([]) } as unknown as StepRunner,
  );
  return { engine, adapter, workflows, records, conditions };
}
