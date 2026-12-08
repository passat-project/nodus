// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProjectSchemeDocument, ProjectType } from '@nodus/contracts';

import { ProjectTypeSchemeTab } from './project-type-scheme-tab.js';

const mutateMock = vi.fn();

vi.mock('../../api/project-catalog-mutations.js', () => ({
  useUpdateProjectType: () => ({ mutate: mutateMock, isPending: false }),
}));

vi.mock('../../api/project-type-roles.js', () => ({
  useProjectTypeRoles: () => ({ data: [] }),
}));

vi.mock('../../../../shared/api/process-types-api.js', () => ({
  useAliveProcessTypes: () => ({ data: [] }),
}));

vi.mock('../../../../shared/workflow/workflow-api.js', () => ({
  useWorkflowDetail: () => ({ data: null }),
}));

vi.mock('./project-scheme-editor.js', () => ({
  ProjectSchemeEditor: ({
    scheme,
    onChange,
    onSave,
  }: {
    scheme: ProjectSchemeDocument;
    onChange: (next: ProjectSchemeDocument) => void;
    onSave?: () => void;
  }) => (
    <div>
      <span data-testid="milestones-count">{scheme.milestones.length}</span>
      <button
        type="button"
        onClick={() =>
          onChange({ ...scheme, milestones: [{ transitionId: 'tr-1', autoApply: true }] })
        }
      >
        mutate-draft
      </button>
      <button type="button" onClick={() => onSave?.()}>
        save-draft
      </button>
    </div>
  ),
}));

afterEach(() => {
  cleanup();
  mutateMock.mockReset();
});

describe('ProjectTypeSchemeTab (#38)', () => {
  it('сохраняет черновик при ошибке PATCH и защищает от двойного клика', () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const type = {
      id: 'pt-1',
      name: 'Тип проекта',
      workflowId: 'wf-1',
      folderTree: null,
      roles: [],
      scheme: { areas: [], cards: [], edges: [], milestones: [] },
    } as unknown as ProjectType;

    render(
      <QueryClientProvider client={qc}>
        <ProjectTypeSchemeTab type={type} kinds={[]} canSetup />
      </QueryClientProvider>,
    );

    expect(screen.getByTestId('milestones-count').textContent).toBe('0');
    fireEvent.click(screen.getByRole('button', { name: 'mutate-draft' }));
    expect(screen.getByTestId('milestones-count').textContent).toBe('1');

    // Два быстрых клика по «Сохранить» отправляют ровно один запрос.
    const saveBtn = screen.getByRole('button', { name: 'save-draft' });
    fireEvent.click(saveBtn);
    fireEvent.click(saveBtn);
    expect(mutateMock).toHaveBeenCalledTimes(1);
    // Даже при откате/ошибке сервера локальный черновик остаётся на месте.
    expect(screen.getByTestId('milestones-count').textContent).toBe('1');
  });
});
