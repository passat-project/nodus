// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ui, type PinnedCardTab, type Registry, type SavedView } from '@nodus/contracts';

const mocks = vi.hoisted(() => ({
  registries: [] as Registry[],
  savedViews: [] as SavedView[],
  api: vi.fn(),
}));

vi.mock('../api-client.js', () => ({
  api: mocks.api,
}));

vi.mock('../registries/api/registries-api.js', () => ({
  useRegistries: vi.fn(() => ({ data: mocks.registries, isSuccess: true })),
}));
vi.mock('../views/list-ext/saved-views-api.js', () => ({
  useCatalogSavedViews: vi.fn(() => ({ data: mocks.savedViews, isSuccess: true })),
}));
vi.mock('./use-project-report-options.js', () => ({
  useProjectReportOptions: vi.fn(() => ({ data: [], isSuccess: true })),
}));

import { reportKeys } from '../api/reports-keys.js';
import { CardAddTabDialog } from './card-add-tab-dialog.js';
import { CardAddTabPopover } from './card-add-tab-popover.js';
import { CardDefaultTabsEditor } from './card-default-tabs-editor.js';

const REG_1 = {
  id: '00000000-0000-4000-8000-000000000010',
  name: 'Выдачи',
  archivedAt: null,
} as unknown as Registry;

const SHARED_VIEW = {
  id: '00000000-0000-4000-8000-000000000020',
  name: 'Открытые задачи',
  entity: 'task',
  level: 'type_default',
} as unknown as SavedView;

const PERSONAL_VIEW = {
  id: '00000000-0000-4000-8000-000000000021',
  name: 'Мой личный вид',
  entity: 'task',
  level: 'personal',
} as unknown as SavedView;

beforeEach(() => {
  // В jsdom нет scrollIntoView, который вызывает Radix Select при открытии.
  Element.prototype.scrollIntoView = vi.fn();
  mocks.registries = [REG_1];
  mocks.savedViews = [SHARED_VIEW, PERSONAL_VIEW];
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('CardDefaultTabsEditor (#637)', () => {
  it('добавляет закреплённую вкладку, меняет порядок и удаляет; в readOnly скрывает управление', () => {
    const onChange = vi.fn();
    const initial: PinnedCardTab[] = [
      {
        id: 't1',
        title: 'Первая',
        source: { kind: 'registry', registryId: REG_1.id, scope: 'record' },
      },
      { id: 't2', title: 'Вторая', source: { kind: 'related_records' } },
    ];
    const { rerender } = render(
      <CardDefaultTabsEditor hostKind="task" tabs={initial} onChange={onChange} />,
    );

    expect(screen.getByText('Первая')).toBeTruthy();
    expect(screen.getByText('Вторая')).toBeTruthy();

    fireEvent.click(screen.getAllByRole('button', { name: ui.cardSourceTabs.moveUp })[1]!);
    expect(onChange).toHaveBeenLastCalledWith([initial[1], initial[0]]);

    fireEvent.click(screen.getAllByRole('button', { name: ui.cardSourceTabs.removeTab })[0]!);
    expect(onChange).toHaveBeenLastCalledWith([initial[1]]);

    fireEvent.click(screen.getByRole('button', { name: ui.cardSourceTabs.addTab }));
    const lastCall = onChange.mock.calls.at(-1)![0] as PinnedCardTab[];
    expect(lastCall).toHaveLength(3);
    expect(lastCall[2]!.title).toBe('Выдачи');
    expect(lastCall[2]!.source).toEqual({
      kind: 'registry',
      registryId: REG_1.id,
      scope: 'record',
    });

    rerender(<CardDefaultTabsEditor hostKind="task" tabs={[]} onChange={onChange} readOnly />);
    expect(screen.getByText(ui.cardSourceTabs.emptyDefaultTabs)).toBeTruthy();
    expect(screen.queryByRole('button', { name: ui.cardSourceTabs.addTab })).toBeNull();
  });

  it('не предлагает личные списки (level=personal) для закрепления в типе', () => {
    mocks.registries = [];
    mocks.savedViews = [PERSONAL_VIEW];
    const onChange = vi.fn();
    render(<CardDefaultTabsEditor hostKind="project" tabs={[]} onChange={onChange} />);

    // Переключаемся на «Сохранённый список» — при наличии только personal-списка добавить нельзя.
    const comboboxes = screen.getAllByRole('combobox');
    fireEvent.click(comboboxes[0]!);
    fireEvent.click(screen.getByText(ui.cardSourceTabs.sources.saved_view));
    const addBtn = screen.getByRole('button', {
      name: ui.cardSourceTabs.addTab,
    }) as HTMLButtonElement;
    expect(addBtn.disabled).toBe(true);
  });
});

describe('CardAddTabPopover и CardAddTabDialog (#637)', () => {
  it('показывает подсказки отсутствия проекта/папки и добавляет личную вкладку', () => {
    const onAdd = vi.fn();
    render(
      <CardAddTabPopover
        host={{ hostKind: 'task', recordId: 't1', projectId: null, nodeId: null }}
        currentCount={0}
        open
        onOpenChange={() => undefined}
        onAdd={onAdd}
      />,
    );
    expect(screen.getByText(ui.cardSourceTabs.noProjectHint)).toBeTruthy();
    expect(screen.getByText(ui.cardSourceTabs.noFolderHint)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: ui.cardSourceTabs.openTab }));
    expect(onAdd).toHaveBeenCalledTimes(1);
    expect(onAdd.mock.calls[0]![0]).toMatchObject({
      title: 'Выдачи',
      source: { kind: 'registry', registryId: REG_1.id, scope: 'record' },
    });
  });

  it('CardAddTabDialog открывает личный реестр в рамке проекта и обновляет кэш при создании собственного отчёта', async () => {
    const onAdd = vi.fn();
    const onOpenChange = vi.fn();
    const queryClient = new QueryClient();
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');
    const createdReport = {
      id: '00000000-0000-4000-8000-000000000777',
      title: 'Отчёт объекта',
      section: 'project',
      scopeKind: 'project',
      projectId: 'p1',
    };
    mocks.api.mockResolvedValue(createdReport);

    const { rerender } = render(
      <QueryClientProvider client={queryClient}>
        <CardAddTabDialog
          open
          onOpenChange={onOpenChange}
          host={{ hostKind: 'project', recordId: 'p1', projectId: 'p1' }}
          currentCount={0}
          onlySources={['registry']}
          onAdd={onAdd}
        />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: ui.cardSourceTabs.openTab }));
    expect(onAdd).toHaveBeenCalledTimes(1);
    expect(onAdd.mock.calls[0]![0]).toMatchObject({
      source: { kind: 'registry', registryId: REG_1.id, scope: 'project' },
    });
    expect(onOpenChange).toHaveBeenCalledWith(false);

    rerender(
      <QueryClientProvider client={queryClient}>
        <CardAddTabDialog
          open
          onOpenChange={onOpenChange}
          host={{ hostKind: 'project', recordId: 'p1', projectId: 'p1' }}
          currentCount={0}
          onlySources={['report']}
          canCreateProjectReport
          onAdd={onAdd}
        />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: ui.reports.projectTab.createOwn }));
    await waitFor(() => {
      expect(queryClient.getQueryData(reportKeys.detail(createdReport.id))).toEqual(createdReport);
    });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: reportKeys.lists() });
  });
});
