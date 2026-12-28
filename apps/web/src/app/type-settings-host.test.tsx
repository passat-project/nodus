// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Permission } from '@nodus/contracts';

import { useAuthStore } from '../shared/auth-store.js';
import { useTypeSettingsStore } from '../shared/ui/type-settings-store.js';
import { TypeSettingsHost } from './type-settings-host.js';

const navigateMock = vi.fn();

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => navigateMock,
}));

const useProcessTypesMock = vi.fn();
const useProjectTypesMock = vi.fn();
const useNodeKindsMock = vi.fn();

vi.mock('../features/automation/api/automation-api.js', () => ({
  useProcessTypes: (...args: unknown[]) => useProcessTypesMock(...args),
}));
vi.mock('../shared/api/projects-list.js', () => ({
  useProjectTypes: (...args: unknown[]) => useProjectTypesMock(...args),
}));
vi.mock('../shared/api/node-kinds.js', () => ({
  useNodeKinds: (...args: unknown[]) => useNodeKindsMock(...args),
}));

vi.mock('../features/automation/components/processes/process-type-settings-dialog.js', () => ({
  ProcessTypeSettingsDialog: ({
    type,
    onClose,
    onArchived,
  }: {
    type: { id: string };
    onClose: () => void;
    onArchived: () => void;
  }) => (
    <div data-testid="process-dialog">
      {type.id}
      <button type="button" onClick={onClose}>
        close-process
      </button>
      <button type="button" onClick={onArchived}>
        archive-process
      </button>
    </div>
  ),
}));

vi.mock('../features/projects/components/project-type-settings-dialog.js', () => ({
  ProjectTypeSettingsDialog: ({ type, canSetup }: { type: { id: string }; canSetup: boolean }) => (
    <div data-testid="project-dialog" data-can-setup={String(canSetup)}>
      {type.id}
    </div>
  ),
}));

vi.mock('../features/projects/node-kinds/components/node-kind-settings-dialog.js', () => ({
  NodeKindSettingsDialog: ({ kind }: { kind: { id: string } }) => (
    <div data-testid="kind-dialog">{kind.id}</div>
  ),
}));

describe('TypeSettingsHost (#1961)', () => {
  // Прогрев ленивого чанка до первого теста: защищает findByTestId от таймаута под нагрузкой CI.
  beforeAll(async () => {
    await import('./type-settings-dialog-body.js');
  });

  beforeEach(() => {
    vi.clearAllMocks();
    useTypeSettingsStore.setState({ target: null });
    useAuthStore.setState({
      status: 'authenticated',
      user: {
        id: 'u-1',
        email: 'admin@nodus.by',
        displayName: 'Админ',
        permissions: [Permission.PROJECT_SETUP_MANAGE],
      },
    });
    useProcessTypesMock.mockReturnValue({
      data: [{ id: '11111111-1111-4111-8111-111111111111' }],
      isLoading: false,
    });
    useProjectTypesMock.mockReturnValue({
      data: [{ id: '22222222-2222-4222-8222-222222222222' }],
      isLoading: false,
    });
    useNodeKindsMock.mockReturnValue({
      data: [{ id: '33333333-3333-4333-8333-333333333333' }],
      isLoading: false,
    });
  });

  afterEach(cleanup);

  it('не рендерит диалоги и не запрашивает списки, пока окно закрыто', () => {
    const { container } = render(<TypeSettingsHost />);
    expect(container.firstChild).toBeNull();
    expect(useProcessTypesMock).not.toHaveBeenCalled();
  });

  it('лениво открывает диалог типа процесса и снимает карточку при архивации', async () => {
    const ptId = '11111111-1111-4111-8111-111111111111';
    const taskId = '44444444-4444-4444-8444-444444444444';
    useTypeSettingsStore.setState({ target: { kind: 'process-type', id: ptId } });
    render(<TypeSettingsHost />);

    expect(await screen.findByTestId('process-dialog')).toBeTruthy();
    fireEvent.click(screen.getByText('archive-process'));
    expect(useTypeSettingsStore.getState().target).toBeNull();
    expect(navigateMock).toHaveBeenCalledTimes(1);
    const searchFn = navigateMock.mock.calls[0]?.[0]?.search as (
      prev: Record<string, unknown>,
    ) => Record<string, unknown>;
    expect(searchFn({ cards: `process-type:${ptId},task:${taskId}` })).toEqual({
      cards: `task:${taskId}`,
    });
  });

  it('открывает диалоги типа проекта и вида узла и закрывает окно, если сущность пропала', async () => {
    useTypeSettingsStore.setState({
      target: { kind: 'project-type', id: '22222222-2222-4222-8222-222222222222' },
    });
    const { rerender } = render(<TypeSettingsHost />);
    const projectDialog = await screen.findByTestId('project-dialog');
    expect(projectDialog.getAttribute('data-can-setup')).toBe('true');

    useTypeSettingsStore.setState({
      target: { kind: 'node-kind', id: '33333333-3333-4333-8333-333333333333' },
    });
    rerender(<TypeSettingsHost />);
    expect(await screen.findByTestId('kind-dialog')).toBeTruthy();

    useTypeSettingsStore.setState({ target: { kind: 'node-kind', id: 'missing' } });
    rerender(<TypeSettingsHost />);
    await waitFor(() => expect(useTypeSettingsStore.getState().target).toBeNull());
  });
});
