import { expect, vi } from 'vitest';
import type { SearchResponse } from '@nodus/contracts';

import { Prisma } from '../../src/generated/prisma/client.js';
import type { PrismaService } from '../../src/core/database/prisma.service.js';
import type { SearchIndexService } from '../../src/modules/search/search-index.service.js';
import {
  cleanupSearchAttachmentsFixtures,
  createScenarioIds,
  seedSearchAttachmentsFixtures,
} from './search-attachments.fixtures.js';

/** Пользователь тестовых фикстур `search.integration.test.ts`. */
export interface SearchTestActor {
  id: string;
  email: string;
  displayName: string;
  permissions: string[];
}

/**
 * Сквозной интеграционный сценарий Этапа 1 (#1250):
 * - поиск по тексту PDF и скриншота в чате (глобально и с `conversationId`) с `[скриншот]` / `[стр. N]`;
 * - поиск слова с 1 OCR-опечаткой через мягкий `pg_trgm` fallback (`0.55`);
 * - поиск по вложению БЗ, фильтр `spaceIds` и запрет утечки скрытого чата и чужой БЗ.
 */
export async function runSearchAttachmentsScenario(ctx: {
  prisma: PrismaService;
  index: SearchIndexService;
  alice: SearchTestActor;
  bob: SearchTestActor;
  runTag: string;
  run: (user: SearchTestActor, query: Record<string, unknown>) => Promise<SearchResponse>;
  idsOf: (response: SearchResponse, type?: string) => string[];
}): Promise<void> {
  const { prisma, index, alice, bob, runTag, run, idsOf } = ctx;
  const ids = createScenarioIds();

  try {
    await seedSearchAttachmentsFixtures(prisma, ids, alice.id, bob.id, runTag);

    for (const fId of [
      ids.fileChatPdf,
      ids.fileChatImg,
      ids.fileSecretChat,
      ids.fileKbPdf,
      ids.fileKbSecret,
    ]) {
      await index.indexByFile(fId);
    }

    // 1. Поиск скриншота в чате глобально и с conversationId + метка `[скриншот]`.
    const globalImg = await run(alice, { q: `теплообменник ${runTag}` });
    expect(idsOf(globalImg, 'message')).toContain(ids.msgImg);
    const inConvImg = await run(alice, {
      q: `теплообменник ${runTag}`,
      conversationId: ids.convVisible,
    });
    expect(idsOf(inConvImg, 'message')).toEqual([ids.msgImg]);
    expect(inConvImg.items[0]?.snippet).toContain('[скриншот]');

    // 2. Поиск по слову с 1 OCR-опечаткой в 4-й странице PDF чата (pg_trgm 0.55 fallback).
    const typoRes = await run(alice, {
      q: 'гидроизоляционная',
      conversationId: ids.convVisible,
    });
    expect(idsOf(typoRes, 'message')).toContain(ids.msgPdf);
    expect(typoRes.items[0]?.snippet).toContain('[стр. 4]');

    // 3. Изоляция: Alice НЕ видит вложение скрытого чата через file_text_pages.
    const leakedChat = await run(alice, { q: `паропровод ${runTag}` });
    expect(idsOf(leakedChat, 'message')).not.toContain(ids.msgSecret);
    const bobChat = await run(bob, { q: `паропровод ${runTag}` });
    expect(idsOf(bobChat, 'message')).toContain(ids.msgSecret);

    // 4. Вложение БЗ + фильтр spaceIds (свой vs чужой UUID без утечки).
    const kbAllowed = await run(alice, {
      q: `виброизоляции ${runTag}`,
      spaceIds: [ids.spacePublic],
    });
    expect(idsOf(kbAllowed, 'kb_page')).toEqual([ids.pagePublic]);

    const kbForeign = await run(alice, {
      q: `виброизоляции ${runTag}`,
      spaceIds: [ids.spacePrivate],
    });
    expect(kbForeign.items).toHaveLength(0);
    expect(kbForeign.total).toBe(0);

    const kbAllForAlice = await run(alice, { q: `виброизоляции ${runTag}`, types: ['kb_page'] });
    expect(idsOf(kbAllForAlice, 'kb_page')).toEqual([ids.pagePublic]);
  } finally {
    await cleanupSearchAttachmentsFixtures(prisma, ids);
  }
}

/**
 * Проверяет использование GIN-индекса по раскрытому FTS-выражению (SQL-функция инлайнится).
 */
export async function assertSearchUsesTsvGinIndex(
  prisma: PrismaService,
  word: string,
): Promise<void> {
  const plan = await prisma.$transaction(async (tx) => {
    await tx.$executeRawUnsafe('SET LOCAL enable_seqscan = off');
    return tx.$queryRaw<{ 'QUERY PLAN': unknown }[]>(Prisma.sql`
      EXPLAIN (FORMAT JSON)
      SELECT 1 FROM search_documents
      WHERE search_tsv(title, body, keywords) @@ websearch_to_tsquery('russian', ${word})
    `);
  });
  expect(JSON.stringify(plan)).toContain('search_documents_tsv_expr_idx');
}

/**
 * Проверяет асинхронную запись поисковой аналитики (fire-and-forget, поллинг против нагрузки CI #1106).
 */
export async function assertSearchAnalyticsRecorded(ctx: {
  prisma: PrismaService;
  actor: SearchTestActor;
  word: string;
  run: (user: SearchTestActor, query: Record<string, unknown>) => Promise<SearchResponse>;
}): Promise<void> {
  const before = await ctx.prisma.searchQuery.count({ where: { actorId: ctx.actor.id } });
  await ctx.run(ctx.actor, { q: ctx.word });
  await vi.waitFor(
    async () => {
      const after = await ctx.prisma.searchQuery.count({ where: { actorId: ctx.actor.id } });
      expect(after).toBeGreaterThan(before);
    },
    { timeout: 5_000, interval: 50 },
  );
}
