// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TaskDetail, WorkflowDetail } from '@nodus/contracts';

type WorkflowDocStage = WorkflowDetail['document']['stages'][number];

import { filterSelectableChangeTypeStages, issuedStageIdsOf } from './task-change-type-dialog.js';
import { TaskFields } from './task-fields.js';
import type { TaskCardLayoutView } from '../lib/task-card-type-layout.js';

const workflowMock = vi.fn();

vi.mock('../../../shared/workflow/workflow-api.js', () => ({
  useWorkflowDetail: (id: string | null) => workflowMock(id),
}));

vi.mock('../../../shared/api/projects-available.js', () => ({
  projectsAvailable: () => false,
}));

vi.mock('./task-field-editors.js', () => ({
  TaskDeadlineField: () => <span>deadline</span>,
  TaskPlannedField: () => <span>planned</span>,
  TaskPriorityField: () => <span>priority</span>,
}));

vi.mock('./task-people-field.js', () => ({
  TaskAssigneeField: () => <span>assignee</span>,
  TaskPeopleField: () => <span>people</span>,
}));

vi.mock('./task-project-field.js', () => ({
  TaskProjectField: () => <span>project</span>,
}));

vi.mock('./task-parent-field.js', () => ({
  TaskParentField: () => <span>parent</span>,
}));

vi.mock('./task-stage-controls.js', () => ({
  TaskStageField: () => <span>stage</span>,
}));

vi.mock('./task-time.js', () => ({
  TaskSpentField: () => <span>spent</span>,
}));

const makeStage = (
  patch: Partial<WorkflowDocStage> & { id: string; name: string },
): WorkflowDocStage => ({
  code: patch.id,
  color: 'neutral',
  isInitial: false,
  sortOrder: 0,
  systemState: 'active',
  outcome: null,
  resultIssued: false,
  ...patch,
});

const BASE_TASK: TaskDetail = {
  id: 'task-1',
  number: 42,
  title: 'Разработка комплекта',
  description: '',
  workflowId: 'wf-1',
  type: {
    id: 'type-1',
    code: 'kit',
    name: 'Разработка комплекта',
    category: 'task',
    icon: 'file',
    color: 'neutral',
  },
  stage: { id: 'st-work', name: 'В работе', order: 1, systemState: 'active', color: 'info' },
  personalStageId: null,
  priority: 'normal',
  deadline: null,
  creator: { id: 'u1', displayName: 'Иванов', avatarUrl: null },
  assignee: { id: 'u2', displayName: 'Петров', avatarUrl: null },
  participants: [],
  observers: [],
  project: null,
  parentId: null,
  parentNumber: null,
  parentTitle: null,
  parentStageName: null,
  nodeId: null,
  spentMinutes: 0,
  plannedMinutes: null,
  commentsCount: 0,
  attachmentsCount: 0,
  checklistDone: 0,
  checklistTotal: 0,
  source: { kind: 'manual' },
  customFields: {},
  updatedAt: '2026-12-27T10:00:00.000Z',
  createdAt: '2026-12-27T09:00:00.000Z',
  completedAt: null,
  checklist: [],
  attachments: [],
  result: null,
  resultsCount: 0,
  chain: [],
  fieldLocks: [],
  stageReadOnlyKeys: [],
  access: {
    canEdit: true,
    canManageParticipants: true,
    canLogTime: true,
    canCheck: true,
    canDelete: true,
    canUploadAttachments: true,
  },
} as unknown as TaskDetail;

/** Unit-тесты фильтрации стадий и блокировки смены типа задачи (#1916, W1-02-3). */
describe('Смена типа задачи: фильтрация стадий и запрет на issued/readOnly (#1916, W1-02-3)', () => {
  afterEach(cleanup);
  it('filterSelectableChangeTypeStages исключает closed, resultIssued и все стадии после выдачи', () => {
    const stages = [
      makeStage({
        id: 'st-new',
        name: 'Новая',
        sortOrder: 0,
        systemState: 'backlog',
        isInitial: true,
      }),
      makeStage({ id: 'st-work', name: 'В работе', sortOrder: 1, systemState: 'active' }),
      makeStage({
        id: 'st-issued',
        name: 'Выдано в печать',
        sortOrder: 2,
        systemState: 'done',
        resultIssued: true,
      }),
      makeStage({ id: 'st-post', name: 'После выдачи', sortOrder: 3, systemState: 'active' }),
      makeStage({
        id: 'st-done',
        name: 'Завершено',
        sortOrder: 4,
        systemState: 'closed',
        outcome: 'success',
      }),
      makeStage({
        id: 'st-cancel',
        name: 'Отменено',
        sortOrder: 5,
        systemState: 'closed',
        outcome: 'cancelled',
      }),
    ];

    expect([...issuedStageIdsOf(stages)]).toEqual(['st-issued', 'st-post', 'st-done']);
    expect(filterSelectableChangeTypeStages(stages).map((s) => s.id)).toEqual([
      'st-new',
      'st-work',
    ]);
  });

  it('TaskFields скрывает кнопку смены типа, если текущая стадия имеет resultIssued или stageReadOnlyKeys', () => {
    const layout = {
      isRequired: () => false,
      roleLabel: (role: string) => role,
      blockVisible: () => true,
    } as unknown as TaskCardLayoutView;

    // Кейс 1: стадия с stageReadOnlyKeys → кнопка смены типа не рендерится.
    workflowMock.mockReturnValue({ data: undefined, isLoading: false });
    const { rerender } = render(
      <TaskFields task={{ ...BASE_TASK, stageReadOnlyKeys: ['deadline'] }} layout={layout} />,
    );
    expect(screen.queryByRole('button', { name: /Сменить тип/i })).toBeNull();

    // Кейс 2: текущая стадия отмечена resultIssued в маршруте → кнопка смены типа не рендерится.
    workflowMock.mockReturnValue({
      isLoading: false,
      data: {
        document: {
          stages: [
            makeStage({ id: 'st-work', name: 'Выдано в печать', sortOrder: 1, resultIssued: true }),
          ],
        },
      },
    });
    rerender(<TaskFields task={BASE_TASK} layout={layout} />);
    expect(screen.queryByRole('button', { name: /Сменить тип/i })).toBeNull();

    // Кейс 3: обычная открытая невыданная стадия без замков → кнопка смены типа доступна.
    workflowMock.mockReturnValue({
      isLoading: false,
      data: {
        document: {
          stages: [makeStage({ id: 'st-work', name: 'В работе', sortOrder: 1 })],
        },
      },
    });
    rerender(<TaskFields task={{ ...BASE_TASK }} layout={layout} />);
    expect(screen.getByRole('button', { name: /Сменить тип: Разработка комплекта/i })).toBeTruthy();
  });
});
