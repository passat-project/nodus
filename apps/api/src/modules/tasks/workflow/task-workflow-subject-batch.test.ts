import { describe, expect, it, vi } from 'vitest';

import { buildTaskSubjectsBatch } from './task-workflow-subject-batch.js';

/** Unit-тесты батч-сборки субъектов задач (`buildTaskSubjectsBatch`, #1360). */
describe('buildTaskSubjectsBatch: фильтрация activePress по текущей стадии (#1360)', () => {
  it('передаёт activePress только когда stageId раунда совпадает с текущей стадией задачи (пауза не перекрывается)', async () => {
    const activeStage = '11111111-1111-4111-8111-111111111111';
    const pausedStage = '22222222-2222-4222-8222-222222222222';
    const trPress = '33333333-3333-4333-8333-333333333333';

    const makeTaskRow = (id: string, stageId: string, systemState: string) => ({
      id,
      workflowId: 'wf-1',
      typeId: 'type-1',
      stageId,
      systemState,
      creatorId: 'u-creator',
      assigneeId: 'u-actor',
      projectId: null,
      confidential: false,
      customFields: {},
      participants: [],
    });

    const baseFacts = {
      stageId: activeStage,
      acceptRequired: false,
      creatorIsAssignee: false,
      openSubtasks: 0,
      reviewSubtasks: 0,
      checklistDone: 0,
      checklistTotal: 0,
      spentMinutes: 0,
      description: '',
      deadline: null,
      assigneeId: 'u-actor',
      plannedMinutes: null,
      hasResult: false,
      customFields: {},
      resultMessageIds: [],
      resultAttachmentIds: [],
    };

    const deps = {
      tasks: {
        findManyWithParticipants: vi.fn(async () => [
          makeTaskRow('task-active', activeStage, 'active'),
          makeTaskRow('task-paused', pausedStage, 'paused'),
        ]),
      },
      facts: {
        gateFactsBatch: vi.fn(
          async () =>
            new Map([
              ['task-active', { ...baseFacts, stageId: activeStage }],
              ['task-paused', { ...baseFacts, stageId: pausedStage }],
            ]),
        ),
      },
      customFields: { definitions: vi.fn(async () => []) },
      deciders: { contextFor: vi.fn(async () => null) },
      projects: { rolesIn: vi.fn(async () => ({})) },
      press: {
        openRoundStatesBatch: vi.fn(
          async () =>
            new Map([
              [
                'task-active',
                {
                  hasOpenRound: true,
                  submittableTransitionIds: new Set<string>(),
                  openRound: {
                    stageId: activeStage,
                    transitionId: trPress,
                    transitionName: 'Завершить',
                    pressed: 1,
                    total: 3,
                    canSubmit: false,
                    myState: 'pressed' as const,
                  },
                },
              ],
              [
                'task-paused',
                {
                  hasOpenRound: true,
                  submittableTransitionIds: new Set<string>([trPress]),
                  openRound: {
                    stageId: activeStage,
                    transitionId: trPress,
                    transitionName: 'Завершить',
                    pressed: 1,
                    total: 3,
                    canSubmit: true,
                    myState: 'waiting' as const,
                  },
                },
              ],
            ]),
        ),
      },
      messages: { countResultAttachments: vi.fn(async () => 0) },
    };

    const subjects = await buildTaskSubjectsBatch(
      deps as never,
      {} as never,
      ['task-active', 'task-paused'],
      { id: 'u-actor', permissions: [] },
    );

    expect(subjects.get('task-active')?.activePress).toEqual({
      transitionId: trPress,
      transitionName: 'Завершить',
      pressed: 1,
      total: 3,
      canSubmit: false,
      myState: 'pressed',
    });
    expect(subjects.get('task-paused')?.activePress).toBeUndefined();
    expect(subjects.get('task-paused')?.pressTransitionIds).toBeUndefined();
  });
});
