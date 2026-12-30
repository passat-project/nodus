// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TaskDetail, TaskFieldLock } from '@nodus/contracts';
import { taskHierarchyStrings, ui } from '@nodus/contracts';

const { openCardMock, updateMock, fetchMembersMock } = vi.hoisted(() => ({
  openCardMock: vi.fn(),
  updateMock: vi.fn(),
  fetchMembersMock: vi.fn(async () => ['u-member']),
}));

vi.mock('@tanstack/react-query', async () => {
  const actual =
    await vi.importActual<typeof import('@tanstack/react-query')>('@tanstack/react-query');
  return {
    ...actual,
    useQueryClient: () => ({
      fetchQuery: ({ queryFn }: { queryFn: (ctx: { signal?: AbortSignal }) => Promise<unknown> }) =>
        queryFn({}),
    }),
  };
});

vi.mock('../../../app/shell/use-card-stack.js', () => ({
  useOpenCard: () => openCardMock,
}));

vi.mock('../api/task-edit-api.js', () => ({
  useUpdateTask: () => ({ mutate: updateMock, isPending: false }),
}));

vi.mock('../../../shared/api/projects-list.js', () => ({
  projectsKeys: {
    memberIds: (id: string) => ['projects', 'member-ids', id] as const,
  },
  useProjectsList: () => ({
    data: {
      items: [
        { id: 'proj-2', name: 'Открытый проект', visibility: 'open' },
        { id: 'proj-sec', name: 'Подбор персонала', visibility: 'secret' },
      ],
    },
  }),
  fetchAllProjectMemberIds: fetchMembersMock,
}));

vi.mock('../../../shared/ui/project-picker.js', () => ({
  ProjectPicker: ({
    children,
    onChange,
  }: {
    children: React.ReactNode;
    onChange: (next: string | undefined) => void;
  }) => (
    <div>
      {children}
      <button type="button" onClick={() => onChange('proj-2')}>
        pick-project-2
      </button>
      <button type="button" onClick={() => onChange('proj-sec')}>
        pick-secret
      </button>
      <button type="button" onClick={() => onChange(undefined)}>
        clear-project
      </button>
    </div>
  ),
}));

import { TaskProjectField } from './task-project-field.js';

/** Unit-тесты поля «Проект» в карточке задачи: просмотр, выбор, смена, отвязка и блокировка поля. */
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const PROJECT_A = { id: 'proj-1', name: 'Договор «Пассат»', color: 'blue' as const };

/** Собирает минимальную карточку задачи для тестов поля проекта. */
function makeTask(overrides: Record<string, unknown> = {}): TaskDetail {
  return {
    id: 'task-1',
    project: PROJECT_A,
    access: { canEdit: true },
    ...overrides,
  } as unknown as TaskDetail;
}

/** Создаёт описание замка поля проекта с возможностью правки по причине. */
const makeLock = (overrides: Partial<TaskFieldLock> = {}): TaskFieldLock => ({
  key: 'project',
  editors: 'owners',
  lockedAt: '2026-12-01T10:00:00.000Z',
  lockedBy: null,
  source: { kind: 'creation' },
  canEdit: true,
  ...overrides,
});

describe('TaskProjectField', () => {
  it('без права правки открывает карточку проекта по клику, без пикера и кнопки сброса', () => {
    render(<TaskProjectField task={makeTask({ access: { canEdit: false } })} />);

    fireEvent.click(screen.getByRole('button', { name: PROJECT_A.name }));
    expect(openCardMock).toHaveBeenCalledWith({ kind: 'project', id: PROJECT_A.id });
    expect(screen.queryByRole('button', { name: 'pick-project-2' })).toBeNull();
    expect(screen.queryByRole('button', { name: ui.filters.reset })).toBeNull();
  });

  it('без права правки и без проекта показывает «Не задано» текстом', () => {
    render(<TaskProjectField task={makeTask({ project: null, access: { canEdit: false } })} />);

    expect(screen.getByText(ui.common.notSet)).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('у задачи без проекта позволяет выбрать проект; выбор того же пустого значения не шлёт запрос', () => {
    render(<TaskProjectField task={makeTask({ project: null })} />);

    expect(screen.getByText(ui.common.notSet)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'clear-project' }));
    expect(updateMock).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'pick-project-2' }));
    expect(updateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: 'proj-2',
        optimisticProject: expect.objectContaining({ id: 'proj-2', name: 'Открытый проект' }),
      }),
    );
  });

  it('у задачи с проектом позволяет сменить проект и отвязать его через подтверждение, если поле не обязательно', () => {
    render(<TaskProjectField task={makeTask({ nodeRef: { id: 'n-1', name: 'Сметы' } })} />);

    fireEvent.click(screen.getByRole('button', { name: 'pick-project-2' }));
    expect(updateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: 'proj-2',
        optimisticProject: expect.objectContaining({ id: 'proj-2', name: 'Открытый проект' }),
      }),
    );

    updateMock.mockClear();
    fireEvent.click(screen.getByRole('button', { name: ui.filters.reset }));
    // Клик по крестику без подтверждения не отвязывает проект и папку (#2068).
    expect(updateMock).not.toHaveBeenCalled();
    expect(screen.getByText(taskHierarchyStrings.detachProjectTitle)).toBeTruthy();
    expect(screen.getByText(/«Сметы»/)).toBeTruthy();

    fireEvent.click(
      screen.getByRole('button', { name: taskHierarchyStrings.detachProjectConfirm }),
    );
    expect(updateMock).toHaveBeenLastCalledWith({ projectId: null, optimisticProject: null });
  });

  it('при required=true скрывает кнопку отвязки и игнорирует очистку из пикера', () => {
    render(<TaskProjectField task={makeTask()} required />);

    expect(screen.queryByRole('button', { name: ui.filters.reset })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'clear-project' }));
    expect(updateMock).not.toHaveBeenCalled();
  });

  it('при замке поля с правом обхода запрашивает причину и передаёт lockReason', () => {
    render(<TaskProjectField task={makeTask()} lock={makeLock()} />);

    fireEvent.click(screen.getByRole('button', { name: 'pick-project-2' }));
    expect(updateMock).not.toHaveBeenCalled();

    fireEvent.change(screen.getByRole('textbox', { name: ui.forms.locks.reasonTitle }), {
      target: { value: 'перенос в другой договор' },
    });
    fireEvent.click(screen.getByRole('button', { name: ui.forms.locks.reasonSave }));
    expect(updateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: 'proj-2',
        lockReason: 'перенос в другой договор',
      }),
    );
  });

  it('для внешнего участника закрытого проекта (accessible=false) показывает название без ссылки и пикера', () => {
    render(
      <TaskProjectField
        task={makeTask({
          project: { ...PROJECT_A, visibility: 'secret', accessible: false },
          access: { canEdit: true },
        })}
      />,
    );

    expect(screen.getByText(PROJECT_A.name)).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('при переносе задачи с внешним сотрудником в закрытый проект запрашивает подтверждение', async () => {
    render(
      <TaskProjectField
        task={makeTask({
          creator: { id: 'u-member', displayName: 'Анна Ночная', avatarUrl: null },
          assignee: { id: 'u-ext', displayName: 'Климович Александр Сергеевич', avatarUrl: null },
          participants: [],
          observers: [],
        })}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'pick-secret' }));
    const confirmBtn = await screen.findByRole('button', {
      name: ui.tasks.externalInviteMoveConfirm,
    });
    expect(updateMock).not.toHaveBeenCalled();

    fireEvent.click(confirmBtn);
    expect(updateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: 'proj-sec',
        optimisticProject: expect.objectContaining({
          id: 'proj-sec',
          name: 'Подбор персонала',
          visibility: 'secret',
        }),
      }),
    );
  });
});
