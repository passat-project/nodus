// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ui } from '@nodus/contracts';

import { MobileSearchLinks } from './mobile-search-links.js';
import { MobileSearchRefine } from './mobile-search-refine.js';
import { MobileSmartSearchChip } from './mobile-search-controls.js';
import { useSearchStore } from '../model/search-store.js';

const h = vi.hoisted(() => ({
  open: vi.fn(),
  recent: vi.fn(),
  crm: true,
  pending: false,
  stale: false,
}));
vi.mock('../../../shared/lib/card-bridge.js', () => ({ openCardViaBridge: h.open }));
vi.mock('../model/use-recent-searches.js', () => ({
  useRecentSearches: () => ({ push: h.recent }),
}));
vi.mock('../../../shared/api/module-available.js', () => ({
  useModuleEnabled: (name: string) => name !== 'crm' || h.crm,
}));
vi.mock('../../../shared/auth-store.js', () => ({
  useAuthStore: (select: (s: unknown) => unknown) =>
    select({ user: { id: 'me', modules: ['projects', 'chat', 'crm'] } }),
}));
vi.mock('../../../shared/api/projects-available.js', () => ({ projectsAvailable: () => true }));
vi.mock('../../../shared/api/projects-list.js', () => ({
  useProjectsList: () => ({
    data: { items: [{ id: 'pr-1', name: 'Корпус', code: 'К1', color: 'blue' }] },
  }),
}));
vi.mock('../../../shared/chat/chat-queries.js', () => ({
  useConversationSearch: (q: string) => ({
    data: {
      items:
        q === 'узел'
          ? [{ id: 'group', type: 'group', title: 'Рабочий узел', membersPreview: [] }]
          : [],
    },
    isFetching: h.pending,
    isPlaceholderData: h.stale,
  }),
}));
vi.mock('../../../shared/counterparties/queries.js', () => ({
  useCounterpartyOptions: (q: string) => ({
    data: q === 'узел' ? [{ id: 'co', shortName: 'Узел-проект' }] : [],
    isFetching: h.pending,
    isPlaceholderData: h.stale,
  }),
}));

describe('общий мобильный поиск', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.crm = true;
    h.pending = false;
    h.stale = false;
    useSearchStore.getState().openSearch(true);
  });
  afterEach(cleanup);

  it('находит имена бесед и организаций без совпадений в индексе и не показывает недоступный модуль', () => {
    const { rerender } = render(<MobileSearchLinks query="узел" empty={<p>Нет результатов</p>} />);
    fireEvent.click(screen.getByRole('button', { name: /Узел-проект/ }));
    expect(h.open).toHaveBeenCalledWith({ kind: 'counterparty', id: 'co' });
    expect(h.recent).toHaveBeenCalledWith('узел');
    h.crm = false;
    rerender(<MobileSearchLinks query="узел" empty={null} />);
    expect(screen.queryByText('Узел-проект')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Рабочий узел/ }));
    expect(h.open).toHaveBeenCalledWith({ kind: 'messenger', id: 'group' });
  });
  it('не открывает устаревшую подсказку и не мигает пустым состоянием во время запроса', () => {
    h.stale = true;
    h.pending = true;
    const { rerender } = render(<MobileSearchLinks query="узел" empty={<p>Пусто</p>} />);
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByText('Пусто')).toBeNull();
    h.stale = false;
    h.pending = false;
    rerender(<MobileSearchLinks query="другое" empty={<p>Пусто</p>} />);
    expect(screen.getByText('Пусто')).toBeTruthy();
  });
  it('один текст сохраняется при уточнении источника, периода, проекта и сортировки', () => {
    const s = useSearchStore.getState();
    s.setQuery('смета');
    render(<MobileSearchRefine />);
    fireEvent.click(screen.getByRole('button', { name: ui.mobile.search.refine }));
    fireEvent.click(screen.getByRole('button', { name: ui.search.types.task }));
    fireEvent.click(screen.getByRole('button', { name: /^Период/ }));
    fireEvent.click(screen.getByRole('button', { name: ui.search.filters.week }));
    fireEvent.click(screen.getByRole('button', { name: /^Проект\s*Любой/ }));
    fireEvent.click(screen.getByRole('button', { name: /К1.*Корпус/ }));
    fireEvent.click(screen.getByRole('button', { name: ui.search.filters.newest }));
    expect(useSearchStore.getState()).toMatchObject({
      query: 'смета',
      types: ['task'],
      period: 'week',
      projectId: 'pr-1',
      sort: 'newest',
    });
    fireEvent.click(screen.getByRole('button', { name: ui.search.filters.reset }));
    expect(useSearchStore.getState()).toMatchObject({
      query: 'смета',
      types: [],
      period: 'any',
      projectId: null,
      sort: 'relevance',
    });
  });
  it('семантика не запускается автоматически и недоступна без подходящего запроса', () => {
    const run = vi.fn();
    const { rerender } = render(
      <MobileSmartSearchChip available={false} active={false} loading={false} onRun={run} />,
    );
    fireEvent.click(screen.getByRole('button'));
    expect(run).not.toHaveBeenCalled();
    rerender(<MobileSmartSearchChip available active={false} loading={false} onRun={run} />);
    fireEvent.click(screen.getByRole('button', { name: ui.search.mode.semantic }));
    expect(run).toHaveBeenCalledTimes(1);
  });
});
