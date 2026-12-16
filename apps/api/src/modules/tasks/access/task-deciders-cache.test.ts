import { describe, expect, it, vi } from 'vitest';

import type { WorkflowDeciderTransition } from '../../workflows/ports/workflow-rules-reader.port.js';
import { TaskDeciderRecipients } from './task-decider-recipients.service.js';
import { invalidateAllTaskDecidersCaches, TaskDeciders } from './task-deciders.service.js';
import type { DeciderTaskRow } from './task-decider-facts.js';

const FIELD_ID = '00000000-0000-4000-8000-0000000000f9';

function makeEnv(task: DeciderTaskRow) {
  const rules: WorkflowDeciderTransition[] = [
    {
      workflowId: task.workflowId,
      kind: 'transition',
      transitionId: 'tr-1',
      fromStageId: task.stageId,
      toStageId: 'stage-next',
      toStageSystemState: 'active',
      intent: 'action',
      sources: [{ kind: 'field', field: `cf.${FIELD_ID}` }],
    },
  ];
  const org = { managersOf: vi.fn(async () => new Map<string, string>()) };
  const projects = {
    rolesIn: vi.fn(async () => ({}) as Record<string, never>),
    visibilityOf: vi.fn(async (): Promise<'open' | 'secret' | null> => 'open'),
    usersWithRoles: vi.fn(async () => []),
  };
  const customFields = {
    definitions: vi.fn(async () => [{ id: FIELD_ID, type: 'users', settings: {} }]),
  };
  const moduleRef = { get: vi.fn(() => customFields) };
  const profiles = { filterActiveUserIds: vi.fn(async (ids: string[]) => ids) };
  const repository = {
    findCandidates: vi.fn(async () => [task]),
    findTask: vi.fn(async () => task),
    participantIds: vi.fn(async () => [] as string[]),
    findParticipant: vi.fn(async () => false),
    insertObserver: vi.fn(async () => void 0),
  };
  const rulesReader = { deciderTransitions: vi.fn(async () => rules) };
  const recipients = new TaskDeciderRecipients(
    org as never,
    projects as never,
    rulesReader as never,
    moduleRef as never,
    profiles as never,
    repository as never,
  );
  const service = new TaskDeciders(
    org as never,
    projects as never,
    rulesReader as never,
    moduleRef as never,
    recipients,
    repository as never,
  );
  return { service, recipients, repository };
}

describe('TaskDeciders: паритет field и мгновенная инвалидация кэша (#1616)', () => {
  it('resolveIds для поля исключает постановщика и ответственного (паритет с matchesDecider)', async () => {
    const task: DeciderTaskRow = {
      id: 'task-overtime-1',
      workflowId: 'wf-overtime',
      stageId: 'stage-initial',
      systemState: 'backlog',
      creatorId: 'author-1',
      assigneeId: 'assignee-1',
      projectId: null,
      confidential: false,
      customFields: { [FIELD_ID]: ['author-1', 'assignee-1', 'cfo-1'] },
    };
    const { recipients } = makeEnv(task);
    const resolved = await recipients.resolveIds(
      undefined,
      task,
      { kind: 'field', field: `cf.${FIELD_ID}` },
      new Map(),
      new Set([FIELD_ID]),
    );
    expect(resolved).toEqual(['cfo-1']);
  });

  it('invalidateAllTaskDecidersCaches немедленно сбрасывает кэш решающих и кандидатов', async () => {
    const task: DeciderTaskRow = {
      id: 'task-overtime-2',
      workflowId: 'wf-overtime',
      stageId: 'stage-initial',
      systemState: 'backlog',
      creatorId: 'author-1',
      assigneeId: 'author-1',
      projectId: null,
      confidential: false,
      customFields: { [FIELD_ID]: ['cfo-1'] },
    };
    const { service, repository } = makeEnv(task);

    expect(await service.taskIdsFor('cfo-1')).toEqual(['task-overtime-2']);
    expect(repository.findCandidates).toHaveBeenCalledTimes(1);

    // Повторный вызов до инвалидации берётся из кэша.
    expect(await service.taskIdsFor('cfo-1')).toEqual(['task-overtime-2']);
    expect(repository.findCandidates).toHaveBeenCalledTimes(1);

    // После глобального сброса кэша перечитывает свежих кандидатов сразу.
    invalidateAllTaskDecidersCaches(['cfo-1']);
    repository.findCandidates.mockResolvedValueOnce([]);
    expect(await service.taskIdsFor('cfo-1')).toEqual([]);
    expect(repository.findCandidates).toHaveBeenCalledTimes(2);
  });
});
