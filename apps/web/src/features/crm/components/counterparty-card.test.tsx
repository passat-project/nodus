// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ui } from '@nodus/contracts';

import { CounterpartyCard } from './counterparty-card.js';

vi.mock('../../../shared/lib/use-mobile.js', () => ({ useIsMobile: () => false }));
vi.mock('../../../shared/lib/panel-expanded.js', () => ({ usePanelExpanded: () => true }));
vi.mock('../../../shared/api/api-mock-config.js', () => ({ isDomainMocked: () => false }));
vi.mock('../../../shared/api/counterparty-relations.js', () => ({
  useClientProjects: () => ({ data: undefined }),
}));
vi.mock('../../../shared/counterparties/queries.js', () => ({
  useCounterpartyCard: () => ({
    data: {
      id: 'cp-1',
      shortName: 'ООО Тест',
      fullName: 'Общество с ограниченной ответственностью «Тест»',
      archivedAt: null,
      lettersCount: 0,
      projectsCount: 0,
      contactPersons: [],
    },
    isLoading: false,
  }),
}));
vi.mock('../../../shared/counterparties/use-crm-permissions.js', () => ({
  useCanManageCounterparties: () => true,
}));
vi.mock('./counterparty-bottom-bar.js', () => ({ CounterpartyBottomBar: () => null }));
vi.mock('./counterparty-contacts-tab.js', () => ({ CounterpartyContactsTab: () => null }));
vi.mock('./counterparty-related.js', () => ({
  CounterpartyLettersTab: () => null,
  CounterpartyProjectsTab: () => null,
}));
vi.mock('./counterparty-requisites.js', () => ({ CounterpartyRequisites: () => null }));
vi.mock('./mobile-counterparty-card.js', () => ({ MobileCounterpartyCard: () => null }));

afterEach(cleanup);

describe('CounterpartyCard: перегородка данных и вкладок (#1366)', () => {
  it('хит-зона начинается на границе и не нависает на скроллбар левой панели', () => {
    render(<CounterpartyCard counterpartyId="cp-1" />);

    const handle = screen.getByRole('separator', { name: ui.common.resizePanel });
    expect(handle.className).toContain('left-full');
    expect(handle.className).not.toContain('translate-x');
  });
});
