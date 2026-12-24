import { Injectable } from '@nestjs/common';
import {
  CORRESPONDENCE_EVENTS,
  DIRECTORY_EVENTS,
  userDeactivatedPayloadSchema,
  WORKFLOW_EVENTS,
  workflowPublishedPayloadSchema,
  type DomainEvent,
  type DomainEventHandler,
  type UserDeactivatedPayload,
  type WorkflowPublishedPayload,
} from '@nodus/contracts';
import { z } from 'zod';

import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { LetterHoldersRepository } from '../letters/letter-holders.repository.js';
import { LetterHoldersService } from '../letters/letter-holders.service.js';

/** Пачка писем маршрута в одной транзакции (публикация/увольнение, #463). */
const PUBLISH_BATCH = 25;

/** Выполняет транзакцию через `runRetryable` (с фолбэком на `run` для unit-моков). */
function runTx<T>(
  txRunner: TransactionRunner,
  fn: Parameters<TransactionRunner['run']>[0],
): Promise<T> {
  return (
    typeof txRunner.runRetryable === 'function' ? txRunner.runRetryable(fn) : txRunner.run(fn)
  ) as Promise<T>;
}

/** Минимум события письма для проекции: id письма — у всех событий набора. */
const letterEventSchema = z.object({ letterId: z.uuid() });

/**
 * Пересчёт держателей «требует моего действия» по событиям письма (#463,
 * ADR-0026 п.2): стадия, реквизиты резолюции, участники, нажатие действия,
 * приём и удаление меняют ответ движка `awaiting` — проекция догоняет их
 * своей транзакцией. Идемпотентно: пересчёт на неизменном письме ничего не
 * пишет.
 */
@Injectable()
export class LetterHoldersRunner {
  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly holders: LetterHoldersService,
  ) {}

  async run(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const parsed = letterEventSchema.safeParse(event.payload);
    if (!parsed.success) return;
    const { letterId } = parsed.data;
    await runTx(this.txRunner, (tx) => this.holders.recompute(tx, letterId));
  }
}

/** Один класс на группу событий письма (#952): диспетчер читает `eventTypes`. */
@Injectable()
export class LetterHoldersHandler {
  static readonly eventTypes = [
    CORRESPONDENCE_EVENTS.LETTER_RECEIVED,
    CORRESPONDENCE_EVENTS.LETTER_REGISTERED,
    CORRESPONDENCE_EVENTS.LETTER_STAGE_CHANGED,
    CORRESPONDENCE_EVENTS.LETTER_UPDATED,
    CORRESPONDENCE_EVENTS.LETTER_PARTICIPANTS_CHANGED,
    CORRESPONDENCE_EVENTS.LETTER_ACTION_PRESSED,
    // Сбор отметок письма (#463): прогресс, старт, возврат и блокировка
    // кворума меняют «от кого ждут» — держатели догоняют тем же пересчётом.
    CORRESPONDENCE_EVENTS.LETTER_PRESS_UPDATED,
    CORRESPONDENCE_EVENTS.LETTER_PRESS_STARTED,
    CORRESPONDENCE_EVENTS.LETTER_PRESS_SUBMITTED,
    CORRESPONDENCE_EVENTS.LETTER_PRESS_RETURNED,
    CORRESPONDENCE_EVENTS.LETTER_PRESS_COMPLETION_BLOCKED,
    // Надгробие спама: строки держателей удалённого письма жить не должны.
    CORRESPONDENCE_EVENTS.LETTER_DELETED,
    // Отправка и закрытие без регистрации снимают держателей (#464, #465).
    CORRESPONDENCE_EVENTS.LETTER_SENT,
    CORRESPONDENCE_EVENTS.LETTER_CLOSED_UNREGISTERED,
  ] as const;

  constructor(private readonly runner: LetterHoldersRunner) {}

  handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    return this.runner.run(event);
  }
}

/**
 * Публикация маршрута письма (#463, ADR-0026 п.2): правка кнопок и условий
 * меняет держателей у ВСЕХ живых писем маршрута, а не только у изменившихся.
 * Перебор пачками по 100 (keyset по id), своя транзакция на пачку — фон
 * публикации не держит одну длинную транзакцию. Повтор публикации идемпотентен.
 */
@Injectable()
export class LetterHoldersPublishedHandler implements DomainEventHandler<WorkflowPublishedPayload> {
  static readonly eventType = WORKFLOW_EVENTS.PUBLISHED;

  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly letters: LetterHoldersRepository,
    private readonly holders: LetterHoldersService,
  ) {}

  async handle(event: DomainEvent<WorkflowPublishedPayload>): Promise<void> {
    const parsed = workflowPublishedPayloadSchema.safeParse(event.payload);
    // Чужая категория (задачи) — проекция писем не участвует.
    if (!parsed.success || parsed.data.category !== 'letter') return;
    const { workflowId } = parsed.data;
    let afterId: string | null = null;
    for (;;) {
      const batch = await this.letters.liveByWorkflowPage(workflowId, afterId, PUBLISH_BATCH);
      if (batch.length === 0) return;
      await runTx(this.txRunner, async (tx) => {
        for (const row of batch) await this.holders.recompute(tx, row.id);
      });
      afterId = batch[batch.length - 1]!.id;
      if (batch.length < PUBLISH_BATCH) return;
    }
  }
}

/**
 * Деактивация (увольнение) сотрудника (#465): пересчитываем держателей всех
 * писем, где он числился ожидающим действие, чтобы не оставалось мёртвых
 * строк в `letter_action_holders`.
 */
@Injectable()
export class LetterHoldersUserDeactivatedHandler implements DomainEventHandler<UserDeactivatedPayload> {
  static readonly eventType = DIRECTORY_EVENTS.USER_DEACTIVATED;

  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly letters: LetterHoldersRepository,
    private readonly holders: LetterHoldersService,
  ) {}

  async handle(event: DomainEvent<UserDeactivatedPayload>): Promise<void> {
    const parsed = userDeactivatedPayloadSchema.safeParse(event.payload);
    if (!parsed.success) return;
    const rawLetterIds = await this.letters.letterIdsByUser(parsed.data.userId);
    if (rawLetterIds.length === 0) return;
    // Дедуплицируем и сортируем ID для deadlock-free захвата FOR UPDATE в пачках.
    const letterIds = [...new Set(rawLetterIds)].sort();
    for (let i = 0; i < letterIds.length; i += PUBLISH_BATCH) {
      const slice = letterIds.slice(i, i + PUBLISH_BATCH);
      await runTx(this.txRunner, async (tx) => {
        for (const letterId of slice) await this.holders.recompute(tx, letterId);
      });
    }
  }
}
