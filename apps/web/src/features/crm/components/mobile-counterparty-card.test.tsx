// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ui, type CounterpartyCard as CounterpartyCardData } from '@nodus/contracts';

vi.mock('./counterparty-requisites.js', () => ({
  CounterpartyRequisites: () => <div data-testid="cp-requisites" />,
}));
vi.mock('./counterparty-contacts-tab.js', () => ({
  CounterpartyContactsTab: () => <div data-testid="cp-contacts" />,
}));
vi.mock('./counterparty-related.js', () => ({
  CounterpartyLettersTab: () => <div data-testid="cp-letters" />,
  CounterpartyProjectsTab: () => <div data-testid="cp-projects" />,
}));

import { MobileCounterpartyCard } from './mobile-counterparty-card.js';

const mockCard = {
  id: 'cp-1',
  shortName: 'ООО «Пассат»',
  fullName: 'Общество с ограниченной ответственностью «Пассат»',
  lettersCount: 3,
  contactPersons: [
    { id: 'c1', archivedAt: null },
    { id: 'c2', archivedAt: '2026-01-01T00:00:00Z' },
  ],
} as unknown as CounterpartyCardData;

/** Тесты мобильной карточки контрагента (#1283). */
describe('MobileCounterpartyCard', () => {
  afterEach(cleanup);

  it('переключает вкладки Реквизиты / Контакты / Письма / Проекты и показывает нижний бар', () => {
    render(
      <MobileCounterpartyCard
        card={mockCard}
        archived
        lettersEnabled
        projectsEnabled
        projectsCount={2}
        bottomBar={<button type="button">Действие</button>}
      />,
    );

    expect(screen.getByTestId('cp-requisites')).toBeTruthy();
    expect(screen.getByText(ui.counterparties.archivedBadge)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Действие' })).toBeTruthy();

    fireEvent.click(
      screen.getByRole('tab', { name: new RegExp(ui.mobile.card.counterpartyTabContacts) }),
    );
    expect(screen.getByTestId('cp-contacts')).toBeTruthy();

    fireEvent.click(
      screen.getByRole('tab', { name: new RegExp(ui.mobile.card.counterpartyTabLetters) }),
    );
    expect(screen.getByTestId('cp-letters')).toBeTruthy();

    fireEvent.click(
      screen.getByRole('tab', { name: new RegExp(ui.mobile.card.counterpartyTabProjects) }),
    );
    expect(screen.getByTestId('cp-projects')).toBeTruthy();
  });
});
