// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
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
  mutate: vi.fn(),
}));

vi.mock('../api/tasks-api.js', () => ({
  useTaskDetail: () => ({ data: baseTask, error: h.error }),
}));
vi.mock('../api/task-edit-api.js', () => ({
  useUpdateTask: () => ({ mutate: h.mutate }),
}));
vi.mock('../../../shared/forms/field-lock-ui.js', () => ({
  useFieldLock: () => ({
    editable: true,
    dialog: null,
    request: (cb: (reason?: string) => void) => cb(),
  }),
}));

afterEach(() => {
  cleanup();
  h.error = null;
  h.mutate.mockReset();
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

  it('при ошибке сохранения названия восстанавливает поле ввода с текстом пользователя (#1968)', () => {
    let capturedOnError: (() => void) | undefined;
    h.mutate.mockImplementationOnce((_patch: unknown, opts?: { onError?: () => void }) => {
      capturedOnError = opts?.onError;
    });

    render(<TaskTitle taskId="task-1" />);
    fireEvent.click(screen.getByRole('button', { name: 'Секретная задача закрытого проекта' }));

    const input = screen.getByRole('textbox', { name: ui.tasks.editTitle });
    fireEvent.change(input, { target: { value: 'Новое название после сбоя' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    // Оптимистично поле закрывается сразу до ответа сервера.
    expect(screen.queryByRole('textbox', { name: ui.tasks.editTitle })).toBeNull();
    expect(h.mutate).toHaveBeenCalledWith(
      { title: 'Новое название после сбоя' },
      expect.objectContaining({ onError: expect.any(Function) }),
    );

    // При ошибке сервера редактор открывается снова с введённым пользователем текстом.
    act(() => {
      capturedOnError?.();
    });
    const restored = screen.getByRole('textbox', { name: ui.tasks.editTitle }) as HTMLInputElement;
    expect(restored.value).toBe('Новое название после сбоя');
  });
});
