// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FolderActionDef, FolderAvailableAction, ProjectNode } from '@nodus/contracts';

import { FolderRowActionSplit } from './folder-row-action-split.js';

const apiMock = vi.fn();
vi.mock('../../../../shared/api-client.js', () => ({
  api: (...args: unknown[]) => apiMock(...args),
}));

const NODE = { id: 'node-1', name: 'Том КР-1' } as unknown as ProjectNode;

const KIND_ACTIONS: FolderActionDef[] = [
  {
    id: 'act-btn',
    name: 'Второе действие',
    display: 'button',
    sortOrder: 0,
    rules: { deciders: [], conditions: [], validators: [], steps: [] },
    form: { enabled: false, fields: [], comment: 'hidden' },
  },
  {
    id: 'act-primary',
    name: 'Создать работу в папке',
    display: 'primary',
    sortOrder: 1,
    rules: { deciders: [], conditions: [], validators: [], steps: [] },
    form: { enabled: false, fields: [], comment: 'hidden' },
  },
];

const LIVE_PRIMARY: FolderAvailableAction = {
  id: 'act-primary',
  name: 'Создать работу в папке',
  display: 'primary',
  form: null,
  blockedBy: [],
  validators: [],
  canOverride: false,
};

function renderSplit(onRunFolderAction = vi.fn()) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <FolderRowActionSplit
        projectId="proj-1"
        node={NODE}
        kindActions={KIND_ACTIONS}
        onRunFolderAction={onRunFolderAction}
      />
    </QueryClientProvider>,
  );
  return { onRunFolderAction };
}

describe('FolderRowActionSplit (#865)', () => {
  afterEach(() => {
    cleanup();
    apiMock.mockReset();
  });

  it('выбирает primary-действие для левой кнопки и запускает его по клику', async () => {
    apiMock.mockResolvedValueOnce({ actions: [LIVE_PRIMARY] });
    const { onRunFolderAction } = renderSplit();

    const btn = screen.getByRole('button', { name: 'Создать работу в папке' });
    fireEvent.click(btn);

    await waitFor(() => {
      expect(onRunFolderAction).toHaveBeenCalledWith(NODE, LIVE_PRIMARY);
    });
    expect(apiMock).toHaveBeenCalledWith('/projects/proj-1/nodes/node-1/actions');
  });

  it('не рендерится, если у типа папки нет действий', () => {
    const client = new QueryClient();
    const { container } = render(
      <QueryClientProvider client={client}>
        <FolderRowActionSplit
          projectId="proj-1"
          node={NODE}
          kindActions={[]}
          onRunFolderAction={vi.fn()}
        />
      </QueryClientProvider>,
    );
    expect(container.firstChild).toBeNull();
  });
});
