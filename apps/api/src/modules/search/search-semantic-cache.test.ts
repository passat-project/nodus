import { describe, expect, it } from 'vitest';
import { Prisma } from '../../generated/prisma/client.js';

import type { SearchSqlParams } from './search-query.sql.js';
import { SearchSemanticCache } from './search-semantic-cache.js';

function baseParams(overrides: Partial<SearchSqlParams> = {}): SearchSqlParams {
  return {
    q: 'Договор поставки',
    likePrefix: 'Договор поставки%',
    digits: null,
    actorId: 'u1',
    enabledTypes: ['task', 'letter'],
    types: ['task', 'letter'],
    visibility: Prisma.sql`doc.author_id = ${'u1'}::uuid`,
    counterpartyIds: [],
    sort: 'relevance',
    cursor: null,
    limit: 20,
    ...overrides,
  };
}

describe('SearchSemanticCache (#1431)', () => {
  it('кэширует эмбеддинги с нормализацией регистра/пробелов и различает модели', () => {
    const cache = new SearchSemanticCache();
    expect(cache.getEmbedding('bge-m3', 'Договор')).toBeNull();

    cache.setEmbedding('bge-m3', '  Договор  ', [0.1, 0.2]);
    expect(cache.getEmbedding('bge-m3', 'договор')).toEqual([0.1, 0.2]);
    expect(cache.getEmbedding('other-model', 'договор')).toBeNull();
  });

  it('изолирует отранжированную выдачу по actorId и pre-filter видимости', () => {
    const cache = new SearchSemanticCache();
    const p1 = baseParams();
    const entry = { items: [], facetCounts: { task: 1 } };

    cache.setRanked('bge-m3', p1, entry);
    expect(cache.getRanked('bge-m3', baseParams())).toMatchObject(entry);
    // Другой пользователь — промах кэша.
    expect(cache.getRanked('bge-m3', baseParams({ actorId: 'u2' }))).toBeNull();
    // Изменился pre-filter видимости того же пользователя — промах кэша.
    expect(
      cache.getRanked(
        'bge-m3',
        baseParams({ visibility: Prisma.sql`doc.author_id = ${'u1-new'}::uuid` }),
      ),
    ).toBeNull();
  });
});
