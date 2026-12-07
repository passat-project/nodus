// @vitest-environment jsdom
import { StrictMode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CreationForm } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

/**
 * Регрессия #1279: RichTextEditor при монтировании отдаёт onUpdate с текущим
 * значением, а замыкание onChange держит черновик прошлого рендера. Новое
 * открытие окна обязано монтировать контролы с чистым черновиком.
 */

const h = vi.hoisted(() => {
  const creationForm: CreationForm = {
    fields: [{ key: 'description', label: null, required: false, preset: null }],
    chips: [],
  };
  const type = {
    id: '20000000-0000-4000-8000-000000000902',
    category: 'task',
    creationForm,
  };
  return { type, prefill: { values: {} as Record<string, unknown>, version: 0 } };
});

vi.mock('../api/process-types-api.js', () => ({
  useCreatableProcessTypes: () => ({ data: [h.type], isLoading: false }),
  defaultTaskType: () => h.type,
}));
vi.mock('../api/task-create.js', () => ({
  useCreateTask: () => ({ isPending: false, mutate: vi.fn() }),
}));
vi.mock('../api/use-can-manage-workflows.js', () => ({ useCanManageWorkflows: () => false }));
vi.mock('../custom-fields/queries.js', () => ({ useCustomFieldDefinitions: () => ({ data: [] }) }));
vi.mock('./process-type-field.js', () => ({ ProcessTypeField: () => null }));
vi.mock('./task-create-structure.js', () => ({
  TaskCreateStructure: () => null,
  useTaskCreateStructure: () => ({ nodes: [], loading: false, required: false, visible: false }),
}));
vi.mock('./use-creation-formula-prefill.js', () => ({
  useCreationFormulaPrefill: () => h.prefill,
}));
vi.mock('../api/projects-list.js', () => ({
  useProjectsList: () => ({ data: { items: [] } }),
}));
vi.mock('../api/users-list.js', () => ({
  useUsersList: () => ({ data: { items: [] } }),
  useActiveUsersList: () => ({ data: { items: [] } }),
}));
vi.mock('../api/project-members.js', () => ({
  useAddProjectMembers: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock('../api/error-toast.js', () => ({ toastApiError: vi.fn() }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('../rich-text/rich-text-editor.js', async () => {
  const React = await import('react');
  return {
    RichTextEditor: ({
      value,
      onChange,
      ariaLabel,
    }: {
      value: string;
      onChange: (value: string) => void;
      ariaLabel?: string;
    }) => {
      // Тот же побочный эффект, что у Tiptap при создании редактора.
      React.useEffect(() => {
        onChange(value);
        // eslint-disable-next-line react-hooks/exhaustive-deps -- только на монтирование
      }, []);
      return React.createElement('textarea', {
        'aria-label': ariaLabel ?? 'Описание',
        value,
        onChange: (event: { target: { value: string } }) => onChange(event.target.value),
      });
    },
  };
});

import { TaskCreateHost } from './task-create-host.js';
import { closeTaskCreate, openTaskCreate } from './task-create-store.js';

let queryClient: QueryClient;

function renderHost() {
  return render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <TaskCreateHost />
      </QueryClientProvider>
    </StrictMode>,
  );
}

function titleInput(): HTMLInputElement {
  return screen.getByLabelText(ui.taskCreate.titlePlaceholder) as HTMLInputElement;
}

function descriptionInput(): HTMLTextAreaElement {
  return screen.getByLabelText('Описание') as HTMLTextAreaElement;
}

describe('TaskCreateHost — stale onUpdate редактора (#1279)', () => {
  beforeEach(() => {
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    h.prefill = { values: {}, version: 0 };
    closeTaskCreate();
  });
  afterEach(() => {
    cleanup();
    closeTaskCreate();
  });

  it('onUpdate старого редактора не возвращает данные в новое открытие', () => {
    renderHost();
    act(() => openTaskCreate());
    fireEvent.change(titleInput(), { target: { value: 'Задача из прошлого открытия' } });
    fireEvent.change(descriptionInput(), { target: { value: 'Описание из прошлого открытия' } });

    act(() => closeTaskCreate());
    act(() => openTaskCreate());

    expect(titleInput().value).toBe('');
    expect(descriptionInput().value).toBe('');
  });
});
