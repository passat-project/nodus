import { describe, expect, it } from 'vitest';

import { Prisma } from '../../generated/prisma/client.js';
import {
  buildConversationSubstringCountSql,
  buildConversationSubstringPageSql,
  extractConversationSubstringTokens,
} from './search-query-conversation-substring.sql.js';
import type { SearchSqlParams } from './search-query.sql.js';

const baseParams = (): SearchSqlParams => ({
  q: 'etrov',
  likePrefix: 'etrov%',
  digits: null,
  actorId: '11111111-1111-4111-8111-111111111111',
  enabledTypes: ['message'],
  types: ['message'],
  visibility: Prisma.sql`doc.acl_kind = 'conversation'`,
  conversationId: '22222222-2222-4222-8222-222222222222',
  counterpartyIds: [],
  sort: 'newest',
  cursor: null,
  limit: 20,
});

describe('подстроковый fallback внутри одной беседы (#1964)', () => {
  it('нормализует ё → е, дедуплицирует токены и отклоняет websearch-операторы', () => {
    expect(extractConversationSubstringTokens('Семёнов Etrov')).toEqual(['семенов', 'etrov']);
    expect(extractConversationSubstringTokens('"точная фраза"')).toBeNull();
    expect(extractConversationSubstringTokens('foo OR bar')).toBeNull();
    expect(extractConversationSubstringTokens('смета -черновик')).toBeNull();
    expect(extractConversationSubstringTokens('а')).toBeNull();
    expect(extractConversationSubstringTokens('раз два три четыре пять')).toBeNull();
  });

  it('строит count и page SQL с экранированием LIKE, нормализацией ё/е и baseFilter', () => {
    const tokens = extractConversationSubstringTokens('50%_сёмга')!;
    const countSql = buildConversationSubstringCountSql(baseParams(), tokens);
    expect(countSql.sql).toContain("replace(lower(doc.body), 'ё', 'е') LIKE");
    expect(countSql.sql).toContain("ESCAPE '\\'");
    expect(countSql.sql).toContain('doc.conversation_id =');
    expect(countSql.values).toContain('%50\\%\\_семга%');

    const pageSql = buildConversationSubstringPageSql(baseParams(), tokens);
    expect(pageSql.sql).toContain('source_created_at_iso');
    expect(pageSql.sql).toContain('ORDER BY s.source_created_at DESC');
    expect(pageSql.sql).toContain('doc.conversation_id =');
  });
});
