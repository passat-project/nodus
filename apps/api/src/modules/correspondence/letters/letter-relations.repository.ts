import { Injectable } from '@nestjs/common';

import { Prisma } from '../../../generated/prisma/client.js';
import { PrismaService } from '../../../core/database/prisma.service.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';

/** Связь письма с письмом (#461, Р1): вид и вторая сторона. */
export interface LetterRelationLink {
  letterId: string;
  relatedLetterId: string;
  kind: string;
}

/**
 * Связи писем (#461, Р1/Р1а; таблица `letter_relations`): единственная точка
 * доступа модуля к строкам связей — блокировка пары писем, поиск/вставка/
 * замена/снятие, родители и дети для дерева и проверки циклов. Связи живут
 * в транзакциях вызывающего сервиса (patterns.md).
 */
@Injectable()
export class LetterRelationsRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Транзакционный advisory-лок на граф связей писем: сериализует добавление/замену
   *  связей с непересекающимися парами писем, исключая write-skew циклы. */
  async lockRelationGraph(tx: TransactionClient): Promise<void> {
    await tx.$executeRaw(
      Prisma.sql`SELECT pg_advisory_xact_lock(hashtext('nodus:correspondence:relations'))`,
    );
  }

  /** Проверка достижимости `targetId` от `from` по родительским связям через
   *  рекурсивный CTE с `UNION` (дедупликация вершин O(V+E), гарантированная терминация). */
  async reaches(tx: TransactionClient, from: string, targetId: string): Promise<boolean> {
    if (from === targetId) return true;
    const rows = await tx.$queryRaw<{ hit: number }[]>(Prisma.sql`
      WITH RECURSIVE walk(id) AS (
        SELECT r.related_letter_id
        FROM letter_relations r
        WHERE r.letter_id = ${from}::uuid
        UNION
        SELECT r.related_letter_id
        FROM letter_relations r
        JOIN walk w ON r.letter_id = w.id
      )
      SELECT 1 AS hit FROM walk WHERE id = ${targetId}::uuid LIMIT 1
    `);
    return rows.length > 0;
  }

  /** Блокировка обеих строк письма на транзакцию связи: порядок по id —
   *  deadlock-free (встречные связи A→B и B→A сериализуются). */
  async lockLetters(tx: TransactionClient, ids: readonly string[]): Promise<void> {
    const unique = [...new Set(ids)].sort();
    if (unique.length === 0) return;
    const list = Prisma.join(unique.map((id) => Prisma.sql`${id}::uuid`));
    await tx.$queryRaw(
      Prisma.sql`SELECT id FROM letters WHERE id IN (${list}) ORDER BY id FOR UPDATE`,
    );
  }

  /** Зарегистрированные не-аннулированные письма-ответы на это письмо (#463/#464,
   *  проверка «есть зарегистрированный ответ» и отметка во входящем): аннулированное
   *  исходящее (`stageOutcome = 'cancelled'`) ответом больше не считается. */
  async registeredReplyIds(letterId: string, tx?: TransactionClient): Promise<string[]> {
    const rows = await (tx ?? this.prisma).letterRelation.findMany({
      where: {
        relatedLetterId: letterId,
        kind: 'reply_to',
        letter: {
          regNumber: { not: null },
          deletedAt: null,
          OR: [{ stageOutcome: null }, { stageOutcome: { not: 'cancelled' } }],
        },
      },
      select: { letterId: true },
      orderBy: { createdAt: 'asc' },
    });
    return rows.map((row) => row.letterId);
  }

  /** Зарегистрированные не-аннулированные ответы на набор писем (#464/#465):
   *  один батч-запрос для отметки «Ответ: Исх-…» в карточке и колонке журнала. */
  async registeredRepliesOf(
    letterIds: readonly string[],
  ): Promise<Map<string, { id: string; regNumber: string | null; subject: string | null }[]>> {
    if (letterIds.length === 0) return new Map();
    const rows = await this.prisma.letterRelation.findMany({
      where: {
        relatedLetterId: { in: [...letterIds] },
        kind: 'reply_to',
        letter: {
          regNumber: { not: null },
          deletedAt: null,
          OR: [{ stageOutcome: null }, { stageOutcome: { not: 'cancelled' } }],
        },
      },
      select: {
        relatedLetterId: true,
        letter: { select: { id: true, regNumber: true, subject: true } },
      },
      orderBy: { createdAt: 'asc' },
    });
    const out = new Map<
      string,
      { id: string; regNumber: string | null; subject: string | null }[]
    >();
    for (const row of rows) {
      const list = out.get(row.relatedLetterId) ?? [];
      list.push(row.letter);
      out.set(row.relatedLetterId, list);
    }
    return out;
  }

  /** Связь письма заданного вида (в транзакции — после блокировки). */
  relationOf(
    tx: TransactionClient,
    letterId: string,
    kind: 'reply_to' | 'nested_in',
  ): Promise<{ id: string; relatedLetterId: string } | null> {
    return tx.letterRelation.findFirst({
      where: { letterId, kind },
      select: { id: true, relatedLetterId: true },
    });
  }

  /** Связь по id в пределах письма (снятие): чужая строка не находится. */
  relationById(
    tx: TransactionClient,
    letterId: string,
    relationId: string,
  ): Promise<{ id: string; relatedLetterId: string; kind: string } | null> {
    return tx.letterRelation.findFirst({
      where: { id: relationId, letterId },
      select: { id: true, relatedLetterId: true, kind: true },
    });
  }

  async linkRelation(
    tx: TransactionClient,
    data: {
      letterId: string;
      relatedLetterId: string;
      kind: 'reply_to' | 'nested_in';
      source: 'auto' | 'manual';
    },
  ): Promise<void> {
    await tx.letterRelation.create({ data });
  }

  /** Замена цели существующей связи (Р1а): строка та же, история — replaced. */
  async replaceRelation(
    tx: TransactionClient,
    relationId: string,
    relatedLetterId: string,
  ): Promise<void> {
    await tx.letterRelation.update({
      where: { id: relationId },
      data: { relatedLetterId, source: 'manual' },
    });
  }

  async unlinkRelation(tx: TransactionClient, relationId: string): Promise<void> {
    await tx.letterRelation.delete({ where: { id: relationId } });
  }

  /** Родители писем по обоим видам (подъём дерева и проверка циклов). */
  async parentLinks(
    letterIds: readonly string[],
    tx?: TransactionClient,
  ): Promise<LetterRelationLink[]> {
    if (letterIds.length === 0) return [];
    return (tx ?? this.prisma).letterRelation.findMany({
      where: { letterId: { in: [...letterIds] } },
      select: { letterId: true, relatedLetterId: true, kind: true },
    });
  }

  /** Дети писем по обоим видам (DFS дерева): связь + письмо-ребёнок. */
  async childLinks(letterIds: readonly string[]): Promise<
    {
      id: string;
      letterId: string;
      relatedLetterId: string;
      kind: string;
    }[]
  > {
    if (letterIds.length === 0) return [];
    return this.prisma.letterRelation.findMany({
      where: { relatedLetterId: { in: [...letterIds] } },
      select: { id: true, letterId: true, relatedLetterId: true, kind: true },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
  }
}
