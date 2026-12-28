// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TaskDetail } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

const spies = vi.hoisted(() => ({ update: vi.fn() }));

vi.mock('../api/task-edit-api.js', () => ({
  useUpdateTask: () => ({ mutate: spies.update, isPending: false }),
}));

vi.mock('../../../shared/rich-text/rich-text-editor.js', () => ({
  RichTextEditor: ({
    value,
    onChange,
    ariaLabel,
  }: {
    value: string;
    onChange: (next: string) => void;
    ariaLabel?: string;
  }) => (
    <textarea
      aria-label={ariaLabel ?? ui.tasks.description}
      value={value}
      onChange={(e) => onChange(e.target.value)}
    />
  ),
}));

vi.mock('../../../shared/rich-text/rich-text-view.js', () => ({
  RichTextView: ({ markdown }: { markdown: string }) => <div>{markdown}</div>,
}));

import { TaskDraftGuardProvider } from '../../../shared/tasks/task-draft-guard.js';
import { TaskDescription } from './task-description.js';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function makeTask(description: string): TaskDetail {
  return {
    id: '00000000-0000-4000-8000-000000000010',
    title: 'Задача',
    description,
    access: { canEdit: true, canManageParticipants: true },
    fieldLocks: [],
    participants: [],
    observers: [],
    assignee: null,
  } as unknown as TaskDetail;
}

describe('TaskDescription: восстановление черновика при ошибке и страж закрытия (#1968)', () => {
  it('при ошибке сохранения восстанавливает редактор с введённым пользователем текстом', () => {
    let capturedOnError: (() => void) | undefined;
    spies.update.mockImplementationOnce((_patch: unknown, opts?: { onError?: () => void }) => {
      capturedOnError = opts?.onError;
    });

    render(<TaskDescription task={makeTask('Исходное описание')} />);
    fireEvent.click(screen.getByTitle(ui.tasks.descriptionEdit));

    const editor = screen.getByRole('textbox', { name: ui.tasks.description });
    fireEvent.change(editor, { target: { value: 'Новый важный текст' } });
    fireEvent.click(screen.getByRole('button', { name: ui.common.save }));

    // Оптимистично редактор закрывается сразу до ответа сервера (I4).
    expect(screen.queryByRole('textbox', { name: ui.tasks.description })).toBeNull();
    expect(spies.update).toHaveBeenCalledWith(
      { description: 'Новый важный текст' },
      expect.objectContaining({ onError: expect.any(Function) }),
    );

    // Ошибка 500/сети возвращает редактор с введённым текстом.
    act(() => {
      capturedOnError?.();
    });
    const restored = screen.getByRole('textbox', {
      name: ui.tasks.description,
    }) as HTMLTextAreaElement;
    expect(restored.value).toBe('Новый важный текст');
  });

  it('регистрирует dirty-состояние черновика в TaskDraftGuardProvider при изменении текста', () => {
    const setDirty = vi.fn();
    render(
      <TaskDraftGuardProvider value={{ setDirty }}>
        <TaskDescription task={makeTask('Старый текст')} />
      </TaskDraftGuardProvider>,
    );

    fireEvent.click(screen.getByTitle(ui.tasks.descriptionEdit));
    // Пока текст не изменён — dirty=false.
    expect(setDirty).toHaveBeenLastCalledWith('description', false);

    fireEvent.change(screen.getByRole('textbox', { name: ui.tasks.description }), {
      target: { value: 'Несохранённый черновик' },
    });
    expect(setDirty).toHaveBeenLastCalledWith('description', true);

    fireEvent.click(screen.getByRole('button', { name: ui.common.cancel }));
    expect(setDirty).toHaveBeenLastCalledWith('description', false);
  });
});
