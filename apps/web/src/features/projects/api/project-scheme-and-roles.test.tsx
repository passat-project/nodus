// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProcessType, ProjectSchemeDocument } from '@nodus/contracts';

import { projectsKeys } from '../../../shared/api/projects-list.js';
import { customFieldsKeys } from '../../../shared/custom-fields/queries.js';
import {
  projectSchemeKeys,
  useNodeKindUsage,
  usePreviewStartWorks,
  useProcessTypeUsage,
  useProjectInstanceScheme,
  useSchemeTaskTypeFacts,
  useUpdateProjectInstanceScheme,
} from './project-scheme.js';
import {
  projectTypeRolesKeys,
  useCreateProjectTypeRole,
  useDeleteProjectTypeRole,
  useProjectTypeRoles,
  useProjectTypeRoleUsage,
  useUpdateProjectTypeRole,
} from './project-type-roles.js';

const apiMock = vi.fn();
const toastSuccessMock = vi.fn();
const toastApiErrorMock = vi.fn();

vi.mock('../../../shared/api-client.js', () => ({
  api: (...args: unknown[]) => apiMock(...args),
}));
vi.mock('sonner', () => ({
  toast: { success: (...args: unknown[]) => toastSuccessMock(...args) },
}));
vi.mock('../../../shared/api/error-toast.js', () => ({
  toastApiError: (...args: unknown[]) => toastApiErrorMock(...args),
}));

/** Создаёт изолированный QueryClient и React-обёртку для renderHook. */
function makeWrapper() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return { client, wrapper };
}

describe('project-scheme и project-type-roles API-хуки', () => {
  beforeEach(() => {
    apiMock.mockReset();
    toastSuccessMock.mockReset();
    toastApiErrorMock.mockReset();
  });

  afterEach(() => cleanup());

  it('projectSchemeKeys и запросы схемы и использования видов папок/типов задач', async () => {
    expect(projectSchemeKeys.instance('p/1')).toEqual([...projectsKeys.detail('p/1'), 'scheme']);
    expect(projectSchemeKeys.nodeKindUsage('nk1')).toEqual(['node-kinds', 'nk1', 'usage']);
    expect(projectSchemeKeys.processTypeUsage('pt1')).toEqual(['process-types', 'pt1', 'usage']);

    apiMock.mockResolvedValue({ projectId: 'p/1', inProjectTypes: [] });
    const { wrapper } = makeWrapper();

    const { result: disabledScheme } = renderHook(() => useProjectInstanceScheme(null), {
      wrapper,
    });
    expect(disabledScheme.current.fetchStatus).toBe('idle');

    const { result: schemeQ } = renderHook(() => useProjectInstanceScheme('p/1', true), {
      wrapper,
    });
    await waitFor(() => expect(schemeQ.current.isSuccess).toBe(true));
    expect(apiMock).toHaveBeenCalledWith('/projects/p%2F1/scheme');

    const { result: nkUsage } = renderHook(() => useNodeKindUsage('nk/1', true), { wrapper });
    await waitFor(() => expect(nkUsage.current.isSuccess).toBe(true));
    expect(apiMock).toHaveBeenCalledWith('/projects/node-kinds/nk%2F1/usage');

    const { result: ptUsage } = renderHook(() => useProcessTypeUsage('pt/1', true), { wrapper });
    await waitFor(() => expect(ptUsage.current.isSuccess).toBe(true));
    expect(apiMock).toHaveBeenCalledWith('/workflows/types/pt%2F1/usage');
  });

  it('useUpdateProjectInstanceScheme и usePreviewStartWorks обновляют кэш и обрабатывают ошибки', async () => {
    const { client, wrapper } = makeWrapper();
    const invalidateSpy = vi.spyOn(client, 'invalidateQueries');
    const updatedScheme = {
      projectId: 'p1',
      scheme: { areas: [], cards: [], edges: [], milestones: [] },
    };
    apiMock.mockResolvedValueOnce(updatedScheme);

    const { result: updateMut } = renderHook(() => useUpdateProjectInstanceScheme('p1'), {
      wrapper,
    });
    await updateMut.current.mutateAsync({ reason: 'Корректировка', scheme: updatedScheme.scheme });
    expect(apiMock).toHaveBeenCalledWith('/projects/p1/scheme', {
      method: 'PUT',
      body: { reason: 'Корректировка', scheme: updatedScheme.scheme },
    });
    expect(client.getQueryData(projectSchemeKeys.instance('p1'))).toEqual(updatedScheme);
    expect(toastSuccessMock).toHaveBeenCalledTimes(1);
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: projectsKeys.detail('p1') });

    apiMock.mockRejectedValueOnce(new Error('400'));
    await expect(
      updateMut.current.mutateAsync({ reason: 'Ошибка', scheme: updatedScheme.scheme }),
    ).rejects.toThrow();
    expect(toastApiErrorMock).toHaveBeenCalledTimes(1);

    apiMock.mockResolvedValueOnce({ items: [] });
    const { result: previewMut } = renderHook(() => usePreviewStartWorks(), { wrapper });
    await previewMut.current.mutateAsync({ projectTypeId: 'pt-1', values: {} } as never);
    expect(apiMock).toHaveBeenLastCalledWith('/projects/scheme/preview-start', {
      method: 'POST',
      body: { projectTypeId: 'pt-1', values: {} },
    });
  });

  it('useSchemeTaskTypeFacts подгружает маршруты используемых типов задач и вычисляет факты', async () => {
    apiMock.mockImplementation(async (url: string) => {
      if (url === '/workflows/wf-1') {
        return {
          version: 3,
          document: {
            stages: [{ id: 's1' }],
            transitions: [{ id: 't1' }],
            actions: [{ id: 'a1' }],
          },
        };
      }
      return { version: 1, document: { stages: [], transitions: [], actions: [] } };
    });

    const processTypes = [
      {
        id: 'tt-1',
        name: 'Задача',
        category: 'task',
        archivedAt: null,
        workflowId: 'wf-1',
        config: {
          creation: {
            excludedProjectTypeIds: ['pt-blocked'],
            folderKindId: 'nk-1',
            withoutProject: true,
          },
        },
      },
      {
        id: 'tt-archived',
        name: 'Архив',
        category: 'task',
        archivedAt: '2026-01-01T00:00:00.000Z',
        workflowId: 'wf-arch',
        config: {
          creation: { excludedProjectTypeIds: [], folderKindId: null, withoutProject: true },
        },
      },
    ] as unknown as ProcessType[];

    const scheme: ProjectSchemeDocument = {
      areas: [],
      cards: [
        {
          id: 'c1',
          areaId: null,
          typeId: 'tt-1',
          name: 'Задача',
          title: { kind: 'literal', value: 'Задача' },
          description: null,
          fields: [],
          deadline: { kind: 'none' },
          assignee: { kind: 'project_role', role: 'manager' },
          createdBy: 'scheme',
          quantity: { kind: 'single' },
          place: 'area_folder',
          joinMode: 'all',
          condition: null,
          enabled: true,
          portsCollapsed: true,
          position: { x: 0, y: 0 },
        },
      ],
      edges: [],
      milestones: [],
    };

    const { wrapper } = makeWrapper();
    const { result, rerender } = renderHook(
      ({ ptId }: { ptId?: string | null }) => useSchemeTaskTypeFacts(processTypes, scheme, ptId),
      { wrapper, initialProps: { ptId: 'pt-blocked' as string | null } },
    );

    await waitFor(() => expect(result.current.loading).toBe(false));
    const fact = result.current.facts.get('tt-1');
    expect(fact?.allowedInProjectType).toBe(false);
    expect(fact?.folderKindId).toBe('nk-1');
    expect([...(fact?.stageIds ?? [])]).toEqual(['s1']);
    expect([...(fact?.transitionIds ?? [])]).toEqual(['t1']);
    expect([...(fact?.actionIds ?? [])]).toEqual(['a1']);
    expect(result.current.facts.has('tt-archived')).toBe(false);

    rerender({ ptId: null });
    expect(result.current.facts.get('tt-1')?.allowedInProjectType).toBe(true);
  });

  it('projectTypeRolesKeys, чтение, создание, обновление, удаление и ошибки ролей типа проекта', async () => {
    expect(projectTypeRolesKeys.list('pt1')).toEqual([
      ...projectsKeys.all,
      'types',
      'pt1',
      'roles',
    ]);
    expect(projectTypeRolesKeys.usage('pt1', 'r1')).toEqual([
      ...projectsKeys.all,
      'types',
      'pt1',
      'roles',
      'r1',
      'usage',
    ]);

    const { client, wrapper } = makeWrapper();
    const invalidateSpy = vi.spyOn(client, 'invalidateQueries');
    apiMock.mockResolvedValue([]);

    const { result: rolesQ } = renderHook(() => useProjectTypeRoles('pt/1'), { wrapper });
    const { result: usageQ } = renderHook(() => useProjectTypeRoleUsage('pt/1', 'r/1'), {
      wrapper,
    });
    await waitFor(() => expect(rolesQ.current.isSuccess).toBe(true));
    await waitFor(() => expect(usageQ.current.isSuccess).toBe(true));
    expect(apiMock).toHaveBeenCalledWith('/projects/types/pt%2F1/roles');
    expect(apiMock).toHaveBeenCalledWith('/projects/types/pt%2F1/roles/r%2F1/usage');

    // Создание, обновление и удаление роли вызывают правильные URL/методы и инвалидируют кэш.
    const { result: createMut } = renderHook(() => useCreateProjectTypeRole('pt-1'), { wrapper });
    const { result: updateMut } = renderHook(() => useUpdateProjectTypeRole('pt-1'), { wrapper });
    const { result: deleteMut } = renderHook(() => useDeleteProjectTypeRole('pt-1'), { wrapper });

    await createMut.current.mutateAsync({
      name: 'ГИП',
      source: { kind: 'none' },
      showInForm: true,
    });
    expect(apiMock).toHaveBeenLastCalledWith('/projects/types/pt-1/roles', {
      method: 'POST',
      body: { name: 'ГИП', source: { kind: 'none' }, showInForm: true },
    });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: customFieldsKeys.all });

    await updateMut.current.mutateAsync({ roleId: 'r-1', body: { name: 'ГАП' } });
    expect(apiMock).toHaveBeenLastCalledWith('/projects/types/pt-1/roles/r-1', {
      method: 'PATCH',
      body: { name: 'ГАП' },
    });

    await deleteMut.current.mutateAsync('r-1');
    expect(apiMock).toHaveBeenLastCalledWith('/projects/types/pt-1/roles/r-1', {
      method: 'DELETE',
    });
    expect(toastSuccessMock).toHaveBeenCalledTimes(3);

    // Ошибки всех трёх мутаций отправляются в toastApiError.
    apiMock.mockRejectedValue(new Error('500'));
    await expect(createMut.current.mutateAsync({ name: 'X' } as never)).rejects.toThrow();
    await expect(updateMut.current.mutateAsync({ roleId: 'r-1', body: {} })).rejects.toThrow();
    await expect(deleteMut.current.mutateAsync('r-1')).rejects.toThrow();
    expect(toastApiErrorMock).toHaveBeenCalledTimes(3);
  });
});
