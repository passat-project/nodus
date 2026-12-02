import { Inject, Injectable, Logger } from '@nestjs/common';
import { pressConfigSchema, type PressRoundView } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import {
  USER_PROFILE_READER,
  type UserProfileReader,
} from '../../../core/ports/user-profile.port.js';
import {
  WORKFLOW_PRESS_HOSTS,
  type PressCategory,
  type WorkflowPressHosts,
} from '../../../core/ports/workflow-press-host.port.js';
import {
  WORKFLOW_PRESS_READER,
  type WorkflowPressReader,
} from '../ports/workflow-press-reader.port.js';
import { PressRepository } from './press.repository.js';
import { PressSourcesService, isBroadcastPress } from './press-sources.service.js';
import { pressRoundViewOf } from './press-view.js';
import type { PressStageState } from './workflow-press.port.js';

/**
 * Жизненный цикл раунда сбора (#434, #463): старт при входе записи в стадию
 * с коллективной кнопкой, снимок источников и окна, чтение для карточки.
 * Один открытый раунд на запись (partial unique); смена стадии/кнопки
 * закрывает прежний раунд. «Приостановлена/Отложена» прогресс НЕ сбрасывает:
 * раунд переживает паузу и продолжается после «Продолжить» (решение владельца
 * 11.11.2026). Завершённый раунд остаётся читаемым (аналитика/CSV).
 *
 * Категорию записи движок не знает: блокировку, состав источников, видимость
 * и события отдаёт хост `WorkflowPressHost` (задачи, письма).
 */
@Injectable()
export class PressRoundsService {
  private readonly logger = new Logger(PressRoundsService.name);

  constructor(
    private readonly repo: PressRepository,
    private readonly sources: PressSourcesService,
    @Inject(WORKFLOW_PRESS_HOSTS) private readonly hosts: WorkflowPressHosts,
    @Inject(WORKFLOW_PRESS_READER) private readonly pressReader: WorkflowPressReader,
    @Inject(USER_PROFILE_READER) private readonly users: UserProfileReader,
  ) {}

  /** Вызывается в транзакции создания записи и смены стадии. `notify` — только
   *  для путей-мутаций: ленивый старт при чтении карточки уведомлений не шлёт.
   *  Строка записи блокируется, стадия берётся из свежего чтения: два
   *  параллельных открытия карточки не создают раунд дважды, а смена стадии
   *  между чтением и стартом не оставляет раунд в старом статусе.
   *  «Все сотрудники» считается broadcast-раундом: событие не эмитится, чтобы
   *  не рассылать уведомления по всему штату (анти-спам #434). */
  async ensureForStage(
    tx: TransactionClient,
    category: PressCategory,
    recordId: string,
    options: {
      notify?: boolean;
      actorId?: string | null;
      /** Возврат в статус с коллективной кнопкой (#434, В2): кого вернуть;
       *  остальные сохраняют отметки прошлого цикла. */
      returnUserIds?: readonly string[];
    } = {},
  ): Promise<PressStageState> {
    const host = this.hosts.get(category);
    const record = await host.lockForPress(tx, recordId);
    const stageId = record.stageId;
    const open = await this.repo.findOpenRound(tx, category, recordId);
    // Пауза прогресс сохраняет: раунд остаётся открытым, по «Продолжить»
    // карточка вернётся к тем же отметкам (решение владельца 11.11.2026).
    if (record.systemState === 'paused') {
      return { transitionId: null, roundStarted: open !== null, emptySources: false };
    }
    const transitions = (
      await this.pressReader.pressTransitionsForStage(record.workflowId, stageId, tx)
    ).sort((a, b) => a.sortOrder - b.sortOrder);
    const transition = transitions[0];
    if (!transition) {
      await this.repo.cancelOpenRound(tx, category, recordId, new Date());
      return { transitionId: null, roundStarted: false, emptySources: false };
    }
    if (transitions.length > 1) {
      // Один раунд на запись (контракт карточки); публикация обязана не
      // допускать две коллективные кнопки в стадии — до неё берём первую.
      this.logger.warn(
        `В стадии ${stageId} несколько коллективных кнопок — взят «${transition.name}»`,
      );
    }
    if (open) {
      if (open.stageId === stageId && open.transitionId === transition.id) {
        return { transitionId: transition.id, roundStarted: true, emptySources: false };
      }
      await this.repo.cancelOpenRound(tx, category, recordId, new Date());
    }
    const sourceEntries = await this.sources.resolve(tx, category, recordId, transition.press);
    const previous = options.returnUserIds?.length
      ? await this.repo.findLatestCompletedRound(tx, category, recordId)
      : null;
    // Возврат в тот же статус после полного сбора: выбранные снова видят
    // кнопку, остальные сохраняют отметки прошлого цикла (В2, 16.11).
    const seeded =
      previous &&
      previous.stageId === stageId &&
      previous.transitionId === transition.id &&
      previous.entries.length > 0
        ? previous.entries.map((entry) => {
            const selected = options.returnUserIds!.includes(entry.userId);
            if (entry.state === 'excluded') {
              return {
                userId: entry.userId,
                order: entry.order,
                state: 'excluded',
                returnReason: entry.returnReason ?? host.reasons.excluded,
              };
            }
            // Выбранный начинает заново; невыбранный сохраняет отметку только
            // если реально сдавал. Остальные снова ждут — иначе «сдал» без
            // нажатия закрыл бы кворум нового цикла (security-аудит #707).
            if (selected) {
              return {
                userId: entry.userId,
                order: entry.order,
                state: 'returned',
                input: null,
                result: null,
                timeEntryId: null,
                returnReason: host.reasons.returned,
              };
            }
            if (entry.state === 'pressed') {
              return {
                userId: entry.userId,
                order: entry.order,
                state: 'pressed',
                pressedAt: entry.pressedAt,
                input: entry.input,
                result: entry.result,
                timeEntryId: entry.timeEntryId,
              };
            }
            // Невыбранный и не сдававший в прошлом цикле не должен снова
            // видеть кнопку: он вне нового состава (В2, «только выбранные»).
            return {
              userId: entry.userId,
              order: entry.order,
              state: 'excluded',
              returnReason: host.reasons.excluded,
              input: null,
              result: null,
            };
          })
        : null;
    const entries =
      seeded ??
      sourceEntries.map((entry) => ({ ...entry, state: 'waiting' as string, input: null }));
    if (entries.length === 0) {
      this.logger.warn(`Источники сбора «${transition.name}» не дали участников — раунд не создан`);
      return { transitionId: transition.id, roundStarted: false, emptySources: true };
    }
    await this.repo.createRound(tx, {
      entityKind: category,
      entityId: recordId,
      stageId,
      transitionId: transition.id,
      transitionName: transition.name,
      cycle: await this.repo.nextCycle(tx, category, recordId),
      config: transition.press,
      form: transition.form,
      entries,
    });
    const broadcast = isBroadcastPress(transition.press);
    const notifyIds = seeded
      ? seeded.filter((entry) => entry.state === 'returned').map((entry) => entry.userId)
      : entries.map((entry) => entry.userId);
    if (options.notify && !broadcast && notifyIds.length > 0) {
      await host.events.started(tx, record, {
        transitionName: transition.name,
        participantIds: notifyIds,
        broadcast,
        actorId: options.actorId ?? null,
      });
    }
    return { transitionId: transition.id, roundStarted: true, emptySources: false };
  }

  /** Запись удалена: открытый раунд закрывается, чтобы не держать публикацию
   *  маршрута и не оставлять «вечный» сбор (#434). */
  async cancelForRecord(
    tx: TransactionClient,
    category: PressCategory,
    recordId: string,
  ): Promise<void> {
    await this.repo.cancelOpenRound(tx, category, recordId, new Date());
  }

  /** Снятие участника при открытом раунде запрещено (#434, security): иначе
   *  снятый сохраняет доступ через `pressTaskIds`, может закрыть запись и
   *  одновременно блокирует кворум «все». Состав раунда — снимок на старте;
   *  сначала завершают сбор. */
  async assertCanRemove(
    tx: TransactionClient,
    category: PressCategory,
    recordId: string,
    userIds: readonly string[],
  ): Promise<void> {
    if (userIds.length === 0) return;
    const round = await this.repo.findOpenRound(tx, category, recordId);
    if (!round) return;
    const wanted = new Set(userIds);
    const blocked = round.entries
      .filter((entry) => wanted.has(entry.userId) && entry.state !== 'excluded')
      .map((entry) => entry.userId);
    if (blocked.length > 0) {
      throw DomainException.conflict('Press round is open for these participants', {
        userIds: blocked,
      });
    }
  }

  /** Добавленный участник входит в открытый раунд отметкой «ждём» (#434):
   *  источник раунда решается заново, но только для этого человека. */
  async syncAdded(
    tx: TransactionClient,
    category: PressCategory,
    recordId: string,
    userId: string,
  ): Promise<void> {
    const round = await this.repo.findOpenRound(tx, category, recordId);
    if (!round) return;
    const existing = round.entries.find((entry) => entry.userId === userId);
    if (existing) {
      if (existing.state === 'excluded') {
        await this.repo.updateEntry(tx, existing.id, { state: 'waiting', returnReason: null });
      }
      return;
    }
    const config = pressConfigSchema.parse(round.config);
    const resolved = await this.sources.resolve(tx, category, recordId, config);
    if (!resolved.some((entry) => entry.userId === userId)) return;
    const order = Math.max(-1, ...round.entries.map((entry) => entry.order)) + 1;
    await this.repo.addEntry(tx, round.id, userId, order);
  }

  /** Есть ли открытый раунд (#434): false — источники пусты или запись
   *  вышла из стадии; движок разрешает обычный переход как fallback. */
  async hasOpenRound(
    tx: TransactionClient,
    category: PressCategory,
    recordId: string,
  ): Promise<boolean> {
    const round = await this.repo.findOpenRoundId(tx, category, recordId);
    return round !== null;
  }

  /** Участвует ли актор в открытом раунде текущей записи (#464): состояния
   *  `waiting | pressed | returned` (исключённый/отозвавший — нет). */
  async isParticipantInOpenRound(
    tx: TransactionClient,
    category: PressCategory,
    recordId: string,
    actorId: string,
  ): Promise<boolean> {
    const round = await this.repo.findOpenRound(tx, category, recordId);
    if (!round) return false;
    return round.entries.some(
      (entry) =>
        entry.userId === actorId &&
        (entry.state === 'waiting' || entry.state === 'pressed' || entry.state === 'returned'),
    );
  }

  /** Коллективная кнопка, которую актор вправе нажать сейчас (для движка):
   *  участвует, ждёт/возвращён и его очередь по порядку. */
  async submittableTransitionIds(
    tx: TransactionClient,
    category: PressCategory,
    recordId: string,
    actorId: string,
  ): Promise<Set<string>> {
    const round = await this.repo.findOpenRound(tx, category, recordId);
    if (!round) return new Set();
    const config = pressConfigSchema.parse(round.config);
    const entry = round.entries.find((item) => item.userId === actorId);
    if (!entry || (entry.state !== 'waiting' && entry.state !== 'returned')) return new Set();
    if (config.order === 'sequential') {
      const firstWaiting = round.entries
        .filter((item) => item.state === 'waiting' || item.state === 'returned')
        .sort((a, b) => a.order - b.order)[0];
      if (firstWaiting?.userId !== actorId) return new Set();
    }
    return new Set([round.transitionId]);
  }

  /** Раунд текущей стадии для карточки; после кворума — последний завершённый
   *  (read-only: аналитика/CSV остаются доступны, решение владельца 4A). */
  async viewForRecord(
    category: PressCategory,
    recordId: string,
    stageId: string,
    viewerId: string,
    canManage = false,
    tx?: TransactionClient,
  ): Promise<PressRoundView | null> {
    const open = await this.repo.findOpenRound(tx, category, recordId);
    if (open) {
      if (open.stageId !== stageId) return null;
      return this.viewOf(open, viewerId, canManage, tx);
    }
    const latest = await this.repo.findLatestCompletedRound(tx, category, recordId);
    if (!latest) return null;
    return this.viewOf(latest, viewerId, canManage, tx);
  }

  /** Последний раунд без привязки к стадии — для ответа нажавшему, который
   *  после кворума потерял видимость записи (#434, решение 2). */
  async viewLatestForRecord(
    category: PressCategory,
    recordId: string,
    viewerId: string,
    canManage = false,
    tx?: TransactionClient,
  ): Promise<PressRoundView | null> {
    // Только раунд СВОЕЙ отметки: иначе внешний нажавший получает чужой
    // раунд следующей стадии (состав/результаты) — security-аудит #434.
    const round = await this.repo.findLatestRoundForUser(tx, category, recordId, viewerId);
    if (!round) return null;
    return this.viewOf(round, viewerId, canManage, tx);
  }

  private async viewOf(
    round: NonNullable<Awaited<ReturnType<PressRepository['findOpenRound']>>>,
    viewerId: string,
    canManage: boolean,
    tx?: TransactionClient,
  ): Promise<PressRoundView> {
    const refs = await this.users.findRefs(
      [...new Set(round.entries.map((entry) => entry.userId))],
      tx,
    );
    const names = new Map(refs.map((ref) => [ref.id, ref.displayName]));
    return pressRoundViewOf(round, viewerId, (userId) => names.get(userId) ?? '—', canManage);
  }
}
