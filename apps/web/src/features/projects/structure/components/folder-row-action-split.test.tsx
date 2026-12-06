// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ui, type FolderActionDef, type ProjectNode } from '@nodus/contracts';

import { FolderRowActionSplit } from './folder-row-action-split.js';

const apiMock = vi.fn();
vi.mock('../../../../shared/api-client.js', () => ({
  api: (...args: unknown[]) => apiMock(...args),
}));

const NODE = { id: 'node-1', name: 'Том КР-1' } as unknown as ProjectNode;

const KIND_ACTIONS: FolderActionDef[] = [
  {
    id: 'act-primary',
    name: 'Создать работу в папке',
    display: 'primary',
    sortOrder: 0,
    rules: { deciders: [], conditions: [], validators: [], steps: [] },
    form: { enabled: false, fields: [], comment: 'hidden' },
  },
];

describe('FolderRowActionSplit — кнопка-молния действий на строке папки (#865)', () => {
  afterEach(() => {
    cleanup();
    apiMock.mockReset();
  });

  it('рендерит компактную кнопку-молнию без фонового запроса до открытия', () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const parentClick = vi.fn();
    render(
      <QueryClientProvider client={client}>
        <div onClick={parentClick}>
          <FolderRowActionSplit
            projectId="proj-1"
            node={NODE}
            kindActions={KIND_ACTIONS}
            onRunFolderAction={vi.fn()}
          />
        </div>
      </QueryClientProvider>,
    );

    const trigger = screen.getByRole('button', { name: ui.nodeKinds.actions.menuGroupTitle });
    expect(trigger).toBeTruthy();
    expect(apiMock).not.toHaveBeenCalled();

    // Глушит всплытие React-клика на строку (не открывает/не сворачивает папку).
    fireEvent.click(trigger);
    expect(parentClick).not.toHaveBeenCalled();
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
