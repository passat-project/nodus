import { vi, type Mock } from 'vitest';

import { TaskWorkflowAdapter } from './task-workflow.adapter.js';

/** Набор моков и экземпляр адаптера, возвращаемый `makeAdapter`. */
export interface AdapterFixture {
  adapter: TaskWorkflowAdapter;
  mover: { apply: Mock; restate: Mock };
  tasks: {
    lock: Mock;
    findWithParticipants: Mock;
    findLiveRoster: Mock;
    idsByStage: Mock;
    idsToRestate: Mock;
    countByStages: Mock;
    updateFields: Mock;
  };
  deciders: { contextFor: Mock; idsForStage: Mock; insertObserverIfAbsent: Mock };
  events: { emit: Mock };
  query: { customFieldsOf: Mock };
  projects: { rolesIn: Mock; usersWithRoles: Mock; numberContext: Mock };
  messages: { countAttachments: Mock; countResultAttachments: Mock };
  press: {
    submittableTransitionIds: Mock;
    hasOpenRound: Mock;
    ensureForStage: Mock;
    viewForRecord: Mock;
  };
  profiles: { filterActiveUserIds: Mock };
}

/** Идентификатор исходной стадии в тестах адаптера. */
export const FROM = '00000000-0000-4000-8000-0000000000a1';
/** Идентификатор целевой стадии в тестах адаптера. */
export const TO = '00000000-0000-4000-8000-0000000000a2';
/** Идентификатор тестовой задачи. */
export const TASK = '00000000-0000-4000-8000-0000000000b1';

/** Базовый снимок задачи с участниками для мок-репозитория. */
export const sampleTask = {
  id: TASK,
  number: 7,
  workflowId: '00000000-0000-4000-8000-0000000000f1',
  stageId: FROM,
  systemState: 'paused',
  creatorId: 'u1',
  assigneeId: 'u2',
  completedAt: null,
  participants: [{ userId: 'u3', role: 'coexecutor' }],
};

/** Базовый снимок фактов гейтов для тестов `TaskWorkflowAdapter`. */
export const sampleFacts = {
  stageId: FROM,
  acceptRequired: false,
  creatorIsAssignee: false,
  openSubtasks: 0,
  reviewSubtasks: 0,
  checklistDone: 0,
  checklistTotal: 0,
  spentMinutes: 0,
  description: '',
  deadline: null,
  assigneeId: 'u2',
  plannedMinutes: null,
  hasResult: false,
  resultMessageIds: [] as string[],
  resultAttachmentIds: [] as string[],
};

/** Собирает экземпляр `TaskWorkflowAdapter` со всеми замоканными зависимостями. */
export function makeAdapter(): AdapterFixture {
  const mover = { apply: vi.fn(async () => void 0), restate: vi.fn(async () => void 0) };
  const tasks = {
    lock: vi.fn(async () => void 0),
    findWithParticipants: vi.fn(async () => sampleTask),
    findLiveRoster: vi.fn(async () => sampleTask),
    idsByStage: vi.fn(),
    idsToRestate: vi.fn(),
    countByStages: vi.fn(async () => [
      { stageId: FROM, count: 2 },
      { stageId: TO, count: 0 },
    ]),
    updateFields: vi.fn(async () => void 0),
  };
  const factRepo = { gateFacts: vi.fn(async () => sampleFacts) };
  const forms = { apply: vi.fn() };
  const messages = {
    countAttachments: vi.fn(async () => 0),
    countResultAttachments: vi.fn(async () => 0),
  };
  const customFields = { definitions: vi.fn(async () => []) };
  const deciders = {
    contextFor: vi.fn(async () => undefined),
    idsForStage: vi.fn(async () => [] as string[]),
    insertObserverIfAbsent: vi.fn(async () => false),
  };
  const events = { emit: vi.fn(async () => void 0) };
  const query = {
    customFieldsOf: vi.fn(async () => new Map([['parent', { f: 'P' }]])),
  };
  const projects = {
    rolesIn: vi.fn(async () => ({})),
    usersWithRoles: vi.fn(async () => [] as string[]),
    numberContext: vi.fn(async () => ({
      projects: [
        {
          id: 'project',
          name: 'Дом',
          typeId: 'pt',
          portfolioId: 'pf',
          values: {},
          createdAt: new Date('2026-01-01T00:00:00Z'),
        },
      ],
      nodes: [
        {
          id: 'node',
          name: 'КЖ-01',
          kindId: 'kind',
          projectId: 'project',
          parentId: null,
          values: {},
          createdAt: new Date('2026-01-01T00:00:00Z'),
        },
      ],
    })),
  };
  const press = {
    submittableTransitionIds: vi.fn(async () => new Set<string>()),
    hasOpenRound: vi.fn(async () => false),
    ensureForStage: vi.fn(async () => void 0),
    viewForRecord: vi.fn(async () => null),
  };
  const profiles = {
    filterActiveUserIds: vi.fn((ids: string[]) => Promise.resolve(ids)),
  };
  const adapter = new TaskWorkflowAdapter(
    { run: vi.fn(async (fn: (t: unknown) => unknown) => fn({})) } as never,
    tasks as never,
    factRepo as never,
    mover as never,
    forms as never,
    messages as never,
    customFields as never,
    { supplement: vi.fn(async (roles: Set<string>) => roles) } as never,
    deciders as never,
    events as never,
    query as never,
    projects as never,
    press as never,
    profiles as never,
  );
  return { adapter, mover, tasks, deciders, events, query, projects, messages, press, profiles };
}
