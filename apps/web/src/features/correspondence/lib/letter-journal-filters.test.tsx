// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { LetterListItem } from '@nodus/contracts';

vi.mock('../../../shared/api/projects-available.js', () => ({ projectsAvailable: () => true }));
vi.mock('../../../shared/api/projects-list.js', () => ({
  useProjectsList: () => ({
    data: { items: [{ id: 'p1', code: 'П-1', name: 'Школа' }] },
  }),
}));
vi.mock('../../../shared/api/users-list.js', () => ({
  useActiveUsersList: () => ({
    data: { items: [{ id: 'u1', displayName: 'Иванов', avatarUrl: null }] },
  }),
}));
vi.mock('../../../shared/custom-fields/filter-defs.js', () => ({
  useCustomFieldFilterDefs: () => [],
}));
vi.mock('../../../shared/views/portfolio-filter-fields.js', () => ({
  usePortfolioFilterDef: () => ({
    id: 'portfolio',
    label: 'Портфель',
    type: 'select',
    options: [{ value: 'pf1', label: 'Жильё' }],
    match: () => true,
  }),
}));
vi.mock('../api/letters-queries.js', () => ({
  useReceiptMethods: () => ({ data: [{ id: 'rm1', name: 'Эл. почта' }] }),
  useDeliveryMethods: () => ({ data: [{ id: 'dm1', name: 'Курьер' }] }),
}));

import { useLetterJournalFilterDefs } from './letter-journal-filters.js';

const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>
);

const sampleRow = {
  id: 'l1',
  stage: { id: 'st1', name: 'В работе', order: 2 },
  counterparty: { id: 'cp1', name: 'ОАО «Заказчик»' },
  addressee: { id: 'u1', displayName: 'Иванов' },
  executor: { id: 'u1', displayName: 'Иванов' },
  resolver: { id: 'u1', displayName: 'Иванов' },
  author: { id: 'u1', displayName: 'Иванов' },
  receiptMethod: { id: 'rm1', name: 'Эл. почта' },
  sendMethod: { id: 'dm1', name: 'Курьер' },
  project: { id: 'p1', name: 'Школа', code: 'П-1' },
  confidential: true,
} as unknown as LetterListItem;

describe('useLetterJournalFilterDefs (#465)', () => {
  it('возвращает полные наборы фильтров для incoming, outgoing и new с рабочими match', () => {
    const incoming = renderHook(() => useLetterJournalFilterDefs('incoming', [sampleRow]), {
      wrapper,
    }).result.current;
    const idsIn = incoming.map((d) => d.id);
    expect(idsIn).toEqual(
      expect.arrayContaining([
        'stage',
        'counterparty',
        'addressee',
        'executor',
        'resolver',
        'regDate',
        'responseDeadline',
        'receiptMethod',
        'project',
        'portfolio',
        'confidential',
        'preset',
      ]),
    );
    for (const def of incoming) {
      expect(typeof def.match(sampleRow, 'u1')).toBe('boolean');
      expect(typeof def.match(sampleRow, 'yes')).toBe('boolean');
    }
    expect(incoming.find((d) => d.id === 'stage')!.match(sampleRow, 'st1')).toBe(true);
    expect(incoming.find((d) => d.id === 'counterparty')!.match(sampleRow, 'cp1')).toBe(true);
    expect(incoming.find((d) => d.id === 'receiptMethod')!.match(sampleRow, 'rm1')).toBe(true);
    expect(incoming.find((d) => d.id === 'project')!.match(sampleRow, 'p1')).toBe(true);

    const outgoing = renderHook(() => useLetterJournalFilterDefs('outgoing', [sampleRow]), {
      wrapper,
    }).result.current;
    expect(outgoing.map((d) => d.id)).toEqual(
      expect.arrayContaining([
        'stage',
        'counterparty',
        'author',
        'regDate',
        'sendMethod',
        'confidential',
        'preset',
      ]),
    );
    expect(outgoing.find((d) => d.id === 'author')!.match(sampleRow, 'u1')).toBe(true);
    expect(outgoing.find((d) => d.id === 'sendMethod')!.match(sampleRow, 'dm1')).toBe(true);

    const fresh = renderHook(() => useLetterJournalFilterDefs('new', [sampleRow]), {
      wrapper,
    }).result.current;
    expect(fresh.map((d) => d.id)).toEqual(
      expect.arrayContaining(['counterparty', 'addressee', 'receiptMethod', 'project']),
    );
    expect(fresh.some((d) => d.id === 'stage')).toBe(false);
  });
});
