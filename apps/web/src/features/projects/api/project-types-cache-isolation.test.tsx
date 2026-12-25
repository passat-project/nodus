// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ui, type ProjectDetail, type ProjectType } from '@nodus/contracts';

import { ApiError } from '../../../shared/api-client.js';
import { projectsKeys } from '../../../shared/api/projects-list.js';
import { ProjectErrorState } from '../components/project-error-state.js';
import { ProjectTitle } from '../components/project-title.js';
import {
  useCreateProjectType,
  useSetProjectTypeArchived,
  useUpdateProjectType,
} from './project-catalog-mutations.js';
import { projectTypeRolesKeys } from './project-type-roles.js';

const mockApi = vi.fn();
vi.mock('../../../shared/api-client.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../shared/api-client.js')>();
  return { ...actual, api: (...args: unknown[]) => mockApi(...args) };
});

function makeWrapper() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
  return { qc, wrapper };
}

afterEach(() => {
  cleanup();
  mockApi.mockReset();
});

describe('Project types cache isolation, error states and title guard', () => {
  it('мутации типов проекта не задевают кэш ролей и обновляют оба списка types(false/true)', async () => {
    const { qc, wrapper } = makeWrapper();
    const t1 = { id: 'pt-1', name: 'Договор', archivedAt: null } as unknown as ProjectType;
    qc.setQueryData(projectsKeys.types(false), [t1]);
    qc.setQueryData(projectsKeys.types(true), [t1]);
    qc.setQueryData(projectTypeRolesKeys.usage('pt-1', 'r-1'), { usedInSchemes: 1 });
    qc.setQueryData(projectTypeRolesKeys.list('pt-1'), [{ id: 'r-1', source: { kind: 'user' } }]);

    const created = { id: 'pt-2', name: 'Новый тип', archivedAt: null } as unknown as ProjectType;
    mockApi.mockResolvedValueOnce(created);
    const createHook = renderHook(() => useCreateProjectType(), { wrapper });
    await act(async () => {
      await createHook.result.current.mutateAsync({ name: 'Новый тип' });
    });
    expect(qc.getQueryData<ProjectType[]>(projectsKeys.types(true))?.map((x) => x.id)).toContain(
      'pt-2',
    );

    const updated = { ...t1, name: 'Договор 2' };
    mockApi.mockResolvedValueOnce(updated);
    const updateHook = renderHook(() => useUpdateProjectType({ quiet: true }), { wrapper });
    await act(async () => {
      await updateHook.result.current.mutateAsync({ id: 'pt-1', name: 'Договор 2' });
    });
    expect(qc.getQueryData<ProjectType[]>(projectsKeys.types(true))?.[0]?.name).toBe('Договор 2');

    const archived = { ...updated, archivedAt: '2026-12-25T10:00:00.000Z' };
    mockApi.mockResolvedValueOnce(archived);
    const archiveHook = renderHook(() => useSetProjectTypeArchived(), { wrapper });
    await act(async () => {
      await archiveHook.result.current.mutateAsync({ id: 'pt-1', archived: true });
    });
    expect(qc.getQueryData<ProjectType[]>(projectsKeys.types(true))?.[0]?.archivedAt).toBeTruthy();

    // Кэши ролей не повреждены ни одной из трёх мутаций типов.
    expect(qc.getQueryData(projectTypeRolesKeys.usage('pt-1', 'r-1'))).toEqual({
      usedInSchemes: 1,
    });
    expect(qc.getQueryData(projectTypeRolesKeys.list('pt-1'))).toEqual([
      { id: 'r-1', source: { kind: 'user' } },
    ]);
  });

  it('ProjectErrorState различает 403/404 и сетевые ошибки с кнопкой «Повторить», а ProjectTitle проверяет project.id', async () => {
    const onRetry = vi.fn();
    const { rerender } = render(
      <ProjectErrorState
        error={new ApiError('FORBIDDEN', 'Нет доступа', 403)}
        fallbackMessage={ui.projects.loadError}
        onRetry={onRetry}
      />,
    );
    expect(screen.getByText(ui.projects.notFoundOrForbidden)).toBeTruthy();
    expect(screen.queryByRole('button', { name: ui.common.retry })).toBeNull();

    rerender(
      <ProjectErrorState
        error={new ApiError('INTERNAL_ERROR', 'Ошибка', 500)}
        fallbackMessage={ui.projects.loadError}
        onRetry={onRetry}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: ui.common.retry }));
    expect(onRetry).toHaveBeenCalledTimes(1);

    const { qc, wrapper } = makeWrapper();
    // Подкладываем несовпадающий проект под чужой ключ — ProjectTitle не должен показывать/править чужое имя.
    qc.setQueryData(projectsKeys.detail('p-target'), {
      id: 'p-other',
      name: 'Чужой проект',
      access: { canManage: true },
    } as unknown as ProjectDetail);
    const { rerender: rerenderTitle } = render(<ProjectTitle projectId="p-target" />, { wrapper });
    expect(screen.getByText(ui.projects.title)).toBeTruthy();

    qc.setQueryData(projectsKeys.detail('p-target'), {
      id: 'p-target',
      name: 'Мой проект',
      access: { canManage: true },
    } as unknown as ProjectDetail);
    mockApi.mockResolvedValue({
      id: 'p-target',
      name: 'Мой проект 2',
      access: { canManage: true },
    });
    rerenderTitle(<ProjectTitle projectId="p-target" />);
    fireEvent.click(screen.getByRole('button', { name: 'Мой проект' }));
    const input = screen.getByLabelText(ui.projects.editTitle);
    fireEvent.change(input, { target: { value: 'Мой проект 2' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => {
      expect(mockApi).toHaveBeenCalledWith(
        '/projects/p-target',
        expect.objectContaining({ method: 'PATCH', body: { name: 'Мой проект 2' } }),
      );
    });
  });
});
