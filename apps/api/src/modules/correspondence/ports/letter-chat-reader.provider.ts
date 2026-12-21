import { Inject, Injectable, Optional } from '@nestjs/common';
import { Permission, type LetterRef } from '@nodus/contracts';

import { PrismaService } from '../../../core/database/prisma.service.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { EventBus } from '../../../core/events/event-bus.js';
import { FeatureFlagService } from '../../../core/feature-flags/feature-flag.service.js';
import {
  ROLE_MEMBERSHIP_READER,
  type RoleMembershipReader,
} from '../../../core/ports/role-membership.port.js';
import {
  COUNTERPARTY_READER,
  type CounterpartyReader,
} from '../../crm/ports/counterparty-reader.port.js';
import {
  PROCESS_CATALOG_READER,
  type ProcessCatalogReader,
} from '../../workflows/ports/process-catalog-reader.port.js';
import { canInviteLetterParticipants, canViewLetter } from '../access/letter-access.js';
import { LettersRepository } from '../letters/letters.repository.js';
import {
  joinLetterAsObserverTx,
  loadLetterFeedMeta,
  loadLetterPrivacyStates,
} from './letter-chat-feed.helper.js';
import type {
  LetterChatReader,
  LetterChatRoster,
  LetterFeedMeta,
  LetterViewer,
} from './letter-chat-reader.port.js';

/**
 * Реализация порта письма для чата (#55, Р10): состав беседы (адресат —
 * владелец, члены — исполнитель письма, расписавший и участники любых ролей,
 * #463), ссылки для превью и видимость той же функцией, что у карточки (Р7).
 * Незарегистрированное письмо получает беседу с первым участником-владельцем,
 * когда обсуждение начато (редизайн #56); состав переживает регистрацию — sync
 * после неё делает владельцем адресата, прежний владелец остаётся участником
 * (осознанно).
 */
@Injectable()
export class LetterChatReaderProvider implements LetterChatReader {
  constructor(
    private readonly letters: LettersRepository,
    @Optional() @Inject(ROLE_MEMBERSHIP_READER) private readonly roles?: RoleMembershipReader,
    @Optional() private readonly prisma?: PrismaService,
    @Optional() private readonly eventBus?: EventBus,
    @Optional() private readonly flags?: FeatureFlagService,
    @Optional() @Inject(PROCESS_CATALOG_READER) private readonly catalog?: ProcessCatalogReader,
    @Optional() @Inject(COUNTERPARTY_READER) private readonly counterparties?: CounterpartyReader,
  ) {}

  async roster(letterId: string): Promise<LetterChatRoster | null> {
    const row = await this.letters.chatRoster(letterId);
    if (!row || row.deletedAt !== null) return null;
    const participants = await this.letters.participants(letterId);
    if (row.direction === 'outgoing') {
      // Исходящее (#464): владелец беседы — автор; члены — участники обсуждения,
      // согласующие, подписанты (`round`), наблюдатели и подписавший; канцелярия не входит.
      return {
        ownerId: row.createdBy,
        members: this.buildMembers([row.createdBy, row.signedById], participants),
      };
    }
    if (row.registeredAt !== null) {
      // Зарегистрированное входящее: владелец — адресат (без адресата беседы нет).
      if (!row.addresseeId) return null;
      return {
        ownerId: row.addresseeId,
        members: this.buildMembers([row.executorId, row.resolverId], participants),
      };
    }
    // Незарегистрированное входящее: обсуждение существует, только если
    // канцелярия его начала (есть участники); создатель — первый по времени участник.
    // SEC-18: перепроверяем право `correspondence.register`, чтобы сотрудник,
    // лишённый роли канцелярии, терял доступ к чату незарегистрированного письма.
    if (participants.length === 0) return null;
    let eligible = participants;
    if (this.roles) {
      const registrars = new Set(
        (await this.roles.holdersOf(Permission.CORRESPONDENCE_REGISTER)).map((h) => h.id),
      );
      eligible = participants.filter((item) => registrars.has(item.userId));
      if (eligible.length === 0) return null;
    }
    const eligibleIds = new Set(eligible.map((item) => item.userId));
    return {
      ownerId: eligible[0]!.userId,
      members: this.buildMembers(
        [
          row.executorId && eligibleIds.has(row.executorId) ? row.executorId : null,
          row.resolverId && eligibleIds.has(row.resolverId) ? row.resolverId : null,
        ],
        eligible,
      ),
    };
  }

  /** Члены беседы письма (#463, #440): без дублей (у человека может быть
   *  несколько ролей). Чистые наблюдатели (`observer` без других активных
   *  ролей) входят без звука (`muted: true`), как в задачах. */
  private buildMembers(
    activeIds: readonly (string | null | undefined)[],
    participants: readonly { userId: string; role: string }[],
  ): { userId: string; muted: boolean }[] {
    const members = new Map<string, boolean>();
    for (const userId of activeIds) {
      if (userId) members.set(userId, false);
    }
    for (const item of participants) {
      const prev = members.get(item.userId);
      const isObserver = item.role === 'observer';
      if (prev === undefined) members.set(item.userId, isObserver);
      else if (!isObserver) members.set(item.userId, false);
    }
    return [...members].map(([userId, muted]) => ({ userId, muted }));
  }

  async refs(ids: readonly string[]): Promise<LetterRef[]> {
    if (ids.length === 0) return [];
    const rows = this.prisma
      ? await this.prisma.letter.findMany({
          where: { id: { in: [...ids] } },
          select: {
            id: true,
            regNumber: true,
            subject: true,
            typeId: true,
            counterpartyId: true,
            responseDeadline: true,
            stageId: true,
          },
        })
      : (await this.letters.refs(ids)).map((r) => ({
          ...r,
          counterpartyId: null as string | null,
          responseDeadline: null as Date | null,
          stageId: '' as string,
        }));
    const typeIds = [...new Set(rows.map((r) => r.typeId))];
    const cpIds = [
      ...new Set(rows.map((r) => r.counterpartyId).filter((v): v is string => Boolean(v))),
    ];
    const stageIds = [...new Set(rows.map((r) => r.stageId).filter(Boolean))];
    const [typeList, cpList, stageList] = await Promise.all([
      this.catalog && typeIds.length > 0 ? this.catalog.typeRefs(typeIds) : Promise.resolve([]),
      this.counterparties && cpIds.length > 0
        ? this.counterparties.refs(cpIds)
        : Promise.resolve([]),
      this.catalog && stageIds.length > 0
        ? this.catalog.stagesByIds(stageIds)
        : Promise.resolve([]),
    ]);
    const types = new Map(typeList.map((t) => [t.id, t]));
    const cps = new Map(cpList.map((c) => [c.id, c.name]));
    const stages = new Map(stageList.map((s) => [s.id, s.name]));
    return rows.map((r) => ({
      id: r.id,
      regNumber: r.regNumber,
      subject: r.subject,
      ...(types.has(r.typeId) ? { type: types.get(r.typeId) } : {}),
      ...(r.counterpartyId && cps.has(r.counterpartyId)
        ? { counterpartyName: cps.get(r.counterpartyId) }
        : {}),
      ...(r.responseDeadline
        ? { responseDeadline: r.responseDeadline.toISOString().slice(0, 10) }
        : {}),
      ...(r.stageId && stages.has(r.stageId) ? { stageName: stages.get(r.stageId) } : {}),
    }));
  }

  /** Поиск бесед писем по номеру/теме (#956): id писем, дальше chat
   *  фильтрует свои `letter_id` (кросс-модульного чтения нет). */
  searchIds(query: string, limit: number): Promise<string[]> {
    return this.letters.findIdsBySearch(query, limit);
  }

  async canView(letterId: string, viewer: LetterViewer): Promise<boolean> {
    const row = await this.letters.findDetailById(letterId);
    // Надгробие спама невидимо никому — карточка уже 404 (Р13, #461).
    if (!row || row.deletedAt !== null) return false;
    // Конфиденциальное (#461) и незарегистрированное исходящее (#464):
    // участник обсуждения/маршрута видит чат так же, как карточку.
    const needParticipants =
      row.confidential || (row.direction === 'outgoing' && row.registeredAt === null);
    const participants = needParticipants
      ? new Set((await this.letters.participants(letterId)).map((item) => item.userId))
      : undefined;
    return canViewLetter(viewer, row, participants);
  }

  /** projectId живого письма (#634): канал проекта записи у шага «Написать
   *  в чат» — модуль chat не читает `letters` (I3/I6). */
  projectIdOf(letterId: string): Promise<string | null> {
    return this.letters.projectIdOf(letterId);
  }

  /** projectId для общего канала проекта (SEC-11): конфиденциальное письмо
   *  не публикуется в общий канал проекта (возвращает null). */
  async publicProjectIdOf(letterId: string): Promise<string | null> {
    const row = await this.letters.findDetailById(letterId);
    if (!row || row.deletedAt !== null || row.confidential) return null;
    return row.projectId;
  }

  /** Вправе ли сотрудник добавлять наблюдателей в письмо (#440): видимость
   *  письма + единая матрица прав приглашения. */
  async canInviteObservers(letterId: string, viewer: LetterViewer): Promise<boolean> {
    const row = await this.letters.findDetailById(letterId);
    if (!row || row.deletedAt !== null) return false;
    const needParticipants =
      row.confidential || (row.direction === 'outgoing' && row.registeredAt === null);
    const participants = needParticipants
      ? new Set((await this.letters.participants(letterId)).map((item) => item.userId))
      : undefined;
    if (!canViewLetter(viewer, row, participants)) return false;
    return canInviteLetterParticipants(viewer, row, 'observer');
  }

  /** Возвращает id конфиденциальных, удалённых или отсутствующих писем (ADR-0050, #1250). */
  async textDeniedLetterIds(ids: readonly string[], tx?: TransactionClient): Promise<Set<string>> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return new Set();
    const rows = tx
      ? await this.letters.visibilityRows(unique, tx)
      : await this.letters.visibilityRows(unique);
    const byId = new Map(rows.map((row) => [row.id, row]));
    const denied = new Set<string>();
    for (const id of unique) {
      const row = byId.get(id);
      if (!row || row.deletedAt !== null || row.confidential) {
        denied.add(id);
      }
    }
    return denied;
  }

  /** Батчево возвращает состояние приватности писем для `ChatStorageUsageContributor` (#1709). */
  letterPrivacyStates(ids: readonly string[], tx?: TransactionClient) {
    return loadLetterPrivacyStates(this.letters, ids, tx);
  }

  /** Возвращает id удалённых или отсутствующих писем (#1264). */
  async deletedLetterIds(ids: readonly string[]): Promise<Set<string>> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return new Set();
    const rows = await this.letters.visibilityRows(unique);
    const byId = new Map(rows.map((row) => [row.id, row]));
    const deleted = new Set<string>();
    for (const id of unique) {
      const row = byId.get(id);
      if (!row || row.deletedAt !== null) {
        deleted.add(id);
      }
    }
    return deleted;
  }

  async projectIdAndClosed(
    letterId: string,
  ): Promise<{ projectId: string | null; closed: boolean } | null> {
    if (!this.prisma) return null;
    const row = await this.prisma.letter.findUnique({
      where: { id: letterId },
      select: { projectId: true, systemState: true, deletedAt: true },
    });
    if (!row) return null;
    return {
      projectId: row.projectId,
      closed: row.deletedAt !== null || row.systemState === 'closed',
    };
  }

  async visibleLetterIdsInProject(
    viewer: LetterViewer,
    projectId: string,
    onlyIds?: readonly string[],
  ): Promise<string[]> {
    if (!this.prisma) return [];
    if (onlyIds !== undefined && onlyIds.length === 0) return [];
    if (this.flags && !(await this.flags.isEnabled('correspondence'))) return [];
    const rows = await this.prisma.letter.findMany({
      where: {
        projectId,
        deletedAt: null,
        ...(onlyIds ? { id: { in: [...onlyIds] } } : {}),
      },
      select: {
        id: true,
        direction: true,
        systemState: true,
        registeredAt: true,
        confidential: true,
        createdBy: true,
        registrarId: true,
        addresseeId: true,
        executorId: true,
        resolverId: true,
        signedById: true,
        participants: { select: { userId: true } },
      },
    });
    return rows
      .filter((row) => {
        const parts = new Set(row.participants.map((p) => p.userId));
        return canViewLetter(viewer, row, parts);
      })
      .map((row) => row.id);
  }

  async letterFeedMeta(letterIds: readonly string[]): Promise<LetterFeedMeta[]> {
    if (!this.prisma) return [];
    return loadLetterFeedMeta(this.prisma, letterIds);
  }

  async isPublicToProject(letterId: string): Promise<boolean> {
    if (!this.prisma) return false;
    const row = await this.prisma.letter.findUnique({
      where: { id: letterId },
      select: { confidential: true, deletedAt: true, registeredAt: true },
    });
    return Boolean(row && row.deletedAt === null && !row.confidential && row.registeredAt !== null);
  }

  async joinAsObserver(
    letterId: string,
    viewer: LetterViewer,
  ): Promise<'joined' | 'already_member' | 'forbidden'> {
    if (!this.prisma) return 'forbidden';
    if (this.flags && !(await this.flags.isEnabled('correspondence'))) return 'forbidden';
    const row = await this.letters.findDetailById(letterId);
    if (
      !row ||
      row.deletedAt !== null ||
      row.confidential ||
      row.registeredAt === null ||
      row.systemState === 'closed'
    ) {
      return 'forbidden';
    }
    const existing = await this.letters.participants(letterId);
    const participantIds = new Set(existing.map((p) => p.userId));
    if (!canViewLetter(viewer, row, participantIds)) return 'forbidden';
    // Под строчным замком `FOR UPDATE` перепроверяем статусы письма и добавляем `role: 'observer'`.
    return this.prisma.$transaction((tx) =>
      joinLetterAsObserverTx(tx, letterId, viewer.id, this.eventBus),
    );
  }
}
