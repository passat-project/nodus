// @vitest-environment jsdom
import { useEffect } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ui, type Registry } from '@nodus/contracts';

beforeAll(() => {
  if (typeof globalThis.ResizeObserver === 'undefined') {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
});

const EMPTY_RULE = { mode: 'all' as const, roleIds: [], departmentIds: [], userIds: [] };

const REGISTRY_FIXTURE: Registry = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'Журнал выдачи',
  description: 'Рабочий реестр записей',
  icon: null,
  color: null,
  titleFieldId: null,
  access: { view: EMPTY_RULE, create: EMPTY_RULE, edit: EMPTY_RULE, delete: EMPTY_RULE },
  form: { fields: [] },
  archivedAt: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  viewer: { canView: true, canCreate: true, canEdit: true, canDelete: true, canManage: false },
};

const mocks = vi.hoisted(() => ({
  canManage: true,
  registries: [] as Registry[],
  tableMounts: [] as string[],
}));

vi.mock('../../../../shared/registries/api/registries-api.js', () => ({
  useRegistryAccessSummary: () => ({
    data: {
      canManage: mocks.canManage,
      hasAnyAccess: mocks.canManage || mocks.registries.length > 0,
      visibleCount: mocks.registries.length,
    },
    isLoading: false,
  }),
  useRegistries: () => ({
    data: mocks.registries,
    isLoading: false,
  }),
  useCreateRegistry: () => ({
    mutateAsync: vi.fn(),
    isPending: false,
  }),
  useUpdateRegistry: () => ({
    mutateAsync: vi.fn(),
    isPending: false,
  }),
  useArchiveRegistry: () => ({
    mutateAsync: vi.fn(),
    isPending: false,
  }),
  useRestoreRegistry: () => ({
    mutateAsync: vi.fn(),
    isPending: false,
  }),
}));

vi.mock('../../../../shared/registries/components/registry-table-view.js', () => ({
  RegistryTableView: ({ registry }: { registry: Registry }) => {
    useEffect(() => {
      mocks.tableMounts.push(registry.id);
    }, [registry.id]);
    return <div data-testid="registry-table">{registry.name}</div>;
  },
}));

import { RegistriesTab } from './registries-tab.js';

function renderTab() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <RegistriesTab />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  mocks.canManage = true;
  mocks.registries = [];
  mocks.tableMounts = [];
});

describe('вкладка «Реестры» (#636)', () => {
  it('показывает пустое состояние и кнопку создания для настройщика', () => {
    renderTab();

    expect(screen.getAllByText(ui.registries.emptyList).length).toBeGreaterThan(0);
    fireEvent.click(screen.getAllByRole('button', { name: ui.registries.create })[0]!);
    expect(screen.getByText(ui.registries.createTitle)).toBeTruthy();
  });

  it('для обычного сотрудника без права управления скрывает кнопку создания и показывает доступный реестр', () => {
    mocks.canManage = false;
    mocks.registries = [REGISTRY_FIXTURE];
    renderTab();

    expect(screen.queryByRole('button', { name: ui.registries.create })).toBeNull();
    expect(screen.getByTestId('registry-table').textContent).toBe('Журнал выдачи');
  });

  it('поиск реестров поддерживает автосмену раскладки (QWERTY ↔ ЙЦУКЕН)', () => {
    mocks.registries = [
      REGISTRY_FIXTURE,
      {
        ...REGISTRY_FIXTURE,
        id: '22222222-2222-4222-8222-222222222222',
        name: 'Сводка проектов',
      },
    ];
    renderTab();

    const search = screen.getByLabelText(ui.registries.searchRegistries);
    // «;ehyf» → «журна»
    fireEvent.change(search, { target: { value: ';ehyf' } });
    expect(screen.getAllByText('Журнал выдачи').length).toBeGreaterThan(0);
    expect(screen.queryByText('Сводка проектов')).toBeNull();
  });

  it('переключение реестра перемонтирует RegistryTableView по key={activeRegistry.id}', () => {
    const second: Registry = {
      ...REGISTRY_FIXTURE,
      id: '22222222-2222-4222-8222-222222222222',
      name: 'Сводка проектов',
    };
    mocks.registries = [REGISTRY_FIXTURE, second];
    renderTab();

    expect(mocks.tableMounts).toEqual([REGISTRY_FIXTURE.id]);
    fireEvent.click(screen.getByRole('button', { name: 'Сводка проектов' }));
    expect(screen.getByTestId('registry-table').textContent).toBe('Сводка проектов');
    expect(mocks.tableMounts).toEqual([REGISTRY_FIXTURE.id, second.id]);
  });

  it('не дублирует ключи RegistryTableView и RegistrySettingsDialog у выбранного реестра', () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      renderTab();
      const duplicateKeyWarnings = errorSpy.mock.calls.filter((args) =>
        String(args[0]).includes('same key'),
      );
      expect(duplicateKeyWarnings).toEqual([]);
    } finally {
      errorSpy.mockRestore();
    }
  });
});
