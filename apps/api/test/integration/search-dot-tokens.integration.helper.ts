import { randomUUID } from 'node:crypto';
import { expect } from 'vitest';
import type { AuthUser, SearchResponse } from '@nodus/contracts';

import { Prisma } from '../../src/generated/prisma/client.js';
import type { PrismaService } from '../../src/core/database/prisma.service.js';
import type { SearchIndexService } from '../../src/modules/search/search-index.service.js';
import { buildTsqExpr } from '../../src/modules/search/search-query-tsq.sql.js';

interface DotTokensScenarioCtx {
  prisma: PrismaService;
  index: SearchIndexService;
  alice: AuthUser;
  runTag: string;
  run: (user: AuthUser, partial: Record<string, unknown>) => Promise<SearchResponse>;
  idsOf: (response: SearchResponse, type?: string) => string[];
}

/**
 * Интеграционный сценарий префиксного поиска по логинам, email и доменам с точкой (#1801):
 * реальный PostgreSQL 18, индексация сообщений чата и поиск по `a.pu`, `a.puz`, `a.puzi`,
 * `a.puzikov`, `a.puzikov@pass`, `puzikov`, `nodus.b`, `nodus.by`, защита от ложного
 * совпадения `pu:*` и от SQL/tsquery-ошибок на мусорной пунктуации + `EXPLAIN` GIN-индекса.
 */
export async function runSearchDotTokensScenario(ctx: DotTokensScenarioCtx): Promise<void> {
  const convId = randomUUID();
  const msgLoginId = randomUUID();
  const msgEmailId = randomUUID();
  const msgFalsePuId = randomUUID();
  const msgCleanDomainId = randomUUID();

  await ctx.prisma.conversation.create({
    data: {
      id: convId,
      type: 'group',
      title: `DotSearch ${ctx.runTag}`,
      permissions: {},
      createdBy: ctx.alice.id,
    },
  });
  await ctx.prisma.conversationMember.create({
    data: { conversationId: convId, userId: ctx.alice.id, role: 'owner' },
  });

  await ctx.prisma.message.createMany({
    data: [
      {
        id: msgLoginId,
        conversationId: convId,
        seq: 1,
        authorId: ctx.alice.id,
        clientMessageId: `dot-login-${ctx.runTag}`,
        text: `если в поиске забить a.puzikov или nodus.by , то поиск не находит (${ctx.runTag})`,
      },
      {
        id: msgEmailId,
        conversationId: convId,
        seq: 2,
        authorId: ctx.alice.id,
        clientMessageId: `dot-email-${ctx.runTag}`,
        text: `Ваша почта: a.puzikov@passatproekt.by (${ctx.runTag})`,
      },
      {
        id: msgFalsePuId,
        conversationId: convId,
        seq: 3,
        authorId: ctx.alice.id,
        clientMessageId: `dot-false-${ctx.runTag}`,
        text: `Команда public push put без логина (${ctx.runTag})`,
      },
      {
        id: msgCleanDomainId,
        conversationId: convId,
        seq: 4,
        authorId: ctx.alice.id,
        clientMessageId: `dot-other-domain-${ctx.runTag}`,
        text: `Другой сайт nodus.org для проверки суффикса (${ctx.runTag})`,
      },
    ],
  });

  try {
    await ctx.index.indexIds('message', [msgLoginId, msgEmailId, msgFalsePuId, msgCleanDomainId]);

    const searchInConv = (q: string) =>
      ctx.run(ctx.alice, { q, types: ['message'], conversationId: convId, limit: 20 });

    // `a.pu` находит оба сообщения с `a.puzikov*` и НЕ даёт ложного матча на `public`/`push`/`put`.
    const byApu = await searchInConv('a.pu');
    expect(ctx.idsOf(byApu, 'message')).toEqual(expect.arrayContaining([msgLoginId, msgEmailId]));
    expect(ctx.idsOf(byApu, 'message')).not.toContain(msgFalsePuId);

    // `a.puz`, `a.puzi`, `a.puzikov` находят оба сообщения (и логин, и email).
    for (const q of ['a.puz', 'a.puzi', 'a.puzikov', 'A.Puzikov']) {
      const hits = ctx.idsOf(await searchInConv(q), 'message');
      expect(hits).toEqual(expect.arrayContaining([msgLoginId, msgEmailId]));
      expect(hits).not.toContain(msgFalsePuId);
    }

    // `a.puzikov@` находит сообщение с email и не даёт ложного матча; уточнение домена
    // (`a.puzikov@pass`, `a.puzikov@passatproekt.b`) сужает выдачу строго до email.
    const byAt = ctx.idsOf(await searchInConv('a.puzikov@'), 'message');
    expect(byAt).toContain(msgEmailId);
    expect(byAt).not.toContain(msgFalsePuId);
    for (const q of ['a.puzikov@pass', 'a.puzikov@passatproekt.b']) {
      const hits = ctx.idsOf(await searchInConv(q), 'message');
      expect(hits).toContain(msgEmailId);
      expect(hits).not.toContain(msgLoginId);
    }

    // Поиск по части логина после точки (`puzikov`) находит оба сообщения через keywords (вес C).
    const byPuzikov = await searchInConv('puzikov');
    expect(ctx.idsOf(byPuzikov, 'message')).toEqual(
      expect.arrayContaining([msgLoginId, msgEmailId]),
    );
    expect(ctx.idsOf(byPuzikov, 'message')).not.toContain(msgFalsePuId);

    // `nodus.b` и `nodus.by` находят `nodus.by` и НЕ путают с `nodus.org`.
    const byNodusB = ctx.idsOf(await searchInConv('nodus.b'), 'message');
    expect(byNodusB).toContain(msgLoginId);
    expect(byNodusB).not.toContain(msgCleanDomainId);

    const byNodusBy = ctx.idsOf(await searchInConv('nodus.by'), 'message');
    expect(byNodusBy).toContain(msgLoginId);
    expect(byNodusBy).not.toContain(msgCleanDomainId);

    // Мусорная пунктуация не вызывает SQL/tsquery-ошибок (`a.`, `..`, `a..b`, `a@b.c`).
    for (const q of ['a.', '..', 'a..b', 'a@b.c', 'a@@b', "a.puz'"]) {
      const res = await searchInConv(q);
      expect(Array.isArray(res.items)).toBe(true);
    }

    // `EXPLAIN`: префиксный составной `tsquery` использует GIN-индекс `search_documents_tsv_expr_idx`.
    const plan = await ctx.prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe('SET LOCAL enable_seqscan = off');
      return tx.$queryRaw<{ 'QUERY PLAN': unknown }[]>(Prisma.sql`
        EXPLAIN (FORMAT JSON)
        SELECT source_type, source_id
        FROM search_documents
        WHERE search_tsv(title, body, keywords) @@ ${buildTsqExpr('a.puz')}
      `);
    });
    expect(JSON.stringify(plan)).toContain('search_documents_tsv_expr_idx');
  } finally {
    await ctx.prisma.searchDocument.deleteMany({
      where: {
        sourceType: 'message',
        sourceId: { in: [msgLoginId, msgEmailId, msgFalsePuId, msgCleanDomainId] },
      },
    });
    await ctx.prisma.message.deleteMany({
      where: { id: { in: [msgLoginId, msgEmailId, msgFalsePuId, msgCleanDomainId] } },
    });
    await ctx.prisma.conversation.deleteMany({ where: { id: convId } });
  }
}
