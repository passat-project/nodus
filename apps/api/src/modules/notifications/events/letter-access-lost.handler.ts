import { Inject, Injectable } from '@nestjs/common';
import {
  CORRESPONDENCE_EVENTS,
  DIRECTORY_EVENTS,
  type DomainEvent,
  type DomainEventHandler,
  type LetterParticipantsChangedPayload,
  type LetterStageChangedPayload,
  type LetterUpdatedPayload,
  type RoleAccessChangedPayload,
} from '@nodus/contracts';

import { FeatureFlagService } from '../../../core/feature-flags/feature-flag.service.js';
import {
  ROLE_MEMBERSHIP_READER,
  type RoleMembershipReader,
} from '../../../core/ports/role-membership.port.js';
import {
  LETTER_VISIBILITY_READER,
  type LetterVisibilityReader,
  type LetterVisibilityViewer,
} from '../../correspondence/ports/letter-visibility.port.js';
import { NotificationsAccessRepository } from '../notifications-access.repository.js';
import { NotificationsService } from '../notifications.service.js';

/** Только UUID-поля ролей письма, изменение которых способно лишить прежнего участника доступа. */
const LETTER_ROSTER_FIELDS = new Set(['addresseeId', 'executorId', 'resolverId', 'signedById']);

/** Размер параллельного батча проверок прав пользователей. */
const VISIBILITY_CHECK_BATCH = 20;

/** Регулярка UUID: защищает SQL-запросы прав от пустых строк и невалидных идентификаторов (#2039). */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Проверяет, что значение — непустая строка формата UUID. */
function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_RE.test(value);
}

/**
 * Очистка уведомлений `source_type = 'letter'` при потере доступа к письму:
 * включение режима конфиденциальности, смена ролевых полей, возврат исходящего
 * в черновик, снятие участников и отзыв ролевых прав (канцелярия / конфиденциальность).
 */
@Injectable()
export class LetterAccessLostWriter {
  constructor(
    private readonly service: NotificationsService,
    private readonly accessRepo: NotificationsAccessRepository,
    private readonly featureFlags: FeatureFlagService,
    @Inject(LETTER_VISIBILITY_READER) private readonly letterVisibility: LetterVisibilityReader,
    @Inject(ROLE_MEMBERSHIP_READER) private readonly roleMembership: RoleMembershipReader,
  ) {}

  /** Очистка при обновлении карточки письма (конфиденциальность или смена ролевых UUID-полей). */
  async handleLetterUpdated(event: DomainEvent<LetterUpdatedPayload>): Promise<void> {
    const { letterId, changes, confidential } = event.payload;
    if (!isUuid(letterId)) return;
    // `changes` может хранить строковое представление `'true'` (из `LettersMutationService`).
    const turnedConfidential =
      confidential === true ||
      changes.some(
        (change) => change.field === 'confidential' && (change.to === true || change.to === 'true'),
      );
    const rosterChanged = changes.some((change) => LETTER_ROSTER_FIELDS.has(change.field));
    if (!turnedConfidential && !rosterChanged) return;
    if (!(await this.featureFlags.isEnabled('notifications'))) return;

    let candidates: string[];
    if (turnedConfidential) {
      candidates = (await this.accessRepo.findUserIdsBySource('letter', letterId)).filter(isUuid);
    } else {
      const removedFromChanges = changes
        .filter((change) => LETTER_ROSTER_FIELDS.has(change.field) && isUuid(change.from))
        .map((change) => change.from as string);
      candidates = [...new Set(removedFromChanges)];
    }
    if (candidates.length === 0) return;

    const lost = await this.filterLostUsersForLetter(letterId, candidates);
    if (lost.length > 0) {
      await this.service.purgeBySourceForUsers('letter', letterId, lost);
    }
  }

  /** Очистка при возврате исходящего письма в черновик (`active → backlog`). */
  async handleStageChanged(event: DomainEvent<LetterStageChangedPayload>): Promise<void> {
    const { letterId, fromState, toState } = event.payload;
    if (!isUuid(letterId) || fromState === 'backlog' || toState !== 'backlog') return;
    if (!(await this.featureFlags.isEnabled('notifications'))) return;

    const candidates = (await this.accessRepo.findUserIdsBySource('letter', letterId)).filter(
      isUuid,
    );
    if (candidates.length === 0) return;

    const lost = await this.filterLostUsersForLetter(letterId, candidates);
    if (lost.length > 0) {
      await this.service.purgeBySourceForUsers('letter', letterId, lost);
    }
  }

  /** Очистка при исключении участника из письма (любой роли). */
  async handleParticipantsChanged(
    event: DomainEvent<LetterParticipantsChangedPayload>,
  ): Promise<void> {
    const { letterId, removed } = event.payload;
    if (!isUuid(letterId) || !Array.isArray(removed) || removed.length === 0) return;
    if (!(await this.featureFlags.isEnabled('notifications'))) return;

    const candidates = [...new Set(removed.filter(isUuid))];
    if (candidates.length === 0) return;

    const lost = await this.filterLostUsersForLetter(letterId, candidates);
    if (lost.length > 0) {
      await this.service.purgeBySourceForUsers('letter', letterId, lost);
    }
  }

  /** Очистка при отзыве ролевых прав или изменении состава ролей (батчем по пользователю). */
  async handleRoleAccessChanged(event: DomainEvent<RoleAccessChangedPayload>): Promise<void> {
    const userIds = [...new Set((event.payload.userIds ?? []).filter(isUuid))];
    if (userIds.length === 0) return;
    if (!(await this.featureFlags.isEnabled('notifications'))) return;

    const pairs = await this.accessRepo.findSourceIdsByUsers('letter', userIds);
    if (pairs.length === 0) return;

    const lettersByUser = new Map<string, string[]>();
    for (const pair of pairs) {
      const list = lettersByUser.get(pair.userId);
      if (list) list.push(pair.sourceId);
      else lettersByUser.set(pair.userId, [pair.sourceId]);
    }

    const entries = [...lettersByUser.entries()];
    for (let i = 0; i < entries.length; i += VISIBILITY_CHECK_BATCH) {
      const chunk = entries.slice(i, i + VISIBILITY_CHECK_BATCH);
      await Promise.all(
        chunk.map(async ([userId, letterIds]) => {
          const permissions = await this.roleMembership.effectivePermissions(userId, undefined, {
            fresh: true,
          });
          const visible = await this.letterVisibility.visibleLetterIds(letterIds, {
            id: userId,
            permissions,
          });
          const lostLetters = letterIds.filter((id) => !visible.has(id));
          if (lostLetters.length > 0) {
            await this.service.purgeByUserSources('letter', userId, lostLetters);
          }
        }),
      );
    }
  }

  /** Возвращает пользователей из `candidates`, у которых нет актуального доступа к письму. */
  private async filterLostUsersForLetter(
    letterId: string,
    candidates: readonly string[],
  ): Promise<string[]> {
    const viewers: LetterVisibilityViewer[] = [];
    for (let i = 0; i < candidates.length; i += VISIBILITY_CHECK_BATCH) {
      const chunk = candidates.slice(i, i + VISIBILITY_CHECK_BATCH);
      const loaded = await Promise.all(
        chunk.map(async (userId) => ({
          id: userId,
          permissions: await this.roleMembership.effectivePermissions(userId, undefined, {
            fresh: true,
          }),
        })),
      );
      viewers.push(...loaded);
    }

    // Один запрос к БД на все кандидаты, когда провайдер поддерживает пакетную проверку.
    if (typeof this.letterVisibility.visibleViewerIdsForLetter === 'function') {
      const allowed = await this.letterVisibility.visibleViewerIdsForLetter(letterId, viewers);
      return viewers.filter((v) => !allowed.has(v.id)).map((v) => v.id);
    }

    const lost: string[] = [];
    for (let i = 0; i < viewers.length; i += VISIBILITY_CHECK_BATCH) {
      const chunk = viewers.slice(i, i + VISIBILITY_CHECK_BATCH);
      const checked = await Promise.all(
        chunk.map(async (viewer) => {
          const visible = await this.letterVisibility.visibleLetterIds([letterId], viewer);
          return visible.has(letterId) ? null : viewer.id;
        }),
      );
      for (const userId of checked) {
        if (userId) lost.push(userId);
      }
    }
    return lost;
  }
}

/** Подписчик `correspondence.letter_updated`: перепроверка доступа к уведомлениям письма. */
@Injectable()
export class LetterUpdatedAccessLostHandler implements DomainEventHandler<LetterUpdatedPayload> {
  static readonly eventType = CORRESPONDENCE_EVENTS.LETTER_UPDATED;
  constructor(private readonly writer: LetterAccessLostWriter) {}
  handle(event: DomainEvent<LetterUpdatedPayload>): Promise<void> {
    return this.writer.handleLetterUpdated(event);
  }
}

/** Подписчик `correspondence.letter_stage_changed`: возврат исходящего письма в черновик. */
@Injectable()
export class LetterStageChangedAccessLostHandler implements DomainEventHandler<LetterStageChangedPayload> {
  static readonly eventType = CORRESPONDENCE_EVENTS.LETTER_STAGE_CHANGED;
  constructor(private readonly writer: LetterAccessLostWriter) {}
  handle(event: DomainEvent<LetterStageChangedPayload>): Promise<void> {
    return this.writer.handleStageChanged(event);
  }
}

/** Подписчик `correspondence.letter_participants_changed`: снятые участники письма. */
@Injectable()
export class LetterParticipantsAccessLostHandler implements DomainEventHandler<LetterParticipantsChangedPayload> {
  static readonly eventType = CORRESPONDENCE_EVENTS.LETTER_PARTICIPANTS_CHANGED;
  constructor(private readonly writer: LetterAccessLostWriter) {}
  handle(event: DomainEvent<LetterParticipantsChangedPayload>): Promise<void> {
    return this.writer.handleParticipantsChanged(event);
  }
}

/** Подписчик `directory.role.access_changed`: пересчёт доступа к уведомлениям писем при смене ролей. */
@Injectable()
export class LetterRoleAccessLostHandler implements DomainEventHandler<RoleAccessChangedPayload> {
  static readonly eventType = DIRECTORY_EVENTS.ROLE_ACCESS_CHANGED;
  constructor(private readonly writer: LetterAccessLostWriter) {}
  handle(event: DomainEvent<RoleAccessChangedPayload>): Promise<void> {
    return this.writer.handleRoleAccessChanged(event);
  }
}
