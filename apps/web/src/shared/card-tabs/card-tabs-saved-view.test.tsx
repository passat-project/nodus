// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ui, type SavedView } from '@nodus/contracts';

const apiMock = vi.hoisted(() => vi.fn());
vi.mock('../api-client.js', () => ({
  api: (...args: unknown[]) => apiMock(...args),
}));

import { useUiPrefsStore } from '../preferences/ui-prefs-store.js';
import { CardSavedViewTab } from './card-saved-view-tab.js';
import { useCardSourceTabs } from './use-card-source-tabs.js';

function withClient(uiNode: React.ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return <QueryClientProvider client={client}>{uiNode}</QueryClientProvider>;
}

const VIEW_TASK: SavedView = {
  id: '00000000-0000-4000-8000-000000000020',
  name: 'Задачи проекта',
  entity: 'task',
  scope: { kind: 'journal' },
  level: 'personal',
  filter: [],
  includeColumns: false,
  sort: [],
  totals: [],
  columns: [],
  createdAt: '2026-12-01T00:00:00.000Z',
  createdBy: '00000000-0000-4000-8000-000000000001',
};

beforeEach(() => {
  apiMock.mockReset();
  useUiPrefsStore.setState({ personal: {}, company: {} });
});

afterEach(() => {
  cleanup();
});

describe('CardSavedViewTab и useCardSourceTabs (#637)', () => {
  it('CardSavedViewTab: показывает заглушку при 404 и рендерит таблицу с принудительной рамкой', async () => {
    apiMock.mockRejectedValueOnce(new Error('404'));
    const { rerender } = render(
      withClient(<CardSavedViewTab viewId={VIEW_TASK.id} scope="project" projectId="p1" />),
    );
    expect(await screen.findByText(ui.cardSourceTabs.savedViewUnavailable)).toBeTruthy();

    apiMock.mockImplementation(async (url: string) => {
      if (url.startsWith('/views/')) return VIEW_TASK;
      if (url.startsWith('/custom-fields/')) return [];
      if (url.startsWith('/tasks')) return { items: [], nextCursor: null };
      return [];
    });
    rerender(
      withClient(
        <CardSavedViewTab
          viewId="00000000-0000-4000-8000-000000000021"
          scope="folder"
          projectId="p1"
          nodeId="n1"
        />,
      ),
    );
    await waitFor(() => {
      const taskCall = apiMock.mock.calls.find(([u]) => String(u).startsWith('/tasks'));
      expect(taskCall?.[0]).toContain('projectId=p1');
      expect(taskCall?.[0]).toContain('nodeId=n1');
    });
  });

  it('CardSavedViewTab (filterTree): встроенные пресеты задач уходят query-параметрами, не в filterTree (#1919)', async () => {
    const viewWithTree: SavedView = {
      ...VIEW_TASK,
      id: '00000000-0000-4000-8000-000000000029',
      filter: [],
      filterTree: {
        kind: 'group',
        logic: 'and',
        items: [{ kind: 'rule', field: 'systemState', op: 'eq', value: 'active' }],
      },
    };
    apiMock.mockImplementation(async (url: string) => {
      if (url === `/views/${viewWithTree.id}`) return viewWithTree;
      if (url.startsWith('/custom-fields/') || url.startsWith('/tasks/stages')) return [];
      if (url.startsWith('/tasks')) return { items: [], nextCursor: null };
      return [];
    });

    render(
      withClient(<CardSavedViewTab viewId={viewWithTree.id} scope="project" projectId="p1" />),
    );
    // Открываем панель фильтров через строку поиска.
    const searchInput = await screen.findByRole('textbox');
    fireEvent.click(searchInput);

    // Кликаем «Просрочены» → overdue=true и никаких `overdue` внутри filterTree.
    fireEvent.click(await screen.findByRole('button', { name: ui.tasks.presetOverdue }));
    await waitFor(() => {
      const urls = apiMock.mock.calls.map(([u]) => String(u)).filter((u) => u.startsWith('/tasks'));
      const hit = urls.find((u) => u.includes('overdue=true'));
      expect(hit).toBeTruthy();
      expect(decodeURIComponent(hit!)).not.toContain('"field":"overdue"');
    });

    // Кликаем «Ждут моего утверждения» → role=creator + filterTree только с systemState=done.
    fireEvent.click(screen.getByRole('button', { name: ui.tasks.presetAwaiting }));
    await waitFor(() => {
      const urls = apiMock.mock.calls.map(([u]) => String(u)).filter((u) => u.startsWith('/tasks'));
      const hit = urls.find((u) => u.includes('role=creator'));
      expect(hit).toBeTruthy();
      const decoded = decodeURIComponent(hit!);
      expect(decoded).toContain('"field":"systemState"');
      expect(decoded).not.toContain('"field":"role"');
    });

    // Кликаем «Требует внимания» → mode=my_unread и никаких `scope` в filterTree (#2028).
    fireEvent.click(screen.getByRole('button', { name: ui.tasks.presetAttention }));
    await waitFor(() => {
      const urls = apiMock.mock.calls.map(([u]) => String(u)).filter((u) => u.startsWith('/tasks'));
      const hit = urls.find((u) => u.includes('mode=my_unread'));
      expect(hit).toBeTruthy();
      expect(decodeURIComponent(hit!)).not.toContain('"field":"scope"');
    });

    // Кликаем «Требует действия» → mode=my_actions и никаких `scope` в filterTree (#2028).
    fireEvent.click(screen.getByRole('button', { name: ui.tasks.presetMyActions }));
    await waitFor(() => {
      const urls = apiMock.mock.calls.map(([u]) => String(u)).filter((u) => u.startsWith('/tasks'));
      const hit = urls.find((u) => u.includes('mode=my_actions'));
      expect(hit).toBeTruthy();
      expect(decodeURIComponent(hit!)).not.toContain('"field":"scope"');
    });
  });

  it('CardSavedViewTab: рендерит списки писем и папок с колонками вида', async () => {
    const letterView: SavedView = {
      ...VIEW_TASK,
      id: '00000000-0000-4000-8000-000000000022',
      entity: 'letter',
      columns: [{ field: 'subject' }],
    };
    const folderView: SavedView = {
      ...VIEW_TASK,
      id: '00000000-0000-4000-8000-000000000023',
      entity: 'folder',
      columns: [{ field: 'name' }],
    };
    apiMock.mockImplementation(async (url: string) => {
      if (url === `/views/${letterView.id}`) return letterView;
      if (url === `/views/${folderView.id}`) return folderView;
      if (url.startsWith('/custom-fields/')) return [];
      if (url.startsWith('/letters')) return { items: [], nextCursor: null };
      if (url.includes('/folders')) return { items: [], nextCursor: null };
      return [];
    });

    const { rerender } = render(
      withClient(<CardSavedViewTab viewId={letterView.id} scope="project" projectId="p1" />),
    );
    await waitFor(() => {
      const letterCall = apiMock.mock.calls.find(([u]) => String(u).startsWith('/letters'));
      expect(letterCall?.[0]).toContain('projectId=p1');
    });

    rerender(
      withClient(<CardSavedViewTab viewId={folderView.id} scope="project" projectId="p1" />),
    );
    await waitFor(() => {
      const folderCall = apiMock.mock.calls.find(([u]) =>
        String(u).includes('/projects/p1/folders'),
      );
      expect(folderCall).toBeTruthy();
    });
  });

  it('useCardSourceTabs: объединяет закреплённые и личные вкладки и фильтрует удалённый реестр', async () => {
    const REG_OK = '00000000-0000-4000-8000-000000000010';
    const REG_GONE = '00000000-0000-4000-8000-000000000011';
    apiMock.mockImplementation(async (url: string) => {
      if (url === '/registries') return [{ id: REG_OK, name: 'Живой', archivedAt: null }];
      return [];
    });
    useUiPrefsStore.setState({
      personal: {
        cardTabs: {
          task: {
            version: 1,
            groups: [{ tabs: ['chat'] }],
            customTabs: [
              {
                id: 'c1',
                title: 'Удалённый',
                source: { kind: 'registry', registryId: REG_GONE, scope: 'record' },
              },
              { id: 'c2', title: 'Связанные', source: { kind: 'related_records' } },
            ],
          },
        },
      },
    });

    function Probe() {
      const bundle = useCardSourceTabs({
        host: { hostKind: 'task', recordId: 't1', projectId: 'p1', nodeId: null },
        defaultTabs: [
          {
            id: 'd1',
            title: 'Живой',
            source: { kind: 'registry', registryId: REG_OK, scope: 'record' },
          },
        ],
      });
      return <div data-testid="ids">{bundle.runtimeIds.join(',')}</div>;
    }

    render(withClient(<Probe />));
    await waitFor(() => {
      expect(screen.getByTestId('ids').textContent).toBe('pinned:d1,personal:c2');
    });
  });
});
