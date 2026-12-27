// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ContactPerson } from '@nodus/contracts';

const permState = vi.hoisted(() => ({
  canCreate: false,
  canManage: false,
  lastTableSelection: undefined as unknown,
}));

vi.mock('../../../app/shell/use-card-stack.js', () => ({
  useOpenCard: () => vi.fn(),
}));
vi.mock('../../../shared/lib/use-mobile.js', () => ({
  useIsMobile: () => false,
}));
vi.mock('../../../shared/counterparties/use-crm-permissions.js', () => ({
  useCanCreateCounterparties: () => permState.canCreate,
  useCanManageCounterparties: () => permState.canManage,
}));
vi.mock('../../../shared/counterparties/queries.js', () => ({
  useCounterpartiesPages: () => ({
    data: {
      pages: [
        {
          items: [
            {
              id: 'cp-1',
              shortName: 'ООО Вектор',
              fullName: 'ООО Вектор',
              unp: '123456789',
              archivedAt: null,
            },
          ],
        },
      ],
    },
    isLoading: false,
    isError: false,
    refetch: vi.fn(),
    hasNextPage: false,
    isFetchingNextPage: false,
    fetchNextPage: vi.fn(),
  }),
}));
vi.mock('../api/counterparty-edit.js', () => ({
  useDeleteCounterparty: () => ({ mutate: vi.fn(), isPending: false }),
  useSetCounterpartyArchived: () => ({ mutate: vi.fn(), isPending: false }),
  useDeleteContactPerson: () => ({ mutate: vi.fn(), isPending: false }),
  useSetContactArchived: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock('../../../shared/views/use-filter-workspace.js', () => ({
  useFilterWorkspace: () => ({
    query: '',
    filters: {},
    views: [],
    activeViewId: null,
    serverFilter: {},
  }),
}));
vi.mock('../../../shared/views/use-list-toolbar.js', () => ({
  useListToolbar: () => ({ query: '', filters: {} }),
  useFilteredList: <T,>(items: T[]) => items,
}));
vi.mock('../../../shared/views/list-toolbar.js', () => ({
  ListToolbar: () => <div data-testid="list-toolbar" />,
}));
vi.mock('../../../shared/views/view-settings.js', () => ({
  ViewSettings: () => null,
}));
vi.mock('../../../shared/views/data-table.js', () => ({
  DataTable: (props: { selectable?: boolean; selection?: unknown }) => {
    permState.lastTableSelection = props.selection;
    return (
      <div
        data-testid="data-table"
        data-selectable={props.selectable === false ? 'no' : 'yes'}
        data-has-selection={props.selection ? 'yes' : 'no'}
      />
    );
  },
}));
vi.mock('./counterparty-bulk-island.js', () => ({
  CounterpartyBulkIsland: () => <div data-testid="counterparty-bulk-island" />,
}));
vi.mock('./contact-bulk-island.js', () => ({
  ContactBulkIsland: () => <div data-testid="contact-bulk-island" />,
}));
vi.mock('./counterparty-form-dialog.js', () => ({
  CounterpartyFormDialog: () => null,
}));
vi.mock('./contact-form.js', () => ({
  ContactFormDialog: () => null,
}));

import { CounterpartiesPage } from '../pages/counterparties-page.js';
import { CounterpartyContactsTab } from './counterparty-contacts-tab.js';

const CONTACTS: ContactPerson[] = [
  {
    id: 'cnt-1',
    fullName: 'Иванов Иван',
    position: 'Директор',
    phone: null,
    email: null,
    archivedAt: null,
  } as ContactPerson,
];

beforeEach(() => {
  permState.canCreate = false;
  permState.canManage = false;
  permState.lastTableSelection = undefined;
});

afterEach(cleanup);

describe('CRM массовые действия и чекбоксы без crm.manage / в архиве (W2-07-4, #1920)', () => {
  it('CounterpartiesPage: скрывает чекбоксы и островок без crm.manage и показывает с crm.manage', () => {
    render(<CounterpartiesPage />);
    expect(screen.getByTestId('data-table').dataset.selectable).toBe('no');
    expect(screen.getByTestId('data-table').dataset.hasSelection).toBe('no');
    expect(screen.queryByTestId('counterparty-bulk-island')).toBeNull();

    cleanup();
    permState.canManage = true;
    render(<CounterpartiesPage />);
    expect(screen.getByTestId('data-table').dataset.selectable).toBe('yes');
    expect(screen.getByTestId('data-table').dataset.hasSelection).toBe('yes');
    expect(screen.getByTestId('counterparty-bulk-island')).toBeTruthy();
  });

  it('CounterpartyContactsTab: скрывает чекбоксы и островок без crm.manage и на архивной карточке', () => {
    // Без crm.manage — нет выделения и островка.
    render(<CounterpartyContactsTab counterpartyId="cp-1" contacts={CONTACTS} readOnly={false} />);
    expect(screen.getByTestId('data-table').dataset.selectable).toBe('no');
    expect(screen.getByTestId('data-table').dataset.hasSelection).toBe('no');
    expect(screen.queryByTestId('contact-bulk-island')).toBeNull();

    // С crm.manage, но на архивной карточке (`readOnly=true`) — тоже скрыто.
    cleanup();
    permState.canManage = true;
    render(<CounterpartyContactsTab counterpartyId="cp-1" contacts={CONTACTS} readOnly />);
    expect(screen.getByTestId('data-table').dataset.selectable).toBe('no');
    expect(screen.getByTestId('data-table').dataset.hasSelection).toBe('no');
    expect(screen.queryByTestId('contact-bulk-island')).toBeNull();

    // С crm.manage на активной карточке — доступно.
    cleanup();
    render(<CounterpartyContactsTab counterpartyId="cp-1" contacts={CONTACTS} readOnly={false} />);
    expect(screen.getByTestId('data-table').dataset.selectable).toBe('yes');
    expect(screen.getByTestId('data-table').dataset.hasSelection).toBe('yes');
    expect(screen.getByTestId('contact-bulk-island')).toBeTruthy();
  });
});
