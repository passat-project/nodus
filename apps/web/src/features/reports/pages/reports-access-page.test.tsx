// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ui } from '@nodus/contracts';

const mocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  below: false,
}));

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => mocks.navigate,
}));

vi.mock('../../../shared/ui/use-element-width.js', () => ({
  useElementWidthBelow: () => ({ ref: { current: null }, below: mocks.below }),
}));

vi.mock('../../../shared/access/module-access-matrix.js', () => ({
  ModuleAccessMatrix: ({ module }: { module: string }) => (
    <div data-testid="access-matrix" data-module={module} />
  ),
}));

import { ReportsAccessPage } from './reports-access-page.js';

beforeEach(() => {
  mocks.navigate.mockReset();
  mocks.below = false;
});

afterEach(() => {
  cleanup();
});

describe('ReportsAccessPage (#1869)', () => {
  it('на широком экране показывает только матрицу прав без компактной панели', () => {
    mocks.below = false;
    render(<ReportsAccessPage />);

    expect(screen.getByTestId('access-matrix').dataset.module).toBe('reports');
    expect(
      screen.queryByRole('button', {
        name: `${ui.reports.title}: ${ui.reports.tabs.access}`,
      }),
    ).toBeNull();
  });

  it('на узком экране даёт вернуться из «Прав доступа» к разделам отчётов', () => {
    mocks.below = true;
    render(<ReportsAccessPage />);

    expect(screen.getByTestId('access-matrix').dataset.module).toBe('reports');
    expect(screen.queryByRole('button', { name: ui.reports.tree.treeSection })).toBeNull();

    const trigger = screen.getByRole('button', {
      name: `${ui.reports.title}: ${ui.reports.tabs.access}`,
    });
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
    fireEvent.click(trigger);

    fireEvent.click(screen.getByRole('menuitemradio', { name: ui.reports.tabs.personal }));
    expect(mocks.navigate).toHaveBeenCalledWith({ to: '/reports/my' });
  });
});
