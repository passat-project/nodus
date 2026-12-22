// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ui } from '@nodus/contracts';

import { ApiError } from '../../../shared/api-client.js';
import { CounterpartyCard } from './counterparty-card.js';

const h = vi.hoisted(() => ({
  refetch: vi.fn(),
  queryState: {
    data: {
      id: 'cp-1',
      shortName: 'ООО Тест',
      fullName: 'Общество с ограниченной ответственностью «Тест»',
      archivedAt: null,
      lettersCount: 2,
      projectsCount: 1,
      contactPersons: [],
    } as Record<string, unknown> | undefined,
    isLoading: false,
    isError: false,
    error: null as unknown,
  },
}));

vi.mock('../../../shared/lib/use-mobile.js', () => ({ useIsMobile: () => false }));
vi.mock('../../../shared/lib/panel-expanded.js', () => ({ usePanelExpanded: () => true }));
vi.mock('../../../shared/api/api-mock-config.js', () => ({ isDomainMocked: () => false }));
vi.mock('../../../shared/api/counterparty-relations.js', () => ({
  useClientProjects: () => ({ data: undefined }),
}));
vi.mock('../../../shared/counterparties/queries.js', () => ({
  useCounterpartyCard: () => ({
    ...h.queryState,
    refetch: h.refetch,
  }),
}));
vi.mock('../../../shared/counterparties/use-crm-permissions.js', () => ({
  useCanManageCounterparties: () => true,
}));
vi.mock('./counterparty-bottom-bar.js', () => ({ CounterpartyBottomBar: () => null }));
vi.mock('./counterparty-contacts-tab.js', () => ({
  CounterpartyContactsTab: ({ counterpartyId }: { counterpartyId: string }) => (
    <div data-testid="contacts-tab">{counterpartyId}</div>
  ),
}));
vi.mock('./counterparty-related.js', () => ({
  CounterpartyLettersTab: ({ counterpartyId }: { counterpartyId: string }) => (
    <div data-testid="letters-tab">{counterpartyId}</div>
  ),
  CounterpartyProjectsTab: () => null,
}));
vi.mock('./counterparty-requisites.js', () => ({ CounterpartyRequisites: () => null }));
vi.mock('./mobile-counterparty-card.js', () => ({ MobileCounterpartyCard: () => null }));

beforeEach(() => {
  vi.clearAllMocks();
  h.queryState = {
    data: {
      id: 'cp-1',
      shortName: 'ООО Тест',
      fullName: 'Общество с ограниченной ответственностью «Тест»',
      archivedAt: null,
      lettersCount: 2,
      projectsCount: 1,
      contactPersons: [],
    },
    isLoading: false,
    isError: false,
    error: null,
  };
});

afterEach(cleanup);

describe('CounterpartyCard: перегородка данных и вкладок (#1366)', () => {
  it('хит-зона начинается на границе и не нависает на скроллбар левой панели', () => {
    render(<CounterpartyCard counterpartyId="cp-1" />);

    const handle = screen.getByRole('separator', { name: ui.common.resizePanel });
    expect(handle.className).toContain('left-full');
    expect(handle.className).not.toContain('translate-x');
  });

  it('сбрасывает активную вкладку на «Контакты» при смене counterpartyId (W14-01)', () => {
    const { rerender } = render(<CounterpartyCard counterpartyId="cp-1" />);

    fireEvent.click(screen.getByRole('tab', { name: new RegExp(ui.counterparties.tabLetters) }));
    expect(screen.getByTestId('letters-tab')).toBeTruthy();

    h.queryState.data = { ...h.queryState.data, id: 'cp-2', shortName: 'ООО Два' };
    rerender(<CounterpartyCard counterpartyId="cp-2" />);
    expect(screen.getByTestId('contacts-tab').textContent).toBe('cp-2');
    expect(screen.queryByTestId('letters-tab')).toBeNull();
  });

  it('показывает CardNotFound для 404 и 403 (W14-17)', () => {
    h.queryState = {
      data: undefined,
      isLoading: false,
      isError: true,
      error: new ApiError('NOT_FOUND', 'Не найден', 404),
    };
    const { rerender } = render(<CounterpartyCard counterpartyId="cp-404" />);
    expect(screen.getByText(ui.counterparties.notFound)).toBeTruthy();

    h.queryState = {
      data: undefined,
      isLoading: false,
      isError: true,
      error: new ApiError('FORBIDDEN', 'Нет доступа', 403),
    };
    rerender(<CounterpartyCard counterpartyId="cp-403" />);
    expect(screen.getByText(ui.counterparties.notFound)).toBeTruthy();
  });

  it('показывает ошибку загрузки с кнопкой «Повторить» при 5xx (W14-17)', () => {
    h.queryState = {
      data: undefined,
      isLoading: false,
      isError: true,
      error: new ApiError('INTERNAL', 'Сбой сервера', 500),
    };
    render(<CounterpartyCard counterpartyId="cp-500" />);

    expect(screen.getByText(ui.common.loadError)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: ui.common.retry }));
    expect(h.refetch).toHaveBeenCalledTimes(1);
  });
});
