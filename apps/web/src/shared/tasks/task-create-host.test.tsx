// @vitest-environment jsdom
import { StrictMode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CreationForm } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

/** Acceptance полного цикла через TaskCreateHost: закрытие и успешное
 *  создание не переносят данные в следующее открытие (#1279). Механическую
 *  регрессию (новый экземпляр окна на каждое открытие) ловит
 *  `task-create-host-key.test.tsx` — на старом хосте он красный; jsdom не
 *  воспроизводит тайминг Tiptap/Radix, поэтому этот файл — пользовательский
 *  контракт, а не red-тест бага. */

// Прогреваем ленивый чанк RichTextEditor до тестов, чтобы под v8-coverage не ловить таймаут 1000 мс (#1431).
beforeAll(async () => {
  await import('../rich-text/rich-text-editor-impl.js');
});

const h = vi.hoisted(() => {
  const creationForm: CreationForm = {
    fields: [{ key: 'description', label: null, required: false, preset: null }],
    chips: [],
  };
  const type = {
    id: '20000000-0000-4000-8000-000000000901',
    category: 'task',
    creationForm,
  };
  return {
    type,
    prefill: { values: {} as Record<string, unknown>, version: 0 },
    create: { mutate: vi.fn() },
  };
});

vi.mock('../api/process-types-api.js', () => ({
  useCreatableProcessTypes: () => ({ data: [h.type], isLoading: false }),
  defaultTaskType: () => h.type,
}));
vi.mock('../api/task-create.js', () => ({
  useCreateTask: () => ({ isPending: false, mutate: h.create.mutate }),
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
  useProjectMemberIds: () => ({ memberIds: null, isLoading: false }),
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

function description(): string {
  return (screen.getByLabelText('Описание').textContent ?? '').trim();
}

async function setDescription(next: string): Promise<void> {
  const element = await screen.findByLabelText('Описание');
  fireEvent.keyDown(element, { key: 'a', ctrlKey: true });
  fireEvent.paste(element, {
    clipboardData: { getData: (type: string) => (type === 'text/plain' ? next : '') },
  });
}

describe('TaskCreateHost — acceptance переоткрытия (#1279)', () => {
  beforeEach(() => {
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    h.prefill = { values: {}, version: 0 };
    h.create.mutate.mockReset();
    closeTaskCreate();
  });
  afterEach(() => {
    cleanup();
    closeTaskCreate();
  });

  it('данные закрытого окна не попадают в следующее открытие', async () => {
    renderHost();
    act(() => openTaskCreate());
    fireEvent.change(titleInput(), { target: { value: 'Задача из прошлого открытия' } });
    await setDescription('Описание из прошлого открытия');
    expect(titleInput().value).toBe('Задача из прошлого открытия');

    act(() => closeTaskCreate());
    act(() => openTaskCreate());

    expect(titleInput().value).toBe('');
    expect(description()).toBe('');
  });

  it('данные созданной задачи не попадают в следующее открытие', async () => {
    h.create.mutate.mockImplementation((_body, options) => {
      options?.onSuccess?.({ id: 'task-1', number: 1, title: 'Созданная задача' });
    });
    renderHost();
    act(() => openTaskCreate());
    fireEvent.change(titleInput(), { target: { value: 'Созданная задача' } });
    await setDescription('Описание созданной задачи');
    fireEvent.click(screen.getByRole('button', { name: ui.common.create }));

    act(() => openTaskCreate());

    expect(titleInput().value).toBe('');
    expect(description()).toBe('');
  });
});
