import { describe, expect, it } from 'vitest';
import { SEARCH_SNIPPET_END, SEARCH_SNIPPET_START, type SearchResponse } from '@nodus/contracts';

import { ALL_TOOLS } from '../catalog.js';
import { searchQueryTool } from './search.tools.js';

const ID = '8f1c1c1e-5a0f-4f2a-9d2e-3b7a6c1d0e11';

function response(overrides: Partial<SearchResponse> = {}): SearchResponse {
  return {
    items: [],
    nextCursor: null,
    total: 0,
    totalCapped: false,
    facets: { types: {} },
    hint: null,
    mode: 'instant',
    semanticAvailable: true,
    tookMs: 12,
    ...overrides,
  };
}

describe('search.query (#1277)', () => {
  it('собирает query API из аргументов инструмента', () => {
    const request = searchQueryTool.build?.({
      query: 'гарантия по договору',
      mode: 'semantic',
      types: ['letter', 'kb_page'],
      projectId: ID,
      conversationId: null,
      spaceIds: [ID],
      from: '2026-11-01',
      to: '2026-12-01',
      limit: 7,
    } as never);

    expect(request).toEqual({
      path: '/search',
      query: {
        q: 'гарантия по договору',
        mode: 'semantic',
        types: 'letter,kb_page',
        projectId: ID,
        spaceIds: ID,
        from: '2026-11-01',
        to: '2026-12-01',
        limit: '7',
      },
    });
  });

  it('проецирует все типы, снимает маркеры и даёт ссылки/страницы вложений', () => {
    const data = response({
      items: [
        {
          id: ID,
          title: 'Закупка труб',
          snippet: `${SEARCH_SNIPPET_START}трубы${SEARCH_SNIPPET_END} стальные`,
          score: 0.8,
          match: 'exact',
          reasons: ['title'],
          sourceCreatedAt: '2026-11-01T09:00:00.000Z',
          type: 'task',
          meta: { number: 123, projectId: null, projectName: 'Тендер', deadline: null },
        },
        {
          id: ID,
          title: 'Письмо Вх-2026/431',
          snippet: 'гарантия',
          score: 0.7,
          match: 'exact',
          reasons: ['body'],
          sourceCreatedAt: '2026-11-02T09:00:00.000Z',
          type: 'letter',
          meta: {
            regNumber: 'Вх-2026/431',
            counterpartyId: null,
            counterpartyName: 'ООО Ромашка',
            direction: 'incoming',
          },
          matchSource: 'attachment_pdf',
          matchMeta: { page: 4, fileName: 'договор.pdf' },
        },
        {
          id: ID,
          title: 'Обсуждение',
          snippet: 'гарантия',
          score: 0.6,
          match: 'similar',
          reasons: ['body'],
          sourceCreatedAt: '2026-11-03T09:00:00.000Z',
          type: 'message',
          meta: {
            conversationId: ID,
            conversationType: 'group',
            conversationLabel: 'Беседа',
            taskNumber: null,
            regNumber: null,
            messageId: ID,
            seq: 42,
            threadRootId: null,
            authorId: null,
            authorName: 'Иванов И.',
            createdAt: '2026-11-03T09:00:00.000Z',
          },
        },
        {
          id: ID,
          title: 'Регламент приёмки',
          snippet: 'сроки',
          score: 0.5,
          match: 'exact',
          reasons: ['title'],
          sourceCreatedAt: '2026-11-04T09:00:00.000Z',
          type: 'kb_page',
          meta: {
            spaceId: ID,
            spaceName: 'База компании',
            spaceKind: 'corporate',
            projectId: null,
            pathLabel: 'Регламенты → Приёмка',
          },
        },
        {
          id: ID,
          title: 'Корпус Северный',
          snippet: 'проект',
          score: 0.4,
          match: 'exact',
          reasons: ['title'],
          sourceCreatedAt: '2026-11-05T09:00:00.000Z',
          type: 'project',
          meta: { code: 'АР-12', status: 'active' },
        },
        {
          id: ID,
          title: 'Иванов Иван',
          snippet: 'ГИП',
          score: 0.3,
          match: 'similar',
          reasons: ['body'],
          sourceCreatedAt: '2026-11-06T09:00:00.000Z',
          type: 'employee',
          meta: { positionName: 'ГИП', departmentName: 'BIM', email: null },
        },
      ],
      total: 6,
    });

    const text = searchQueryTool.project?.(data, {
      query: 'гарантия',
      mode: 'instant',
      limit: 10,
    } as never).text;
    expect(text).toContain('найдено 6');
    expect(text).toContain('Задачи · Закупка труб');
    expect(text).toContain('Письма · Письмо Вх-2026/431');
    expect(text).toContain('Сообщения · Обсуждение');
    expect(text).toContain('База знаний · Регламент приёмки');
    expect(text).toContain('Проекты · Корпус Северный');
    expect(text).toContain('Сотрудники · Иванов Иван');
    expect(text).toContain('стр. 4');
    expect(text).toContain('ui.open_entity kind="task"');
    expect(text).toContain('ui.open_entity kind="conversation"');
    expect(text).not.toContain(SEARCH_SNIPPET_START);
    expect(text).not.toContain(SEARCH_SNIPPET_END);
  });

  it('пустая выдача и деградация semantic объясняются модели', () => {
    const empty = searchQueryTool.project?.(response({ hint: 'stopwords', total: 0 }), {
      query: 'и в на',
      mode: 'instant',
      limit: 10,
    } as never).text;
    expect(empty).toContain('Ничего не найдено');
    expect(empty).toContain('служебных слов');

    const degraded = searchQueryTool.project?.(
      response({ degradedToInstant: true, total: 1, items: [] }),
      { query: 'гарантия', mode: 'semantic', limit: 10 } as never,
    ).text;
    expect(degraded).toContain('Умный поиск временно недоступен');
  });

  it('инструмент в каталоге, на горячей полке и с валидным стандартом', () => {
    const tool = ALL_TOOLS.find((entry) => entry.id === 'search.query');
    expect(tool).toBeDefined();
    expect(tool?.module).toBe('search');
    expect(tool?.hot).toBe(true);
    expect(tool?.kind).toBe('read');
    expect(tool?.api).toEqual({ method: 'GET', path: '/search' });
  });
});
