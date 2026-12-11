import { Injectable } from '@nestjs/common';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { keyBetween, safeKeyBetween } from '../../../core/lib/fractional-index.js';

/**
 * Пункты чек-листа (`task_checklist_items`): порядок — fractional-index
 * `sort_order`; счётчики checklistDone/Total денормализуются в строку задачи
 * в той же tx (гейт checklist_complete и карточки досок).
 */
@Injectable()
export class ChecklistRepository {
  /** Стартовый чек-лист новой задачи (порядок — как в запросе). */
  async createInitial(tx: TransactionClient, taskId: string, texts: string[]): Promise<void> {
    let prev: string | null = null;
    const data = texts.map((text) => {
      prev = keyBetween(prev, null);
      return { taskId, text, sortOrder: prev };
    });
    if (data.length > 0) await tx.taskChecklistItem.createMany({ data });
  }

  /** Блокирует строку задачи `FOR UPDATE` на время транзакции чек-листа (#1448):
   *  сериализует генерацию `sortOrder` и пересчёт `checklistDone`/`checklistTotal`,
   *  исключая потерю галочек в `READ COMMITTED` и гонку дублей ключей. */
  async lockTask(tx: TransactionClient, taskId: string): Promise<void> {
    await tx.$queryRaw`SELECT id FROM tasks WHERE id = ${taskId}::uuid FOR UPDATE`;
  }

  /** Новый пункт — в конец списка (вызывается под `lockTask`). */
  async append(tx: TransactionClient, taskId: string, text: string) {
    const last = await tx.taskChecklistItem.findFirst({
      where: { taskId },
      orderBy: [{ sortOrder: 'desc' }, { id: 'desc' }],
    });
    return tx.taskChecklistItem.create({
      data: { taskId, text, sortOrder: safeKeyBetween(last?.sortOrder ?? null, null) },
    });
  }

  findInTask(tx: TransactionClient, taskId: string, itemId: string) {
    return tx.taskChecklistItem.findFirst({ where: { id: itemId, taskId } });
  }

  update(
    tx: TransactionClient,
    itemId: string,
    patch: {
      text?: string;
      sortOrder?: string;
      done?: boolean;
      doneBy?: string | null;
      doneAt?: Date | null;
    },
  ) {
    return tx.taskChecklistItem.update({ where: { id: itemId }, data: patch });
  }

  /** Удалить пункт этой задачи; число удалённых строк (0 — чужой/нет). */
  async removeFromTask(tx: TransactionClient, taskId: string, itemId: string): Promise<number> {
    const { count } = await tx.taskChecklistItem.deleteMany({ where: { id: itemId, taskId } });
    return count;
  }

  /** Ключ для позиции index (без самого пункта; защищён от дублей и битых ключей #1448). */
  async keyAt(tx: TransactionClient, taskId: string, itemId: string, index: number) {
    const near = await tx.taskChecklistItem.findMany({
      where: { taskId, id: { not: itemId } },
      orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
      skip: Math.max(index - 1, 0),
      take: index === 0 ? 1 : 2,
      select: { sortOrder: true },
    });
    if (index === 0) {
      return safeKeyBetween(null, near[0]?.sortOrder ?? null);
    }
    const before = near[0]?.sortOrder ?? null;
    let after = near[1]?.sortOrder ?? null;
    if (before !== null && after !== null && before >= after) {
      const next = await tx.taskChecklistItem.findFirst({
        where: { taskId, id: { not: itemId }, sortOrder: { gt: before } },
        orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
        select: { sortOrder: true },
      });
      after = next?.sortOrder ?? null;
    }
    return safeKeyBetween(before, after);
  }

  /** Пересчёт checklistDone/Total задачи под `FOR UPDATE` строки задачи (#1448). */
  async recount(tx: TransactionClient, taskId: string): Promise<{ total: number; done: number }> {
    await this.lockTask(tx, taskId);
    const [total, done] = await Promise.all([
      tx.taskChecklistItem.count({ where: { taskId } }),
      tx.taskChecklistItem.count({ where: { taskId, done: true } }),
    ]);
    await tx.task.update({
      where: { id: taskId },
      data: { checklistTotal: total, checklistDone: done },
    });
    return { total, done };
  }
}
