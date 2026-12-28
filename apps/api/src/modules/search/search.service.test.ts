import { describe, expect, it, vi } from 'vitest';
import { ErrorCode, type AuthUser, type SearchRequest } from '@nodus/contracts';

import { DomainException } from '../../core/errors/domain-exception.js';
import { Prisma } from '../../generated/prisma/client.js';
import { conversationLabel } from './search-hit-labels.helper.js';
import { SearchService } from './search.service.js';

const ACTOR: AuthUser = {
  id: '00000000-0000-4000-8000-000000000010',
  email: 'user@nodus.by',
  displayName: 'Иван Иванов',
  permissions: [],
};

const SECRET_PROJECT = '00000000-0000-4000-8000-000000000777';
const VISIBLE_PROJECT = '00000000-0000-4000-8000-000000000111';

/** Создаёт SearchService с минимальными моками зависимостей для проверки фильтра projectId. */
function makeService(visibleProjectIds: string[]) {
  const repo = {
    hasDocuments: vi.fn(async () => true),
    hasSearchTerms: vi.fn(async () => true),
    hasExactSearchTerms: vi.fn(async () => true),
    search: vi.fn(async () => ({ rows: [], counts: [] })),
    searchConversationSubstring: vi.fn(async () => ({ rows: [], counts: [] })),
    sourceRefs: vi.fn(async () => []),
  };
  const analytics = { record: vi.fn() };
  const visibility = {
    build: vi.fn(async () => ({
      enabledTypes: ['letter', 'task', 'project'] as const,
      sql: Prisma.sql`TRUE`,
    })),
  };
  const projects = {
    viewScopeFor: vi.fn(async () => ({
      visibleProjectIds,
      hiddenProjectIds: [SECRET_PROJECT],
    })),
    refsFor: vi.fn(async () => []),
  };
  const counterparties = { searchIds: vi.fn(async () => []), refs: vi.fn(async () => []) };
  const users = { findRefs: vi.fn(async () => []) };
  const chat = { conversationRefs: vi.fn(async () => []) };
  const kb = { spaceMeta: vi.fn(async () => new Map()) };

  const service = new SearchService(
    repo as never,
    analytics as never,
    visibility as never,
    projects as never,
    counterparties as never,
    users as never,
    chat as never,
    kb as never,
  );
  return { service, repo, analytics, projects, visibility };
}

describe('SearchService — защита фильтра projectId от скрытых проектов (SEC-10)', () => {
  it('не обращается к репозиторию и возвращает пустую выдачу, если projectId скрыт от актора', async () => {
    const { service, repo } = makeService([VISIBLE_PROJECT]);
    const request: SearchRequest = {
      q: 'договор',
      mode: 'instant',
      projectId: SECRET_PROJECT,
      sort: 'relevance',
      limit: 20,
    };

    const result = await service.search(ACTOR, request);

    expect(result.items).toEqual([]);
    expect(result.total).toBe(0);
    expect(result.facets.types).toEqual({ letter: 0, task: 0, project: 0 });
    expect(repo.search).not.toHaveBeenCalled();
  });

  it('выполняет поиск, если projectId входит в видимые проекты актора', async () => {
    const { service, repo } = makeService([VISIBLE_PROJECT]);
    repo.search.mockResolvedValueOnce({
      rows: [],
      counts: [{ source_type: 'task', cnt: 1 }] as never,
    });
    const request: SearchRequest = {
      q: 'договор',
      mode: 'instant',
      projectId: VISIBLE_PROJECT,
      sort: 'relevance',
      limit: 20,
    };

    await service.search(ACTOR, request);

    expect(repo.search).toHaveBeenCalledTimes(1);
    expect(repo.search).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: VISIBLE_PROJECT, q: 'договор' }),
    );
  });

  it('логирует SEARCH_TIMEOUT в search_queries с hint="timeout" и пробрасывает 504 (#1774)', async () => {
    const { service, repo, analytics } = makeService([VISIBLE_PROJECT]);
    const timeoutErr = new DomainException(ErrorCode.SEARCH_TIMEOUT, 'Search timed out');
    repo.search.mockRejectedValueOnce(timeoutErr);

    const request: SearchRequest = {
      q: 'подарок',
      mode: 'instant',
      sort: 'relevance',
      limit: 20,
    };

    await expect(service.search(ACTOR, request)).rejects.toBe(timeoutErr);
    expect(analytics.record).toHaveBeenCalledTimes(1);
    expect(analytics.record).toHaveBeenCalledWith(
      ACTOR,
      request,
      expect.objectContaining({
        total: 0,
        hint: 'timeout',
        mode: 'instant',
        tookMs: expect.any(Number),
      }),
    );
  });

  it('не пишет hint="timeout" при прочих ошибках репозитория (#1774)', async () => {
    const { service, repo, analytics } = makeService([VISIBLE_PROJECT]);
    repo.search.mockRejectedValueOnce(new Error('db connection lost'));

    await expect(
      service.search(ACTOR, {
        q: 'подарок',
        mode: 'instant',
        sort: 'relevance',
        limit: 20,
      }),
    ).rejects.toThrow('db connection lost');
    expect(analytics.record).not.toHaveBeenCalled();
  });

  it('запускает подстроковый fallback внутри conversationId для значимого запроса при 0 FTS (#1964)', async () => {
    const { service, repo, visibility } = makeService([VISIBLE_PROJECT]);
    visibility.build.mockResolvedValueOnce({
      enabledTypes: ['message'] as never,
      sql: Prisma.sql`TRUE`,
    });
    repo.searchConversationSubstring.mockResolvedValueOnce({
      rows: [
        {
          source_type: 'message',
          source_id: '00000000-0000-4000-8000-000000000901',
          title: '',
          body: 'Почта i.petrov@example.com',
          payload: { conversationId: VISIBLE_PROJECT },
          source_created_at: new Date('2026-12-01T10:00:00.000Z'),
          author_id: null,
          participant_ids: [],
          score_int: 24000,
          exact_leg: false,
          fts_leg: false,
          trgm_leg: true,
          cp_leg: false,
          title_hit: false,
          body_hit: true,
          number_hit: false,
          recent_hit: false,
          body_headline: '',
        },
      ] as never,
      counts: [{ source_type: 'message', cnt: 1, fts_cnt: 0, att_fts_cnt: 0 }] as never,
    });

    const result = await service.search(ACTOR, {
      q: 'etrov',
      conversationId: VISIBLE_PROJECT,
      types: ['message'],
      mode: 'instant',
      sort: 'newest',
      limit: 20,
    });

    expect(repo.searchConversationSubstring).toHaveBeenCalledTimes(1);
    expect(result.total).toBe(1);
    expect(result.hint).toBeNull();
  });

  it('для стоп-слова длиной ≥ 3 без FTS-совпадений не запускает подстроковый fallback и возвращает hint="stopwords" (#1964)', async () => {
    const { service, repo, visibility } = makeService([VISIBLE_PROJECT]);
    visibility.build.mockResolvedValueOnce({
      enabledTypes: ['message'] as never,
      sql: Prisma.sql`TRUE`,
    });
    repo.hasSearchTerms.mockResolvedValueOnce(true);
    repo.hasExactSearchTerms.mockResolvedValueOnce(false);
    // Переключённая раскладка тоже пуста.
    repo.hasSearchTerms.mockResolvedValueOnce(false);

    const result = await service.search(ACTOR, {
      q: 'так',
      conversationId: VISIBLE_PROJECT,
      types: ['message'],
      mode: 'instant',
      sort: 'newest',
      limit: 20,
    });

    expect(repo.searchConversationSubstring).not.toHaveBeenCalled();
    expect(result.total).toBe(0);
    expect(result.hint).toBe('stopwords');
  });

  it('conversationLabel подписывает личную беседу isSelfNotes как «Избранное» (#1964)', () => {
    const label = conversationLabel(
      {
        id: '00000000-0000-4000-8000-000000000999',
        type: 'direct',
        title: null,
        taskId: null,
        letterId: null,
        isSelfNotes: true,
      },
      { conversations: new Map(), taskNumbers: new Map(), letterNumbers: new Map() },
    );
    expect(label).toBe('Избранное');
  });
});
