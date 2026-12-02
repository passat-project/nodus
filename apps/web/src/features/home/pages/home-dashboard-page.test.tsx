// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { HomeSummary } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { HomeDashboardPage } from './home-dashboard-page.js';

afterEach(() => {
  cleanup();
});

describe('HomeDashboardPage (#1199): чистая витрина компании без ленты уведомлений', () => {
  it('рендерит показатели, трудозатраты, переработки и дни рождения без ленты уведомлений', () => {
    const user = { id: 'u1', displayName: 'Иван Иванов', avatarUrl: null };
    const data: HomeSummary = {
      stats: { employeeCount: 170, projectsDone: 42, dataNodes: 1200 },
      birthdays: [{ user, date: '2026-12-03', isToday: false }],
      labor: {
        weeks: [{ label: 'Н48', hours: 640 }],
        topOvertime: [{ user, hours: 12 }],
      },
    };

    render(<HomeDashboardPage data={data} />);

    expect(screen.getByText('170')).toBeTruthy();
    expect(screen.getByText('42')).toBeTruthy();
    expect(screen.getByText(ui.home.laborTitle)).toBeTruthy();
    expect(screen.getByText(ui.home.birthdays)).toBeTruthy();
    // Ленты уведомлений на Главной больше нет.
    expect(screen.queryByRole('tablist')).toBeNull();
  });
});
