// @vitest-environment jsdom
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
  appendOnly: true,
  titleFieldId: null,
  access: { view: EMPTY_RULE, create: EMPTY_RULE, edit: EMPTY_RULE, void: EMPTY_RULE },
  form: { fields: [] },
  archivedAt: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  viewer: { canView: true, canCreate: true, canEdit: false, canVoid: true, canManage: false },
};

const mocks = vi.hoisted(() => ({
  canManage: true,
  registries: [] as Registry[],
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
  RegistryTableView: ({ registry }: { registry: Registry }) => (
    <div data-testid="registry-table">{registry.name}</div>
  ),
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
});

describe('вкладка «Реестры» (#636)', () => {
  it('показывает пустое состояние и кнопку создания для настройщика', () => {
    renderTab();

    expect(screen.getAllByText(ui.registries.emptyList).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: ui.registries.create }));
    expect(screen.getByText(ui.registries.createTitle)).toBeTruthy();
  });

  it('для обычного сотрудника без права управления скрывает кнопку создания и показывает доступный реестр', () => {
    mocks.canManage = false;
    mocks.registries = [REGISTRY_FIXTURE];
    renderTab();

    expect(screen.queryByRole('button', { name: ui.registries.create })).toBeNull();
    expect(screen.getByTestId('registry-table').textContent).toBe('Журнал выдачи');
    expect(screen.getByText(ui.registries.appendOnlyBadge)).toBeTruthy();
  });
});
