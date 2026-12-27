// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ErrorCode, ui, type TaskDetail } from '@nodus/contracts';

import { ApiError } from '../../../shared/api-client.js';
import { TaskTitle } from './task-title.js';

const baseTask = {
  id: 'task-1',
  title: 'Секретная задача закрытого проекта',
  fieldLocks: [],
  stageReadOnlyKeys: [],
  access: { canEdit: true },
} as unknown as TaskDetail;

const h = vi.hoisted(() => ({
  error: null as unknown,
}));

vi.mock('../api/tasks-api.js', () => ({
  useTaskDetail: () => ({ data: baseTask, error: h.error }),
}));
vi.mock('../api/task-edit-api.js', () => ({
  useUpdateTask: () => ({ mutate: vi.fn() }),
}));
vi.mock('../../../shared/forms/field-lock-ui.js', () => ({
  useFieldLock: () => ({ editable: true, dialog: null, request: vi.fn() }),
}));

afterEach(() => {
  cleanup();
  h.error = null;
});

describe('TaskTitle — скрытие заголовка при потере доступа (#1910)', () => {
  it('показывает название задачи при наличии доступа и заменяет его нейтральным при 404/403', () => {
    const { rerender } = render(<TaskTitle taskId="task-1" />);
    expect(screen.getByText('Секретная задача закрытого проекта')).not.toBeNull();

    // При 404 от фонового рефетча React Query сохраняет прежний `data` в кэше.
    h.error = new ApiError(ErrorCode.NOT_FOUND, 'Task not found', 404);
    rerender(<TaskTitle taskId="task-1" />);
    expect(screen.queryByText('Секретная задача закрытого проекта')).toBeNull();
    expect(screen.getByText(ui.tasks.task)).not.toBeNull();

    h.error = new ApiError(ErrorCode.FORBIDDEN, 'Forbidden', 403);
    rerender(<TaskTitle taskId="task-1" />);
    expect(screen.queryByText('Секретная задача закрытого проекта')).toBeNull();
    expect(screen.getByText(ui.tasks.task)).not.toBeNull();
  });
});
