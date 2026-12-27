// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { defaultHomeDashboardDocument, type ReportDetail } from '@nodus/contracts';

const PORTF_1 = '00000000-0000-4000-8000-000000000101';

vi.mock('../../../shared/api/projects-list.js', () => ({
  useProjectsList: () => ({ data: { items: [] }, isPending: false }),
  useProjectGroups: () => ({ data: [{ id: PORTF_1, name: 'Жильё' }], isPending: false }),
}));

import { useReportPreviewScope } from './use-report-preview-scope.js';

function makeReport(overrides: Partial<ReportDetail>): ReportDetail {
  return {
    id: '00000000-0000-4000-8000-000000000201',
    section: 'templates',
    scopeKind: 'portfolio',
    projectId: null,
    portfolioId: null,
    folderId: null,
    ownerId: null,
    title: 'Сводка по портфелю',
    description: null,
    icon: 'folder',
    isSystem: true,
    isFavorite: false,
    sharedWithMe: false,
    canEdit: false,
    canShare: false,
    canDelete: false,
    revision: 1,
    document: defaultHomeDashboardDocument(),
    updatedAt: '2026-12-28T00:00:00.000Z',
    ...overrides,
  };
}

/** Юнит-тесты `useReportPreviewScope`: «Все портфели» → `company`, без `WHERE false` (#1919). */
describe('useReportPreviewScope (#1919)', () => {
  it('при дефолтном «Все портфели» возвращает scopeContext company, а при выборе портфеля — portfolio', () => {
    const { result } = renderHook(() =>
      useReportPreviewScope(makeReport({ scopeKind: 'portfolio' })),
    );
    expect(result.current.needsPortfolioPicker).toBe(true);
    expect(result.current.previewPortfolioId).toBe('all');
    expect(result.current.scopeContext).toEqual({ kind: 'company' });

    act(() => result.current.setPreviewPortfolioId(PORTF_1));
    expect(result.current.scopeContext).toEqual({ kind: 'portfolio', portfolioId: PORTF_1 });

    act(() => result.current.setPreviewPortfolioId('all'));
    expect(result.current.scopeContext).toEqual({ kind: 'company' });
  });

  it('для закреплённого portfolioId отчёта всегда использует этот портфель', () => {
    const { result } = renderHook(() =>
      useReportPreviewScope(makeReport({ scopeKind: 'portfolio', portfolioId: PORTF_1 })),
    );
    expect(result.current.needsPortfolioPicker).toBe(false);
    expect(result.current.scopeContext).toEqual({ kind: 'portfolio', portfolioId: PORTF_1 });
  });
});
