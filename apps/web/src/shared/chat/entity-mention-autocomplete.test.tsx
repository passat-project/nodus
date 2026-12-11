// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MentionSuggestionsResponse, SearchResponse } from '@nodus/contracts';

const apiMock = vi.hoisted(() => vi.fn());

vi.mock('../api-client.js', () => ({
  api: (...args: unknown[]) => apiMock(...args),
}));

import { EntityMentionAutocompletePanel } from './entity-mention-autocomplete.js';
import { useEntityMentionSearch, type EntityMentionGroup } from './entity-mentions-api.js';

function Harness({ query, projectId }: { query: string; projectId?: string }) {
  const { groups, flat } = useEntityMentionSearch({ query, projectId, maxPerGroup: 4 });
  return (
    <div>
      <div data-testid="groups">{groups.map((g) => g.kind).join(',')}</div>
      <div data-testid="titles">{flat.map((h) => h.title).join('|')}</div>
      <div data-testid="attrs">
        {flat
          .map((h) => (h.matchedAttr ? `${h.matchedAttr.label}:${h.matchedAttr.value}` : ''))
          .filter(Boolean)
          .join('|')}
      </div>
    </div>
  );
}

afterEach(() => {
  cleanup();
  apiMock.mockReset();
});

const SUGGESTIONS: MentionSuggestionsResponse = {
  groups: {
    task: [
      {
        id: '11111111-1111-4111-8111-111111111111',
        type: 'task',
        title: 'Фундамент корпуса',
        snippet: 'Фундамент корпуса',
        score: 1,
        match: 'exact',
        reasons: ['recent'],
        sourceCreatedAt: '2026-12-01T10:00:00.000Z',
        meta: { number: 12, projectId: null, projectName: 'ЖК Северный', deadline: null },
      },
      {
        id: '11111111-1111-4111-8111-222222222222',
        type: 'task',
        title: 'Кровля цеха',
        snippet: 'Кровля цеха',
        score: 0.9,
        match: 'exact',
        reasons: ['recent'],
        sourceCreatedAt: '2026-12-01T09:00:00.000Z',
        meta: { number: 13, projectId: null, projectName: 'ЖК Южный', deadline: null },
      },
    ],
    letter: [],
    project: [],
    project_node: [],
  },
};

describe('useEntityMentionSearch — порог 2 символов и matchedAttr (#1395)', () => {
  it('при 1 символе (++Ф) фильтрует mention-suggestions локально и НЕ вызывает /search', async () => {
    apiMock.mockResolvedValueOnce(SUGGESTIONS);
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    render(
      <QueryClientProvider client={qc}>
        <Harness query="Ф" projectId="33333333-3333-4333-8333-333333333333" />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('titles').textContent).toBe('Фундамент корпуса');
    });
    expect(apiMock).toHaveBeenCalledTimes(1);
    expect(apiMock.mock.calls[0]?.[0]).toBe(
      '/search/mention-suggestions?projectId=33333333-3333-4333-8333-333333333333',
    );
  });

  it('при >= 2 символов вызывает /search с boostProjectId и прокидывает matchedAttr', async () => {
    const searchResp: SearchResponse = {
      items: [
        {
          id: '44444444-4444-4444-8444-444444444444',
          type: 'project_node',
          title: 'Раздел КЖ',
          snippet: '0431-КЖ',
          score: 0.95,
          match: 'exact',
          reasons: ['body'],
          sourceCreatedAt: '2026-12-01T10:00:00.000Z',
          matchedAttr: { label: 'Шифр', value: '0431-КЖ' },
          meta: {
            projectId: '33333333-3333-4333-8333-333333333333',
            projectName: 'ЖК Северный',
            code: '0431-КЖ',
            kindName: 'Комплект',
          },
        },
      ],
      nextCursor: null,
      total: 1,
      totalCapped: false,
      facets: { types: { project_node: 1 } },
      hint: null,
      mode: 'instant',
      semanticAvailable: false,
      tookMs: 5,
    };
    apiMock.mockResolvedValueOnce(searchResp);
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    render(
      <QueryClientProvider client={qc}>
        <Harness query="0431" projectId="33333333-3333-4333-8333-333333333333" />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('attrs').textContent).toBe('Шифр:0431-КЖ');
    });
    expect(String(apiMock.mock.calls[0]?.[0])).toContain('/search?q=0431');
    expect(String(apiMock.mock.calls[0]?.[0])).toContain(
      'boostProjectId=33333333-3333-4333-8333-333333333333',
    );
  });

  it('EntityMentionAutocompletePanel рендерит 4 группы, matchedAttr, состояния loading/error/empty и выбор', () => {
    const anchorRef = { current: document.createElement('div') };
    const onHover = vi.fn();
    const onPick = vi.fn();
    const groups: EntityMentionGroup[] = [
      { kind: 'task', items: [SUGGESTIONS.groups.task[0]!] },
      {
        kind: 'letter',
        items: [
          {
            id: '22222222-2222-4222-8222-222222222222',
            type: 'letter',
            title: 'Запрос по смете',
            snippet: '',
            score: 1,
            match: 'exact',
            reasons: ['title'],
            sourceCreatedAt: '2026-12-01T10:00:00.000Z',
            meta: {
              regNumber: 'Вх-2026/9',
              counterpartyId: null,
              counterpartyName: 'ООО Строй',
              direction: 'incoming',
            },
          },
        ],
      },
      {
        kind: 'project',
        items: [
          {
            id: '33333333-3333-4333-8333-333333333333',
            type: 'project',
            title: 'ЖК Северный',
            snippet: '',
            score: 1,
            match: 'exact',
            reasons: ['title'],
            sourceCreatedAt: '2026-12-01T10:00:00.000Z',
            meta: { code: '2053', status: 'active' },
          },
        ],
      },
      {
        kind: 'project_node',
        items: [
          {
            id: '44444444-4444-4444-8444-444444444444',
            type: 'project_node',
            title: 'Раздел КЖ',
            snippet: '',
            score: 1,
            match: 'exact',
            reasons: ['title'],
            sourceCreatedAt: '2026-12-01T10:00:00.000Z',
            matchedAttr: { label: 'Шифр', value: '0431-КЖ' },
            meta: {
              projectId: '33333333-3333-4333-8333-333333333333',
              projectName: 'ЖК Северный',
              code: '0431-КЖ',
              kindName: 'Раздел',
            },
          },
        ],
      },
    ];

    const { rerender } = render(
      <EntityMentionAutocompletePanel
        groups={[]}
        active={0}
        isLoading
        isError={false}
        onHover={onHover}
        onPick={onPick}
        anchorRef={anchorRef as never}
      />,
    );
    expect(screen.getByText(/Поиск/i)).toBeTruthy();

    rerender(
      <EntityMentionAutocompletePanel
        groups={[]}
        active={0}
        isLoading={false}
        isError
        onHover={onHover}
        onPick={onPick}
        anchorRef={anchorRef as never}
      />,
    );
    expect(screen.getByText(/Не удалось загрузить/i)).toBeTruthy();

    rerender(
      <EntityMentionAutocompletePanel
        groups={[]}
        active={0}
        isLoading={false}
        isError={false}
        onHover={onHover}
        onPick={onPick}
        anchorRef={anchorRef as never}
      />,
    );
    expect(screen.getByText(/Ничего не найдено/i)).toBeTruthy();

    rerender(
      <EntityMentionAutocompletePanel
        groups={groups}
        active={0}
        isLoading={false}
        isError={false}
        onHover={onHover}
        onPick={onPick}
        anchorRef={anchorRef as never}
      />,
    );
    expect(screen.getByText('Фундамент корпуса')).toBeTruthy();
    expect(screen.getByText('Запрос по смете')).toBeTruthy();
    expect(screen.getByText('ЖК Северный')).toBeTruthy();
    expect(screen.getByText('Шифр: 0431-КЖ')).toBeTruthy();

    const options = screen.getAllByRole('option');
    fireEvent.mouseEnter(options[2]!);
    expect(onHover).toHaveBeenCalledWith(2);
    fireEvent.mouseDown(options[3]!);
    expect(onPick).toHaveBeenCalledWith(3);
  });
});
