import { Inject, Injectable } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import {
  ErrorCode,
  pressConfigSchema,
  pressEntryResultOf,
  pressEntryResultSchema,
  type AuthUser,
  type PressRoundView,
  type TransitionFormInput,
} from '@nodus/contracts';

import {
  TransactionRunner,
  type TransactionClient,
} from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import {
  WORKFLOW_PRESS_HOSTS,
  type PressCategory,
  type WorkflowPressHost,
  type WorkflowPressHosts,
} from '../../../core/ports/workflow-press-host.port.js';
import { WORKFLOW_ENGINE, type WorkflowEnginePort } from '../ports/workflow-engine.port.js';
import {
  WORKFLOW_PRESS_READER,
  type WorkflowPressReader,
} from '../ports/workflow-press-reader.port.js';
import {
  WORKFLOW_RECORD_WRITER,
  type WorkflowRecordWriter,
} from '../ports/workflow-record-writer.port.js';
import { parseForm } from '../workflow/transition-form.js';
import { PressRepository } from './press.repository.js';
import { PressRoundsService } from './press-rounds.service.js';
import { isBroadcastPress } from './press-sources.service.js';

/**
 * Сдача/отзыв отметки сбора (#434, #463). Одна транзакция и блокировка записи
 * категории: два «последних» нажатия сериализуются, кворум срабатывает ровно
 * один раз. Участник заполняет личные разделы окна кнопки (время, итог,
 * комментарий); личные эффекты (запись времени, проверка сообщений итога)
 * выполняет хост категории, итог — в press_entries. При кворуме движок
 * выполняет обычный переход с `pressCompletion`, а ввод закрывающего
 * становится итогом записи и блоком перехода в чате.
 */
@Injectable()
export class PressService {
  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly repo: PressRepository,
    private readonly rounds: PressRoundsService,
    @Inject(WORKFLOW_PRESS_HOSTS) private readonly hosts: WorkflowPressHosts,
    @Inject(WORKFLOW_RECORD_WRITER) private readonly records: WorkflowRecordWriter,
    @Inject(WORKFLOW_PRESS_READER) private readonly pressReader: WorkflowPressReader,
    private readonly moduleRef: ModuleRef,
  ) {}

  /** Движок — лениво (#463): движок → адаптеры → сбор → движок — цикл
   *  провайдеров, который `forwardRef` по символу не разрывает. */
  private get engine(): WorkflowEnginePort {
    return this.moduleRef.get<WorkflowEnginePort>(WORKFLOW_ENGINE, { strict: false });
  }

  submit(
    user: AuthUser,
    category: PressCategory,
    recordId: string,
    input: TransitionFormInput,
  ): Promise<PressRoundView | null> {
    return this.txRunner.runRetryable(async (tx) =>
      this.submitInTx(tx, user, category, recordId, input),
    );
  }

  withdraw(
    user: AuthUser,
    category: PressCategory,
    recordId: string,
  ): Promise<PressRoundView | null> {
    return this.txRunner.run(async (tx) => this.withdrawInTx(tx, user, category, recordId));
  }

  /** Последний раунд (открытый или завершённый) без проверки видимости записи:
   *  ответ нажавшему после кворума, когда запись ему уже не видна (#434). */
  latestView(
    viewerId: string,
    category: PressCategory,
    recordId: string,
  ): Promise<PressRoundView | null> {
    return this.txRunner.run((tx) =>
      this.rounds.viewLatestForRecord(category, recordId, viewerId, false, tx),
    );
  }

  private async submitInTx(
    tx: TransactionClient,
    user: AuthUser,
    category: PressCategory,
    recordId: string,
    input: TransitionFormInput,
  ): Promise<PressRoundView | null> {
    const host = this.hosts.get(category);
    // Единый порядок блокировок категории (#434, В6): у задачи проект →
    // задача. Иначе правка записи и сдача отметки дают deadlock 40P01.
    const record = await host.lockForPress(tx, recordId);
    const canManage = await host.canManage(tx, record, user);
    const round = await this.repo.findOpenRound(tx, category, recordId);
    if (!round || round.stageId !== record.stageId) {
      throw DomainException.notFound('Press round not found');
    }
    const entry = round.entries.find((item) => item.userId === user.id);
    if (!entry) throw DomainException.forbidden('Press is not allowed');
    if (entry.state === 'pressed') {
      // Идемпотентность повторного клика с новым ключом запроса.
      return this.rounds.viewForRecord(category, recordId, round.stageId, user.id, canManage, tx);
    }
    const config = pressConfigSchema.parse(round.config);
    if (entry.state !== 'waiting' && entry.state !== 'returned') {
      throw DomainException.forbidden('Press is not allowed');
    }
    if (config.order === 'sequential') {
      const first = round.entries
        .filter((item) => item.state === 'waiting' || item.state === 'returned')
        .sort((a, b) => a.order - b.order)[0];
      if (first?.userId !== user.id) throw DomainException.forbidden('Press is not your turn');
    }
    const form = parseForm(round.form);
    const check = this.pressReader.checkPressInput(form, input);
    if (check.missing.length > 0 || check.unexpected.length > 0) {
      throw new DomainException(
        ErrorCode.WORKFLOW_TRANSITION_FORM_INVALID,
        'Press form input is invalid',
        { transitionId: round.transitionId, ...check },
      );
    }

    // Личные эффекты сдачи — забота категории: задача пишет время участника
    // (с заменой прежней записи при пересдаче после `returned`, W3-16) и
    // проверяет закреплённые сообщения/вложения итога; письмо их не имеет.
    const effects = host.submitEffects
      ? await host.submitEffects(tx, record, user, input, form, entry.timeEntryId)
      : { timeEntryId: null, fileCount: null };
    let result = pressEntryResultOf(input);
    // Результат мог быть сохранён в карточке до нажатия кнопки: пустое окно
    // не должно затирать уже показанный результат (#965).
    if (
      !result.text &&
      result.messageIds.length === 0 &&
      result.attachmentIds.length === 0 &&
      entry.result
    ) {
      result = pressEntryResultSchema.parse(entry.result);
    }
    if (effects.fileCount !== null) result.fileCount = effects.fileCount;
    await this.repo.updateEntry(tx, entry.id, {
      state: 'pressed',
      pressedAt: new Date(),
      input,
      result,
      timeEntryId: effects.timeEntryId,
      returnReason: null,
    });
    await this.records.write(tx, {
      entityKind: category,
      entityId: recordId,
      transitionId: round.transitionId,
      stageId: round.stageId,
      actorId: user.id,
      recordKind: 'press',
      participantId: user.id,
      comment: result.text || input.comment || null,
      fields: this.recordFields(input),
      timeEntryId: effects.timeEntryId,
    });
    const pressed = round.entries.filter(
      (item) => item.state === 'pressed' || item.userId === user.id,
    ).length;
    const total = round.entries.filter((item) => item.state !== 'excluded').length;
    const broadcast = isBroadcastPress(config);
    await host.events.updated(tx, record, user.id, round, config);
    if (!broadcast) {
      await host.events.submitted(
        tx,
        record,
        user.id,
        round.transitionName,
        result,
        pressed,
        total,
      );
    }

    const required =
      config.quorum.kind === 'all'
        ? total
        : config.quorum.kind === 'any'
          ? 1
          : Math.min(config.quorum.count, total);
    if (pressed < required) {
      // В последовательном сборе (`sequential`) ход переходит к следующему
      // ожидающему участнику — отправляем ему адресное уведомление (#1416).
      if (config.order === 'sequential' && !broadcast) {
        const nextWaiting = [...round.entries]
          .sort((a, b) => a.order - b.order)
          .find(
            (item) =>
              item.userId !== user.id && (item.state === 'waiting' || item.state === 'returned'),
          );
        if (nextWaiting) {
          await host.events.started(tx, record, {
            transitionName: round.transitionName,
            participantIds: [nextWaiting.userId],
            broadcast: false,
            actorId: user.id,
          });
        }
      }
      return this.rounds.viewForRecord(category, recordId, round.stageId, user.id, canManage, tx);
    }

    // Кворум: раунд закрывается сразу. Если проверки кнопки не пройдут,
    // повторного сбора не будет — ответственный нажмёт обычной кнопкой
    // (решение владельца 16.11, В1).
    await this.repo.completeRound(tx, round.id, new Date());
    const closing: TransitionFormInput = {
      ...(input.result ? { result: input.result } : {}),
      ...(input.comment ? { comment: input.comment } : {}),
      ...(input.confirmActor ? { confirmActor: input.confirmActor } : {}),
    };
    // Savepoint: сбой проверок откатывает только эффекты движка, но не
    // отметку последнего участника и не закрытие раунда.
    await tx.$executeRawUnsafe('SAVEPOINT press_completion');
    try {
      await this.engine.execute(
        tx,
        recordId,
        category,
        user,
        { transitionId: round.transitionId },
        { pressCompletion: true, ...(Object.keys(closing).length > 0 ? { form: closing } : {}) },
      );
      await tx.$executeRawUnsafe('RELEASE SAVEPOINT press_completion');
    } catch (error) {
      // Не-доменную ошибку (например, deadlock 40P01) пробрасываем сразу до
      // ROLLBACK TO SAVEPOINT, иначе на аварийной tx она затрётся 25P02 (#1109).
      if (!(error instanceof DomainException)) throw error;
      await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT press_completion');
      await host.events.completionBlocked(
        tx,
        record,
        user.id,
        round,
        this.gateReasonsOf(error, host),
      );
    }
    return null;
  }

  /** Проекция ввода для журнала — общая форма `{поле: {откуда, куда}}`.
   *  Полный ввод отметки лежит в `press_entries.input` (#434, В7). */
  private recordFields(input: TransitionFormInput): Record<string, unknown> {
    return Object.fromEntries(
      Object.entries(input)
        .filter(([, value]) => value !== undefined)
        .map(([key, value]) => [key, { from: null, to: value }]),
    );
  }

  /** Причины отказа кнопки — человеческим текстом для уведомления. */
  private gateReasonsOf(error: unknown, host: WorkflowPressHost): string[] {
    if (!(error instanceof DomainException)) return [];
    const details = error.details?.reasons;
    if (!Array.isArray(details)) return [error.message];
    const labels = host.reasons.gateLabels;
    return details.map((reason) => {
      const kind =
        reason && typeof reason === 'object' && 'kind' in reason
          ? String((reason as { kind: unknown }).kind)
          : '';
      return labels[kind] ?? error.message;
    });
  }

  private async withdrawInTx(
    tx: TransactionClient,
    user: AuthUser,
    category: PressCategory,
    recordId: string,
  ): Promise<PressRoundView | null> {
    const host = this.hosts.get(category);
    const record = await host.lockForPress(tx, recordId);
    const canManage = await host.canManage(tx, record, user);
    const round = await this.repo.findOpenRound(tx, category, recordId);
    if (!round || round.stageId !== record.stageId) {
      throw DomainException.notFound('Press round not found');
    }
    const entry = round.entries.find((item) => item.userId === user.id);
    if (!entry) throw DomainException.forbidden('Press is not allowed');
    if (entry.state !== 'pressed') {
      return this.rounds.viewForRecord(category, recordId, round.stageId, user.id, canManage, tx);
    }
    await host.withdrawEffects?.(tx, record, user, { timeEntryId: entry.timeEntryId });
    await this.repo.updateEntry(tx, entry.id, {
      state: 'waiting',
      pressedAt: null,
      input: null,
      result: null,
      timeEntryId: null,
    });
    await this.records.write(tx, {
      entityKind: category,
      entityId: recordId,
      transitionId: round.transitionId,
      stageId: round.stageId,
      actorId: user.id,
      recordKind: 'withdraw',
      participantId: user.id,
    });
    const config = pressConfigSchema.parse(round.config);
    await host.events.updated(tx, record, user.id, round, config);
    return this.rounds.viewForRecord(category, recordId, round.stageId, user.id, canManage, tx);
  }
}
