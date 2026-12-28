// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ui, type ReportDetail } from '@nodus/contracts';

vi.mock('../../../shared/lib/use-mobile.js', () => ({
  useIsMobile: () => false,
}));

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

  it('пикер проекта в шаблоне отчёта фильтрует по коду/названию и режет длинные имена в одну строку (#1939)', () => {
    const onProjectChange = vi.fn();
    const longName = 'Возведение здания инновационного производственного цеха завода «Северный»';
    render(
      <ReportScopeSlot
        {...baseProps}
        needsProjectPicker
        previewProjects={[
          { id: 'p1', name: 'Проект Альфа', code: '01-25' },
          { id: 'p2', name: longName, code: '08-25', color: 'blue' },
        ]}
        onPreviewProjectIdChange={onProjectChange}
        report={{ ...baseReport, scopeKind: 'project', projectId: null }}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Проект Альфа/ }));
    const search = screen.getByPlaceholderText(ui.common.searchPlaceholder);
    fireEvent.change(search, { target: { value: '0825' } });
    expect(screen.queryByRole('option', { name: /Проект Альфа/ })).toBeNull();
    const optionText = screen.getByText(new RegExp(longName));
    expect(optionText.className).toContain('truncate');

    fireEvent.click(screen.getByRole('option', { name: /08-25/ }));
    expect(onProjectChange).toHaveBeenCalledWith('p2');
  });

  it('пикер портфеля показывает состояние ошибки и вызывает onRetryPreview при наличии только «Все портфели»', () => {
    const onRetry = vi.fn();
    render(
      <ReportScopeSlot
        {...baseProps}
        needsPortfolioPicker
        previewError
        onRetryPreview={onRetry}
        report={{ ...baseReport, scopeKind: 'portfolio', portfolioId: null }}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Все портфели/ }));
    expect(screen.getByText(ui.common.loadError)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: ui.common.retry }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});
