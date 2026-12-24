import { Injectable } from '@nestjs/common';

import { PrismaService } from '../../../core/database/prisma.service.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';

/**
 * Держатели «требует моего действия» у писем (#463, ADR-0026 п.2): проекция
 * движка «Процессы» — от кого сейчас ждут кнопку. Живёт отдельно от
 * `LettersRepository` (лист целей того закрыт: письма, вложения, участники,
 * просмотры); таблица `letter_action_holders` — своя ответственность
 * «проекция ожидающих действий», её читают журнал и счётчик (#465).
 */
@Injectable()
export class LetterHoldersRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Замена набора держателей письма (идемпотентно, #463): дифф к текущему —
   *  лишние строки удаляются, недостающие вставляются, дубли входа
   *  схлопываются; набор не изменился — запросов на запись нет. Возвращает
   *  изменения (событие проекции не эмитится: журнал читает таблицу сам). */
  async replaceHolders(
    tx: TransactionClient,
    letterId: string,
    userIds: readonly string[],
  ): Promise<{ added: string[]; removed: string[] }> {
    const desired = [...new Set(userIds)];
    const desiredSet = new Set(desired);
    const existing = await tx.letterActionHolder.findMany({
      where: { letterId },
      select: { userId: true },
    });
    const current = new Set(existing.map((row) => row.userId));
    const removed = [...current].filter((userId) => !desiredSet.has(userId));
    const added = desired.filter((userId) => !current.has(userId));
    if (removed.length > 0) {
      await tx.letterActionHolder.deleteMany({
        where: { letterId, userId: { in: removed } },
      });
    }
    if (added.length > 0) {
      await tx.letterActionHolder.createMany({
        data: added.map((userId) => ({ letterId, userId })),
        skipDuplicates: true,
      });
    }
    return { added, removed };
  }

  /** Держатели пачкой по письмам: карточка (одно письмо) и журнал (#465) —
   *  без N+1. Письма без держателей в карту не попадают. `tx` — чтение в
   *  транзакции вызывающего (пересчёт читает тот же набор, что коммит). */
  async holdersOf(
    letterIds: readonly string[],
    tx?: TransactionClient,
  ): Promise<Map<string, string[]>> {
    const holders = new Map<string, string[]>();
    if (letterIds.length === 0) return holders;
    const rows = await (tx ?? this.prisma).letterActionHolder.findMany({
      where: { letterId: { in: [...letterIds] } },
      orderBy: [{ createdAt: 'asc' }, { userId: 'asc' }],
      select: { letterId: true, userId: true },
    });
    for (const row of rows) {
      const list = holders.get(row.letterId);
      if (list) list.push(row.userId);
      else holders.set(row.letterId, [row.userId]);
    }
    return holders;
  }

  /** Какие из переданных писем сейчас ждут действия указанного сотрудника (#465). */
  async heldLetterIds(userId: string, letterIds: readonly string[]): Promise<Set<string>> {
    if (letterIds.length === 0) return new Set();
    const rows = await this.prisma.letterActionHolder.findMany({
      where: { userId, letterId: { in: [...letterIds] } },
      select: { letterId: true },
    });
    return new Set(rows.map((row) => row.letterId));
  }

  /** Письма, где сотрудник сейчас числится держателем действия (#465: пересчёт при увольнении).
   *  Сортировка по `letterId ASC` задаёт детерминированный порядок FOR UPDATE в пачках. */
  async letterIdsByUser(userId: string): Promise<string[]> {
    const rows = await this.prisma.letterActionHolder.findMany({
      where: { userId },
      orderBy: { letterId: 'asc' },
      select: { letterId: true },
    });
    return rows.map((row) => row.letterId);
  }

  /** Пачка живых писем маршрута для фонового пересчёта после публикации
   *  (keyset по id, как `byStagePage` у стадии): надгробия спама держателей
   *  не имеют и в перебор не входят. */
  liveByWorkflowPage(
    workflowId: string,
    afterId: string | null,
    limit: number,
  ): Promise<{ id: string }[]> {
    return this.prisma.letter.findMany({
      where: { workflowId, deletedAt: null, ...(afterId ? { id: { gt: afterId } } : {}) },
      orderBy: { id: 'asc' },
      take: limit,
      select: { id: true },
    });
  }
}
