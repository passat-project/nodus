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

  it('авто-fallback instant → semantic при пустом instant сохраняет spaceIds и types (#1209)', async () => {
    const spaceId = '00000000-0000-4000-8000-00000000b001';
    const baseResponse = (overrides: Partial<SearchResponse>): SearchResponse => ({
      items: [],
      nextCursor: null,
      total: 0,
      totalCapped: false,
      facets: { types: {} },
      hint: null,
      mode: 'instant',
      semanticAvailable: true,
      tookMs: 5,
      ...overrides,
    });
    const calls: { path: string; query?: Record<string, string> }[] = [];
    const callApi = async (req: { path: string; query?: Record<string, string> }) => {
      calls.push(req);
      if (req.query?.mode === 'instant') {
        return { ok: true as const, data: baseResponse({ mode: 'instant' }) };
      }
      return {
        ok: true as const,
        data: baseResponse({
          mode: 'semantic',
          total: 1,
          facets: { types: { kb_page: 1 } },
          items: [
            {
              type: 'kb_page',
              id: ID,
              title: 'Учёт времени',
              snippet: 'Исправьте старую запись во вкладке Учёт времени',
              score: 0.91,
              relevanceScore: 0.91,
              match: 'exact',
              reasons: ['body'],
              matchSource: 'kb_section',
              matchMeta: { headingTitle: 'Правка времени', headingSlug: 'pravka-vremeni' },
              sourceCreatedAt: '2026-12-01T10:00:00.000Z',
              meta: {
                spaceId,
                spaceName: 'Руководство по Nodus',
                spaceKind: 'corporate',
                projectId: null,
                pathLabel: 'Задачи',
              },
            },
          ],
        }),
      };
    };

    let used = 0;
    const result = await searchQueryTool.handler!(
      {
        query: 'как поменять время за вчера',
        mode: 'instant',
        types: ['kb_page'],
        spaceIds: [spaceId],
        limit: 6,
      },
      {
        authorization: 'Bearer t',
        screen: { moduleId: null, cardKind: null, cardId: null },
        signal: new AbortController().signal,
        available: [],
        activate: () => {},
        callApi,
        semanticSearchBudget: {
          tryConsume: () => {
            if (used >= 2) return false;
            used += 1;
            return true;
          },
          remaining: () => 2 - used,
        },
      },
    );

    expect(calls).toHaveLength(2);
    expect(calls[0]?.query).toMatchObject({ mode: 'instant', types: 'kb_page', spaceIds: spaceId });
    expect(calls[1]?.query).toMatchObject({
      mode: 'semantic',
      types: 'kb_page',
      spaceIds: spaceId,
    });
    expect(used).toBe(1);
    expect(result.text).toContain('автоматически выполнен умный поиск по смыслу');
    expect(result.text).toContain(`kb.get_page pageId="${ID}" section="pravka-vremeni"`);
    expect(result.text).toContain(
      `ui.open_entity kind="kb_page" id="${ID}" headingSlug="pravka-vremeni"`,
    );
  });

  it('не превышает бюджет semanticSearchBudget и при исчерпании остаётся в instant (#1209)', async () => {
    const calls: string[] = [];
    const result = await searchQueryTool.handler!(
      { query: 'переработка', mode: 'semantic', limit: 6 },
      {
        authorization: 'Bearer t',
        screen: { moduleId: null, cardKind: null, cardId: null },
        signal: new AbortController().signal,
        available: [],
        activate: () => {},
        callApi: async (req) => {
          calls.push(req.query?.mode ?? '');
          return {
            ok: true as const,
            data: {
              items: [],
              nextCursor: null,
              total: 0,
              totalCapped: false,
              facets: { types: {} },
              hint: null,
              mode: 'instant',
              semanticAvailable: true,
              tookMs: 5,
            },
          };
        },
        semanticSearchBudget: {
          tryConsume: () => false,
          remaining: () => 0,
        },
      },
    );

    expect(calls).toEqual(['instant']);
    expect(result.text).toContain('Достигнут лимит умного поиска за ход (2)');
  });

  it('не запускает авто-fallback и не тратит бюджет, если semanticAvailable === false (#1209)', async () => {
    const calls: string[] = [];
    let consumed = 0;
    const result = await searchQueryTool.handler!(
      { query: 'переработка', mode: 'instant', limit: 6 },
      {
        authorization: 'Bearer t',
        screen: { moduleId: null, cardKind: null, cardId: null },
        signal: new AbortController().signal,
        available: [],
        activate: () => {},
        callApi: async (req) => {
          calls.push(req.query?.mode ?? '');
          return {
            ok: true as const,
            data: {
              items: [],
              nextCursor: null,
              total: 0,
              totalCapped: false,
              facets: { types: {} },
              hint: null,
              mode: 'instant',
              semanticAvailable: false,
              tookMs: 4,
            },
          };
        },
        semanticSearchBudget: {
          tryConsume: () => {
            consumed += 1;
            return true;
          },
          remaining: () => 2 - consumed,
        },
      },
    );

    expect(calls).toEqual(['instant']);
    expect(consumed).toBe(0);
    expect(result.text).not.toContain('автоматически выполнен умный поиск');
  });
});
