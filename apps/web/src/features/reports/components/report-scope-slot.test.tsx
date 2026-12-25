// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ui, type ReportDetail } from '@nodus/contracts';

import { ReportScopeSlot } from './report-scope-slot.js';

const baseReport: ReportDetail = {
  id: 'r1',
  section: 'shared',
  scopeKind: 'company',
  projectId: null,
  portfolioId: null,
  folderId: null,
  ownerId: 'u1',
  title: 'Отчёт',
  description: '',
  icon: 'chart',
  isSystem: false,
  isFavorite: false,
  sharedWithMe: false,
  canEdit: false,
  canShare: false,
  canDelete: false,
  updatedAt: '2026-12-25T10:00:00.000Z',
  revision: 1,
  document: { schemaVersion: 2, pages: [] } as never,
};

const baseProps = {
  needsProjectPicker: false,
  needsPortfolioPicker: false,
  previewProjects: [{ id: 'p1', name: 'Проект Альфа' }],
  previewPortfolios: [{ id: 'all', name: 'Все портфели' }],
  previewProjectId: 'p1',
  previewPortfolioId: 'all',
  onPreviewProjectIdChange: vi.fn(),
  onPreviewPortfolioIdChange: vi.fn(),
};

afterEach(() => {
  cleanup();
});

describe('ReportScopeSlot (#1869)', () => {
  it('личный отчёт показывает пилюлю «Только мои данные»', () => {
    render(<ReportScopeSlot {...baseProps} report={{ ...baseReport, scopeKind: 'personal' }} />);
    expect(screen.getByText(ui.reports.header.personalScopeBadge)).toBeTruthy();
  });

  it('отчёт компании ничего не выводит', () => {
    const { container } = render(<ReportScopeSlot {...baseProps} report={baseReport} />);
    expect(container.firstChild).toBeNull();
  });

  it('проектный отчёт без пикера показывает название проекта, с пикером — выбор', () => {
    const { rerender } = render(
      <ReportScopeSlot
        {...baseProps}
        report={{ ...baseReport, scopeKind: 'project', projectId: 'p1' }}
      />,
    );
    expect(screen.getByText('Проект Альфа')).toBeTruthy();
    expect(screen.getByText(`${ui.reports.filters.projectPrefix}:`)).toBeTruthy();

    rerender(
      <ReportScopeSlot
        {...baseProps}
        needsProjectPicker
        report={{ ...baseReport, scopeKind: 'project', projectId: null }}
      />,
    );
    expect(screen.getByRole('button', { name: /Проект/ })).toBeTruthy();
  });

  it('проектный отчёт без совпадения показывает ownReportBadge, портфельный — портфель', () => {
    render(
      <ReportScopeSlot
        {...baseProps}
        report={{ ...baseReport, scopeKind: 'portfolio', portfolioId: 'all' }}
      />,
    );
    expect(screen.getByText('Все портфели')).toBeTruthy();
    expect(screen.getByText(`${ui.reports.filters.portfolioPrefix}:`)).toBeTruthy();
  });

  it('проектный отчёт с unknown id показывает запасную подпись', () => {
    render(
      <ReportScopeSlot
        {...baseProps}
        report={{ ...baseReport, scopeKind: 'project', projectId: 'p-missing' }}
      />,
    );
    expect(screen.getByText(ui.reports.projectTab.ownReportBadge)).toBeTruthy();
  });

  it('портфельный отчёт с пикером показывает кнопку выбора', () => {
    render(
      <ReportScopeSlot
        {...baseProps}
        needsPortfolioPicker
        report={{ ...baseReport, scopeKind: 'portfolio', portfolioId: null }}
      />,
    );
    expect(screen.getByRole('button', { name: /Все портфели/ })).toBeTruthy();
  });
});
