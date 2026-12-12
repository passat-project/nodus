// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FolderAvailableAction, ProjectNode } from '@nodus/contracts';

import { api } from '../../../../shared/api-client.js';
import { projectsKeys } from '../../../../shared/api/projects-list.js';
import { useFolderActions } from '../api/folder-actions-api.js';
import { useFolderActionRunner } from './folder-action-runner.js';

vi.mock('../../../../shared/api-client.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../shared/api-client.js')>();
  return { ...actual, api: vi.fn() };
});
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('../../../../shared/workflow/transition-window/transition-window.js', () => ({
  TransitionWindow: ({
    open,
    transition,
    onSubmit,
    onCancel,
  }: {
    open: boolean;
    transition: { name: string };
    onSubmit: (body: Record<string, unknown>) => void;
    onCancel: () => void;
  }) =>
    open ? (
      <div data-testid="tw-mock">
        <span>{transition.name}</span>
        <button type="button" onClick={() => onSubmit({ comment: 'Ок' })}>
          tw-submit
        </button>
        <button type="button" onClick={onCancel}>
          tw-cancel
        </button>
      </div>
    ) : null,
}));

const apiMock = vi.mocked(api);

const NODE = {
  id: 'n1',
  projectId: 'p1',
  parentId: null,
  kindId: 'k1',
  name: 'Папка 1',
  code: null,
  order: 'a0',
  customFields: {},
} as unknown as ProjectNode;

const SIMPLE_ACTION: FolderAvailableAction = {
  id: 'a1',
  name: 'Быстрый пуск',
  display: 'primary',
  form: null,
  validators: [],
  blockedBy: [],
  canOverride: false,
  adminBypass: false,
};

const FORM_ACTION: FolderAvailableAction = {
  ...SIMPLE_ACTION,
  id: 'a2',
  name: 'С комментарием',
  form: { enabled: true, sections: [{ kind: 'comment', required: true }] },
};

const BLOCKED_ACTION: FolderAvailableAction = {
  ...SIMPLE_ACTION,
  id: 'a3',
  name: 'Заблокировано',
  blockedBy: [{ kind: 'formula', title: 'Не заполнено' }],
};

function Harness({ action }: { action: FolderAvailableAction }) {
  const actions = useFolderActions('p1', 'n1', true);
  const runner = useFolderActionRunner({
    projectId: 'p1',
    definitions: [],
    refs: [],
    canEdit: true,
  });
  return (
    <div>
      <span data-testid="loaded-count">{actions.data?.length ?? 0}</span>
      <button type="button" onClick={() => runner.run(NODE, action)}>
        run-action
      </button>
      {runner.dialog}
    </div>
  );
}

describe('useFolderActionRunner и folder-actions-api (#865)', () => {
  afterEach(() => {
    cleanup();
    apiMock.mockReset();
  });

  it('загружает действия, выполняет быстрое действие в один клик и обновляет кэш структуры', async () => {
    apiMock.mockImplementation(async (url: string) => {
      if (url.endsWith('/actions')) return { actions: [SIMPLE_ACTION] };
      return { node: { ...NODE, name: 'Обновлена' }, createdTaskIds: ['t-1'] };
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(projectsKeys.structure('p1'), {
      nodes: [NODE],
      kinds: [],
      customFieldRefs: [],
    });

    render(
      <QueryClientProvider client={client}>
        <Harness action={SIMPLE_ACTION} />
      </QueryClientProvider>,
    );

    await waitFor(() => expect(screen.getByTestId('loaded-count').textContent).toBe('1'));
    fireEvent.click(screen.getByText('run-action'));

    await waitFor(() =>
      expect(apiMock).toHaveBeenCalledWith(
        '/projects/p1/nodes/n1/actions/a1/execute',
        expect.objectContaining({ method: 'POST' }),
      ),
    );
  });

  it('открывает TransitionWindow для формы и для вводных полей без формы, а на внешний блокер — BlockedTransitionDialog (#1453)', async () => {
    apiMock.mockImplementation(async (url: string) => {
      if (url.endsWith('/actions')) return { actions: [FORM_ACTION] };
      return { node: NODE, createdTaskIds: [] };
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { rerender } = render(
      <QueryClientProvider client={client}>
        <Harness action={FORM_ACTION} />
      </QueryClientProvider>,
    );

    fireEvent.click(screen.getByText('run-action'));
    expect(screen.getByTestId('tw-mock')).toBeTruthy();
    fireEvent.click(screen.getByText('tw-submit'));
    await waitFor(() =>
      expect(apiMock).toHaveBeenCalledWith(
        '/projects/p1/nodes/n1/actions/a2/execute',
        expect.objectContaining({ method: 'POST', body: { comment: 'Ок' } }),
      ),
    );

    // Действие без формы, но только с fields_required открывает TransitionWindow (#1453).
    const fieldsOnlyAction: FolderAvailableAction = {
      ...SIMPLE_ACTION,
      id: 'a-fields',
      name: 'Заполнить поля',
      blockedBy: [{ kind: 'fields_required', fields: ['cf.code'] }],
    };
    rerender(
      <QueryClientProvider client={client}>
        <Harness action={fieldsOnlyAction} />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByText('run-action'));
    expect(screen.getByTestId('tw-mock')).toBeTruthy();
    fireEvent.click(screen.getByText('tw-cancel'));

    // Внешний блокер открывает диалог причин, а не TransitionWindow.
    rerender(
      <QueryClientProvider client={client}>
        <Harness action={BLOCKED_ACTION} />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByText('run-action'));
    expect(screen.queryByTestId('tw-mock')).toBeNull();
    expect(screen.getByText(new RegExp(BLOCKED_ACTION.name))).toBeTruthy();
    expect(screen.getByText('Не заполнено')).toBeTruthy();
  });
});
