// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProjectInstanceSchemeResponse, ProjectSchemeDocument } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { ProjectSchemeDialog } from './project-scheme-dialog.js';

const saveMutate = vi.fn();
let mockSchemeData: ProjectInstanceSchemeResponse | undefined;

vi.mock('../../api/project-scheme.js', () => ({
  useProjectInstanceScheme: () => ({ data: mockSchemeData, isLoading: false }),
  useUpdateProjectInstanceScheme: () => ({ mutate: saveMutate, isPending: false }),
}));

vi.mock('../../../../shared/api/node-kinds.js', () => ({
  useNodeKinds: () => ({ data: [] }),
}));

vi.mock('../../../../shared/api/process-types-api.js', () => ({
  useAliveProcessTypes: () => ({ data: [] }),
}));

vi.mock('./project-scheme-editor.js', () => ({
  ProjectSchemeEditor: ({
    scheme,
    onChange,
    onErrorCountChange,
  }: {
    scheme: ProjectSchemeDocument;
    onChange: (next: ProjectSchemeDocument) => void;
    onErrorCountChange?: (count: number) => void;
  }) => (
    <div>
      <button
        type="button"
        onClick={() =>
          onChange({ ...scheme, milestones: [{ transitionId: 'tr-1', autoApply: true }] })
        }
      >
        edit-scheme
      </button>
      <button type="button" onClick={() => onErrorCountChange?.(1)}>
        set-error
      </button>
      <button type="button" onClick={() => onErrorCountChange?.(0)}>
        clear-error
      </button>
    </div>
  ),
}));

afterEach(() => {
  cleanup();
  saveMutate.mockReset();
  mockSchemeData = undefined;
});

function renderDialog() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <ProjectSchemeDialog projectId="proj-1" open onClose={vi.fn()} />
    </QueryClientProvider>,
  );
}

describe('ProjectSchemeDialog (#38 п.15)', () => {
  it('требует обязательную причину, блокирует сохранение при ошибках схемы и отправляет PUT с причиной', () => {
    mockSchemeData = {
      projectId: 'proj-1',
      projectName: 'Объект Гранит',
      typeId: 'pt-1',
      typeName: 'Договор',
      canEdit: true,
      currentStageId: 'st-1',
      passedStageIds: [],
      completedCardIds: [],
      firedCardIds: [],
      firedEdgeIds: [],
      folderTree: null,
      roles: [],
      scheme: { areas: [], cards: [], edges: [], milestones: [] },
      workflow: {
        id: 'wf-1',
        version: 1,
        document: { stages: [], transitions: [], actions: [] },
      },
    } as unknown as ProjectInstanceSchemeResponse;

    renderDialog();

    const saveBtn = screen.getByRole<HTMLButtonElement>('button', {
      name: ui.projectScheme.scheme.instanceEditor.saveButton,
    });
    expect(saveBtn.disabled).toBe(true);

    // Вносим изменение в схему — без причины сохранение всё ещё заблокировано.
    fireEvent.click(screen.getByRole('button', { name: 'edit-scheme' }));
    expect(saveBtn.disabled).toBe(true);

    // Вводим причину — кнопка становится активной.
    const reasonInput = screen.getByPlaceholderText(
      ui.projectScheme.scheme.instanceEditor.reasonPlaceholder,
    );
    fireEvent.change(reasonInput, { target: { value: 'Добавлена автовеха по согласованию' } });
    expect(saveBtn.disabled).toBe(false);

    // Ошибка валидации схемы снова блокирует сохранение.
    fireEvent.click(screen.getByRole('button', { name: 'set-error' }));
    expect(saveBtn.disabled).toBe(true);

    // После исправления ошибки сохранение уходит ровно один раз (защита от двойного клика).
    fireEvent.click(screen.getByRole('button', { name: 'clear-error' }));
    expect(saveBtn.disabled).toBe(false);
    fireEvent.click(saveBtn);
    fireEvent.click(saveBtn);
    expect(saveMutate).toHaveBeenCalledTimes(1);
    expect(saveMutate.mock.calls[0]?.[0]).toEqual({
      baseVersion: 1,
      reason: 'Добавлена автовеха по согласованию',
      scheme: {
        areas: [],
        cards: [],
        edges: [],
        milestones: [{ transitionId: 'tr-1', autoApply: true }],
      },
    });
  });

  it('в режиме readOnly (canEdit=false) скрывает форму причины и кнопку сохранения', () => {
    mockSchemeData = {
      projectId: 'proj-1',
      projectName: 'Объект Гранит',
      typeId: 'pt-1',
      typeName: 'Договор',
      canEdit: false,
      currentStageId: 'st-1',
      passedStageIds: [],
      completedCardIds: [],
      firedCardIds: [],
      firedEdgeIds: [],
      folderTree: null,
      roles: [],
      scheme: { areas: [], cards: [], edges: [], milestones: [] },
      workflow: {
        id: 'wf-1',
        version: 1,
        document: { stages: [], transitions: [], actions: [] },
      },
    } as unknown as ProjectInstanceSchemeResponse;

    renderDialog();
    expect(
      screen.queryByRole('button', { name: ui.projectScheme.scheme.instanceEditor.saveButton }),
    ).toBeNull();
    expect(
      screen.getAllByText(ui.projectScheme.scheme.instanceEditor.readOnlyHint).length,
    ).toBeGreaterThan(0);
  });
});
