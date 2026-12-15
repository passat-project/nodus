// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { LetterListItem } from '@nodus/contracts';

vi.mock('../api/projects-available.js', () => ({ projectsAvailable: () => true }));
vi.mock('../api/projects-list.js', () => ({
  useProjectsList: () => ({
    data: { items: [{ id: 'p1', code: 'П-1', name: 'Школа' }] },
  }),
}));
vi.mock('../api/users-list.js', () => ({
  useActiveUsersList: () => ({
    data: { items: [{ id: 'u1', displayName: 'Иванов', avatarUrl: null }] },
  }),
}));
vi.mock('../api/process-types-api.js', () => ({
  useLiveProcessTypes: () => ({
    data: [{ id: 't1', name: 'Входящее письмо' }],
  }),
}));
vi.mock('../dictionaries/queries.js', () => ({
  useDictionaryItems: (code: string | null) => ({
    data:
      code === 'delivery-method'
        ? [{ id: 'dm1', name: 'Курьер' }]
        : [{ id: 'rm1', name: 'Эл. почта' }],
  }),
}));
vi.mock('../custom-fields/filter-defs.js', () => ({
  useCustomFieldFilterDefs: () => [],
}));
vi.mock('../custom-fields/queries.js', () => ({
  customFieldValuesOf: () => ({}),
}));
vi.mock('./portfolio-filter-fields.js', () => ({
  usePortfolioFilterDef: () => ({
    id: 'portfolio',
    label: 'Портфель',
    type: 'select',
    options: [{ value: 'pf1', label: 'Жильё' }],
    match: () => true,
  }),
}));

import {
  LETTER_DEFAULT_VISIBLE_FIELDS,
  LETTER_EXCLUDE_FROM_SERVER_TREE,
  useLetterFilterDefs,
} from './use-letter-filter-defs.js';

const STAGE1 = '21000000-0000-4000-8000-000000000001';
const TYPE1 = '11000000-0000-4000-8000-000000000001';

const server = setupServer(
  http.get('/api/v1/letters/stages', () =>
    HttpResponse.json([
      {
        id: STAGE1,
        name: 'На резолюции',
        order: 1,
        systemState: 'active',
        color: 'info',
        typeId: TYPE1,
        typeName: 'Входящее письмо',
      },
    ]),
  ),
);

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    {children}
  </QueryClientProvider>
);

const sampleRow = {
  id: 'l1',
  typeId: TYPE1,
  regNumber: 'Вх-2026/1',
  regDate: '2026-05-10',
  responseDeadline: '2026-06-01',
  sentAt: '2026-05-11T10:00:00.000Z',
  subject: 'Проект',
  stage: { id: STAGE1, name: 'На резолюции', order: 1 },
  counterparty: { id: 'cp1', name: 'ОАО «Заказчик»' },
  addressee: { id: 'u1', displayName: 'Иванов' },
  executor: { id: 'u1', displayName: 'Иванов' },
  resolver: { id: 'u1', displayName: 'Иванов' },
  author: { id: 'u1', displayName: 'Иванов' },
  signedBy: { id: 'u1', displayName: 'Иванов' },
  receiptMethod: { id: 'rm1', name: 'Эл. почта' },
  sendMethod: { id: 'dm1', name: 'Курьер' },
  project: { id: 'p1', name: 'Школа', code: 'П-1' },
  assignmentsTotal: 3,
  spentMinutes: 90,
  confidential: true,
} as unknown as LetterListItem;

describe('useLetterFilterDefs (#1319)', () => {
  it('загружает стадии с группировкой по типу, entityRef корреспондента и все системные поля', async () => {
    const { result } = renderHook(() => useLetterFilterDefs({ box: 'incoming' }), { wrapper });
    await waitFor(() => {
      const stage = result.current.find((d) => d.id === 'stage');
      expect(stage?.options).toHaveLength(1);
    });

    const stageDef = result.current.find((d) => d.id === 'stage')!;
    expect(stageDef.options?.[0]).toMatchObject({
      value: STAGE1,
      group: 'Входящее письмо',
      shortLabel: 'На резолюции',
    });

    const corrDef = result.current.find((d) => d.id === 'correspondent')!;
    expect(corrDef.type).toBe('entityRef');
    expect(corrDef.refKind).toBe('counterparty');

    const ids = result.current.map((d) => d.id);
    expect(ids).toEqual(
      expect.arrayContaining([
        'stage',
        'correspondent',
        'assignee',
        'executor',
        'resolver',
        'author',
        'signedBy',
        'deadline',
        'regDate',
        'sentAt',
        'createdAt',
        'regNumber',
        'subject',
        'type',
        'project',
        'portfolio',
        'receiptMethod',
        'sendMethod',
        'assignmentsCount',
        'spentMinutes',
        'confidential',
        'preset',
      ]),
    );
    expect(LETTER_DEFAULT_VISIBLE_FIELDS).toEqual([
      'stage',
      'correspondent',
      'assignee',
      'deadline',
      'regDate',
    ]);
    expect([...LETTER_EXCLUDE_FROM_SERVER_TREE]).toEqual(
      expect.arrayContaining(['preset', 'mine', 'overdue', 'portfolio', 'confidential']),
    );

    expect(stageDef.match(sampleRow, STAGE1)).toBe(true);
    expect(corrDef.match(sampleRow, { __cond: true, op: 'in', value: ['cp1'] })).toBe(true);
    expect(result.current.find((d) => d.id === 'assignee')!.match(sampleRow, 'u1')).toBe(true);
    expect(result.current.find((d) => d.id === 'regNumber')!.match(sampleRow, '2026')).toBe(true);
  });

  it('скрывает корреспондента и проект по флагам карточки контрагента/проекта', () => {
    const { result } = renderHook(
      () => useLetterFilterDefs({ counterpartyVisible: false, projectVisible: false }),
      { wrapper },
    );
    const ids = result.current.map((d) => d.id);
    expect(ids).not.toContain('correspondent');
    expect(ids).not.toContain('project');
    expect(ids).not.toContain('portfolio');
  });
});
