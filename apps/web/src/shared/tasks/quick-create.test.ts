// @vitest-environment jsdom
import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ErrorCode,
  TASK_TITLE_MAX_LENGTH,
  normalizeTypeConfig,
  ui,
  type ProcessType,
} from '@nodus/contracts';

import { ApiError } from '../api-client.js';

const spies = vi.hoisted(() => ({
  mutateAsync: vi.fn(),
  openTaskCreate: vi.fn(),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
  types: [] as ProcessType[],
  projects: [] as { id: string; typeId: string | null }[],
}));

vi.mock('sonner', () => ({
  toast: { error: spies.toastError, success: spies.toastSuccess },
}));

vi.mock('../api/task-create.js', () => ({
  useCreateTask: () => ({ mutateAsync: spies.mutateAsync }),
}));
vi.mock('../api/process-types-api.js', () => ({
  useCreatableProcessTypes: () => ({ data: spies.types }),
}));
vi.mock('./use-project-places.js', () => ({
  useProjectPlaces: () => spies.projects,
}));
vi.mock('./task-create-store.js', () => ({
  openTaskCreate: spies.openTaskCreate,
}));

import { useQuickCreate } from './quick-create.js';

const PT_OVERTIME = '11111111-1111-4111-8111-111111111111';
const PT_OTHER = '22222222-2222-4222-8222-222222222222';
const PROJECT_OVERTIME = '33333333-3333-4333-8333-333333333333';
const PROJECT_OTHER = '44444444-4444-4444-8444-444444444444';

/** Создаёт тестовый тип задачи с заданным `creationScope` и `creationForm`. */
function makeType(
  overrides: Partial<ProcessType> & {
    creation?: Partial<ReturnType<typeof normalizeTypeConfig>['creation']>;
  } = {},
): ProcessType {
  const { creation, ...rest } = overrides;
  return {
    id: 'type-1',
    code: 'overtime',
    name: 'Переработка',
    category: 'task',
    creationForm: { fields: [], chips: [] },
    config: normalizeTypeConfig({
      creation: { ...normalizeTypeConfig({}).creation, ...creation },
    }),
    ...rest,
  } as unknown as ProcessType;
}

describe('useQuickCreate — автоподстановка проекта и скрытый пресет (#1390)', () => {
  beforeEach(() => {
    spies.mutateAsync.mockReset();
    spies.mutateAsync.mockResolvedValue({ id: 'task-ok' });
    spies.openTaskCreate.mockReset();
    spies.toastError.mockReset();
    spies.toastSuccess.mockReset();
    spies.types = [];
    spies.projects = [];
  });

  it('подставляет единственный проект типа и создаёт задачу сразу', async () => {
    spies.types = [
      makeType({ creation: { withoutProject: false, excludedProjectTypeIds: [PT_OTHER] } }),
    ];
    spies.projects = [
      { id: PROJECT_OVERTIME, typeId: PT_OVERTIME },
      { id: PROJECT_OTHER, typeId: PT_OTHER },
    ];
    const { result } = renderHook(() => useQuickCreate());
    const outcome = await result.current.run({ title: 'Выход в субботу', typeId: 'type-1' });
    expect(outcome).toBe(true);
    expect(spies.openTaskCreate).not.toHaveBeenCalled();
    expect(spies.mutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Выход в субботу',
        typeId: 'type-1',
        projectId: PROJECT_OVERTIME,
      }),
    );
  });

  it('открывает окно создания, если проект обязателен и подходящих проектов несколько', async () => {
    spies.types = [makeType({ creation: { withoutProject: false } })];
    spies.projects = [
      { id: PROJECT_OVERTIME, typeId: PT_OVERTIME },
      { id: PROJECT_OTHER, typeId: PT_OTHER },
    ];
    const { result } = renderHook(() => useQuickCreate());
    expect(result.current.route('type-1')).toBe('window');
    const outcome = await result.current.run({ title: 'Заявка', typeId: 'type-1' });
    expect(outcome).toBe(true);
    expect(spies.openTaskCreate).toHaveBeenCalledWith({ title: 'Заявка', typeId: 'type-1' });
    expect(spies.mutateAsync).not.toHaveBeenCalled();
  });

  it('при скрытом пресете project создаёт задачу сразу, даже если проектов несколько', async () => {
    spies.types = [
      makeType({
        creation: { withoutProject: false },
        creationForm: {
          fields: [{ key: 'project', label: null, required: false, preset: '' }],
          chips: [],
        },
      }),
    ];
    spies.projects = [
      { id: PROJECT_OVERTIME, typeId: PT_OVERTIME },
      { id: PROJECT_OTHER, typeId: PT_OTHER },
    ];
    const { result } = renderHook(() => useQuickCreate());
    expect(result.current.route('type-1')).toBe('create');
    const outcome = await result.current.run({ title: 'Заявка', typeId: 'type-1' });
    expect(outcome).toBe(true);
    expect(spies.openTaskCreate).not.toHaveBeenCalled();
    expect(spies.mutateAsync).toHaveBeenCalledOnce();
  });

  it('при серверной ошибке PROCESS_TYPE_PROJECT_REQUIRED открывает окно создания', async () => {
    spies.types = [];
    spies.mutateAsync.mockRejectedValueOnce(
      new ApiError(ErrorCode.PROCESS_TYPE_PROJECT_REQUIRED, 'Project required', 422),
    );
    const { result } = renderHook(() => useQuickCreate());
    const outcome = await result.current.run({ title: 'Заявка', typeId: 'type-1' });
    expect(outcome).toBe(true);
    expect(spies.openTaskCreate).toHaveBeenCalledWith({ title: 'Заявка', typeId: 'type-1' });
  });

  it('при сетевой/409 ошибке возвращает false (чтобы инпут канбана сохранил текст, #1969)', async () => {
    spies.types = [];
    spies.mutateAsync.mockRejectedValueOnce(
      new ApiError(ErrorCode.WORKFLOW_TRANSITION_NOT_ALLOWED, 'Not allowed', 409, {
        fromStageName: 'Ожидает',
      }),
    );
    const { result } = renderHook(() => useQuickCreate());
    const outcome = await result.current.run({ title: 'В приостановленную', stageId: 's-paused' });
    expect(outcome).toBe(false);
    expect(spies.toastError).toHaveBeenCalledOnce();
    expect(spies.openTaskCreate).not.toHaveBeenCalled();
  });

  it('отклоняет название длиннее 200 символов без запроса и возвращает false (#1969)', async () => {
    spies.types = [];
    const { result } = renderHook(() => useQuickCreate());
    const longTitle = 'А'.repeat(TASK_TITLE_MAX_LENGTH + 5);
    const outcome = await result.current.run({ title: longTitle });
    expect(outcome).toBe(false);
    expect(spies.mutateAsync).not.toHaveBeenCalled();
    expect(spies.toastError).toHaveBeenCalledWith(ui.taskCreate.titleTooLong);
  });

  it('два параллельных вызова run() в разных колонках независимо завершают оба промиса (#1969)', async () => {
    let resolveFirst!: (task: unknown) => void;
    let rejectSecond!: (err: unknown) => void;
    spies.mutateAsync
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirst = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            rejectSecond = reject;
          }),
      );

    const { result } = renderHook(() => useQuickCreate());
    const p1 = result.current.run({ title: 'Первая колонка', stageId: 's-1' });
    const p2 = result.current.run({ title: 'Вторая колонка', stageId: 's-2' });

    rejectSecond(new Error('network'));
    resolveFirst({ id: 'task-1' });

    await expect(Promise.all([p1, p2])).resolves.toEqual([true, false]);
  });
});
