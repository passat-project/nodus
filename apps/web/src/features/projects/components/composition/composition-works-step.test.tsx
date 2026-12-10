// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StartWorkPreviewItem } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { api } from '../../../../shared/api-client.js';
import type { PreviewFolderItem } from './composition-model.js';
import {
  CompositionWorksStep,
  useCompositionWorksPreview,
  workItemKey,
} from './composition-works-step.js';

vi.mock('../../../../shared/api-client.js', () => ({
  api: vi.fn(),
}));

vi.mock('../../../../shared/ui/people-field.js', () => ({
  PeopleField: ({
    selectedIds,
    ariaLabel,
    onToggle,
  }: {
    selectedIds: string[];
    ariaLabel: string;
    onToggle: (id: string) => void;
  }) => (
    <button
      type="button"
      aria-label={ariaLabel}
      data-selected={selectedIds.join(',')}
      onClick={() => onToggle('user-2')}
    >
      {selectedIds[0] ?? 'empty'}
    </button>
  ),
}));

vi.mock('../../../../shared/ui/date-time-picker.js', () => ({
  DateTimePicker: ({ ariaLabel }: { ariaLabel: string }) => (
    <input aria-label={ariaLabel} readOnly value="" />
  ),
}));

afterEach(() => cleanup());

const sampleItem: StartWorkPreviewItem = {
  cardId: 'card-1',
  cardName: 'Основная работа',
  taskTypeId: 'tt-1',
  taskTypeName: 'Основная работа',
  title: 'Элемент-01',
  folderTempId: 'tmp-1',
  folderNodeId: null,
  folderName: 'Элемент-01',
  defaultAssignee: null,
  roleName: 'Ведущий специалист',
  assigneeRequired: true,
  defaultDeadline: null,
  askDeadline: false,
};

describe('CompositionWorksStep (#38 п.16)', () => {
  it('формирует устойчивый ключ workItemKey для папки и уровня проекта', () => {
    expect(workItemKey({ cardId: 'c1', folderTempId: 't1' })).toBe('c1:t1');
    expect(workItemKey({ cardId: 'c1', folderNodeId: 'n1' })).toBe('c1:n1');
    expect(workItemKey({ cardId: 'c1' })).toBe('c1:project');
  });

  it('показывает ошибку при сбое preview-start и пустое состояние без стартовых работ', () => {
    const { rerender } = render(
      <CompositionWorksStep
        items={[]}
        loading={false}
        error
        disabled={false}
        overrides={[]}
        onOverridesChange={vi.fn()}
      />,
    );
    expect(screen.getByText(ui.projectScheme.forms.composition.previewError)).toBeTruthy();

    rerender(
      <CompositionWorksStep
        items={[]}
        loading={false}
        error={false}
        disabled={false}
        overrides={[]}
        onOverridesChange={vi.fn()}
      />,
    );
    expect(screen.getByText(ui.projectScheme.forms.composition.worksEmpty)).toBeTruthy();
  });

  it('подсвечивает обязательного исполнителя и обновляет workOverrides при выборе сотрудника', () => {
    const onOverridesChange = vi.fn();
    render(
      <CompositionWorksStep
        items={[sampleItem]}
        loading={false}
        error={false}
        disabled={false}
        overrides={[]}
        onOverridesChange={onOverridesChange}
      />,
    );

    expect(
      screen.getByText(
        ui.projectScheme.forms.composition.worksRoleFallback.replace(
          '{role}',
          'Ведущий специалист',
        ),
      ),
    ).toBeTruthy();

    const peopleBtn = screen.getByRole('button', {
      name: `${ui.projectScheme.forms.composition.worksAssignee}: Элемент-01`,
    });
    peopleBtn.click();
    expect(onOverridesChange).toHaveBeenCalledWith([
      { cardId: 'card-1', folderTempId: 'tmp-1', assigneeId: 'user-2' },
    ]);
  });

  it('useCompositionWorksPreview отфильтровывает осиротевшие workOverrides и отслеживает обязательного исполнителя', async () => {
    vi.mocked(api).mockResolvedValueOnce({ items: [sampleItem] });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const preview: PreviewFolderItem[] = [
      {
        tempId: 'tmp-1',
        parentTempId: null,
        parentNodeId: null,
        treeNodeId: 'tn-1',
        kindId: 'nk-1',
        name: 'Элемент-01',
        optionId: null,
        customFields: {},
        depth: 0,
        alreadyExists: false,
        existingNodeId: null,
        isAlways: false,
      },
    ];
    const { result } = renderHook(
      () =>
        useCompositionWorksPreview({
          worksContext: { typeId: 'pt-1' },
          preview,
          overrides: [{ cardId: 'card-1', folderTempId: 'tmp-removed', assigneeId: 'u-old' }],
        }),
      {
        wrapper: ({ children }) => (
          <QueryClientProvider client={qc}>{children}</QueryClientProvider>
        ),
      },
    );

    // Осиротевшая запись отсечена мгновенно, ещё до прихода ответа preview-start.
    expect(result.current.validOverrides).toEqual([]);
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.hasMissingAssignees).toBe(true);
  });
});
