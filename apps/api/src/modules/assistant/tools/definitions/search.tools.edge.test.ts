import { describe, expect, it } from 'vitest';
import type { SearchResponse } from '@nodus/contracts';

import { searchQueryTool } from './search.tools.js';

const ID = '8f1c1c1e-5a0f-4f2a-9d2e-3b7a6c1d0e11';

/** Граничные сценарии `search.query`: дедупликация, обрезка сниппета и охранник границы (#1277). */
describe('search.query — граничные случаи (#1277)', () => {
  it('дедуплицирует types и spaceIds, обрезает длинный сниппет и переживает пустой ответ', () => {
    const request = searchQueryTool.build?.({
      query: 'договор',
      mode: 'instant',
      types: ['letter', 'letter', 'task'],
      spaceIds: [ID, ID],
      limit: 6,
    } as never);
    expect(request?.query?.types).toBe('letter,task');
    expect(request?.query?.spaceIds).toBe(ID);

    const longSnippet = 'а'.repeat(300);
    const data: SearchResponse = {
      items: [
        {
          id: ID,
          title: 'Закупка',
          snippet: longSnippet,
          score: 0.9,
          match: 'exact',
          reasons: ['body'],
          sourceCreatedAt: '2026-11-01T09:00:00.000Z',
          type: 'task',
          meta: { number: 1, projectId: null, projectName: null, deadline: null },
        },
      ],
      nextCursor: null,
      total: 1,
      totalCapped: false,
      facets: { types: {} },
      hint: null,
      mode: 'instant',
      semanticAvailable: true,
      tookMs: 5,
    };
    const projected = searchQueryTool.project?.(data, {
      query: 'закупка',
      mode: 'instant',
      limit: 6,
    } as never).text;
    expect(projected).not.toContain(longSnippet);
    expect(projected).toContain('…');

    expect(
      searchQueryTool.project?.(
        null as never,
        {
          query: 'договор',
          mode: 'instant',
          limit: 6,
        } as never,
      ).text,
    ).toContain('пустой ответ сервера');
    expect(
      searchQueryTool.project?.(
        {} as never,
        {
          query: 'договор',
          mode: 'instant',
          limit: 6,
        } as never,
      ).text,
    ).toContain('Ничего не найдено');
  });
});
