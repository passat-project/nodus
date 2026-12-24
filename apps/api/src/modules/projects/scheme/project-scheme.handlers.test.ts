import { describe, expect, it, vi } from 'vitest';
import type { DomainEvent } from '@nodus/contracts';

import {
  ProjectNodeDeletedProjectSchemeHandler,
  ProjectNodeUpdatedProjectSchemeHandler,
  ProjectStageChangedProjectSchemeHandler,
  ProjectUpdatedProjectSchemeHandler,
  TaskStageChangedProjectSchemeHandler,
  TaskUpdatedProjectSchemeHandler,
} from './project-scheme.handlers.js';

const P1 = '11111111-1111-4111-8111-111111111111';
const T1 = '22222222-2222-4222-8222-222222222222';
const N1 = '33333333-3333-4333-8333-333333333333';
const S1 = '44444444-4444-4444-8444-444444444444';
const F1 = '55555555-5555-4555-8555-555555555555';

const ev = (payload: Record<string, unknown>): DomainEvent<Record<string, unknown>> => ({
  id: 'ev-1',
  type: 'test',
  createdAt: new Date().toISOString(),
  actorId: null,
  aggregateType: 'task',
  aggregateId: T1,
  payload,
});

describe('project-scheme.handlers (#38)', () => {
  it('TaskStageChangedProjectSchemeHandler резолвит projectId через TASK_REF_READER, когда его нет в payload', async () => {
    const triggers = { onTaskEvent: vi.fn() };
    const taskRefs = {
      refs: vi.fn(async () => [{ id: T1, name: 'Т1', deleted: false, projectId: P1 }]),
    };
    const handler = new TaskStageChangedProjectSchemeHandler(triggers as never, taskRefs as never);

    await handler.handle(ev({ taskId: T1, toStageId: S1 }));

    expect(taskRefs.refs).toHaveBeenCalledWith([T1]);
    expect(triggers.onTaskEvent).toHaveBeenCalledWith({
      projectId: P1,
      taskId: T1,
      kind: 'stage_changed',
      chain: 0,
    });
  });

  it('TaskUpdatedProjectSchemeHandler извлекает customFieldChanges и резолвит projectId через TASK_REF_READER', async () => {
    const triggers = { onTaskEvent: vi.fn() };
    const taskRefs = {
      refs: vi.fn(async () => [{ id: T1, name: 'Т1', deleted: false, projectId: P1 }]),
    };
    const handler = new TaskUpdatedProjectSchemeHandler(triggers as never, taskRefs as never);

    await handler.handle(ev({ taskId: T1, customFieldChanges: [{ fieldId: F1 }] }));

    expect(triggers.onTaskEvent).toHaveBeenCalledWith({
      projectId: P1,
      taskId: T1,
      kind: 'updated',
      changedFields: new Set([`cf.${F1}`]),
      chain: 0,
    });
  });

  it('ProjectNodeUpdatedProjectSchemeHandler и ProjectUpdatedProjectSchemeHandler передают изменённые поля в триггер', async () => {
    const triggers = { onFolderOrProjectFieldChanged: vi.fn() };
    const nodeHandler = new ProjectNodeUpdatedProjectSchemeHandler(triggers as never);
    const projHandler = new ProjectUpdatedProjectSchemeHandler(triggers as never);

    await nodeHandler.handle(ev({ projectId: P1, nodeId: N1, fields: [`cf.${F1}`] }));
    await projHandler.handle(ev({ projectId: P1, fields: [`cf.${F1}`] }));

    expect(triggers.onFolderOrProjectFieldChanged).toHaveBeenNthCalledWith(1, {
      projectId: P1,
      nodeId: N1,
      changedFields: new Set([`cf.${F1}`]),
      chain: 0,
    });
    expect(triggers.onFolderOrProjectFieldChanged).toHaveBeenNthCalledWith(2, {
      projectId: P1,
      nodeId: null,
      changedFields: new Set([`cf.${F1}`]),
      chain: 0,
    });
  });

  it('ProjectStageChangedProjectSchemeHandler вызывает onProjectStageChanged', async () => {
    const triggers = { onProjectStageChanged: vi.fn() };
    const handler = new ProjectStageChangedProjectSchemeHandler(triggers as never);

    await handler.handle(ev({ projectId: P1, toStageId: S1 }));
    expect(triggers.onProjectStageChanged).toHaveBeenCalledWith({
      projectId: P1,
      toStageId: S1,
      chain: 0,
    });
  });

  it('ProjectNodeDeletedProjectSchemeHandler вызывает onProjectNodeDeleted и пропускает пустой projectId', async () => {
    const triggers = { onProjectNodeDeleted: vi.fn() };
    const handler = new ProjectNodeDeletedProjectSchemeHandler(triggers as never);

    await handler.handle(ev({ projectId: P1, nodeId: N1 }));
    await handler.handle(ev({ nodeId: N1 }));

    expect(triggers.onProjectNodeDeleted).toHaveBeenCalledTimes(1);
    expect(triggers.onProjectNodeDeleted).toHaveBeenCalledWith({ projectId: P1, chain: 0 });
  });

  it('передаёт глубину цепочки via.chain = 2 в триггер при каскадном событии', async () => {
    const triggers = {
      onTaskEvent: vi.fn(),
      onProjectStageChanged: vi.fn(),
      onProjectNodeDeleted: vi.fn(),
    };
    const via = {
      kind: 'rule',
      ruleId: P1,
      ruleName: 'Автопереход',
      sourceKind: 'project',
      sourceId: P1,
      cascade: true,
      chain: 2,
    };

    const taskHandler = new TaskStageChangedProjectSchemeHandler(triggers as never);
    await taskHandler.handle(ev({ projectId: P1, taskId: T1, via }));
    expect(triggers.onTaskEvent).toHaveBeenCalledWith({
      projectId: P1,
      taskId: T1,
      kind: 'stage_changed',
      chain: 2,
    });

    const stageHandler = new ProjectStageChangedProjectSchemeHandler(triggers as never);
    await stageHandler.handle(ev({ projectId: P1, toStageId: S1, via }));
    expect(triggers.onProjectStageChanged).toHaveBeenCalledWith({
      projectId: P1,
      toStageId: S1,
      chain: 2,
    });

    const deletedHandler = new ProjectNodeDeletedProjectSchemeHandler(triggers as never);
    await deletedHandler.handle(ev({ projectId: P1, via }));
    expect(triggers.onProjectNodeDeleted).toHaveBeenCalledWith({ projectId: P1, chain: 2 });
  });
});
