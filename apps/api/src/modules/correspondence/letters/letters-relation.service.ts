import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  CORRESPONDENCE_EVENTS,
  ErrorCode,
  type AuthUser,
  type LetterDetail,
  type LetterRelationCreateBody,
  type LetterRelationKind,
  type LetterRelationReason,
  type LetterTreeResponse,
} from '@nodus/contracts';

import {
  TransactionRunner,
  type TransactionClient,
} from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { EventBus } from '../../../core/events/event-bus.js';
import { PROJECT_READER, type ProjectReader } from '../../projects/ports/project-reader.port.js';
import { canManageRelations, canRegisterLetters, canViewLetter } from '../access/letter-access.js';
import { isLetterHiddenBySecretProject } from '../access/letter-secret-project-access.js';
import { LetterAudienceService } from '../events/letter-audience.service.js';
import { emitLetterRelationEvents } from './letter-relation-events.helper.js';
import { LetterRelationsRepository } from './letter-relations.repository.js';
import { LettersQueryService } from './letters-query.service.js';
import { LettersRepository } from './letters.repository.js';
import { LettersTreeService } from './letters-tree.service.js';

/** Кап подъёма по цепочке для fallback-обхода в unit-тестах (fail-closed при превышении). */
const MAX_CYCLE_WALK = 64;

function relationFail(reason: LetterRelationReason): never {
  throw new DomainException(ErrorCode.LETTER_RELATION_INVALID, 'Letter relation is invalid', {
    field: 'relatedLetterId',
    reason,
  });
}

/**
 * Связи писем (#461, Р1/Р1а): «ответ на» и «вложено в» ставит, заменяет и
 * снимает только канцелярия (В2). Цель — живое зарегистрированное письмо,
 * видимое актору; цикл запрещён (подъём по обоим видам связей в транзакции
 * с блокировкой пары писем), самосвязь — тоже. Повтор той же цели —
 * идемпотентный успех; другая цель при существующей связи того вида — 422
 * `already_linked`, пока клиент не попросит `replace` (delete+insert одной
 * транзакцией, история — `replaced`). Снятие идемпотентно (204).
 */
@Injectable()
export class LettersRelationService {
  constructor(
    private readonly repo: LettersRepository,
    private readonly relations: LetterRelationsRepository,
    private readonly query: LettersQueryService,
    private readonly tree: LettersTreeService,
    private readonly txRunner: TransactionRunner,
    private readonly eventBus: EventBus,
    @Optional() private readonly audience?: LetterAudienceService,
    @Optional() @Inject(PROJECT_READER) private readonly projects?: ProjectReader,
  ) {}

  treeOf(user: AuthUser, letterId: string): Promise<LetterTreeResponse> {
    return this.tree.tree(user, letterId);
  }

  async link(
    user: AuthUser,
    letterId: string,
    body: LetterRelationCreateBody,
  ): Promise<LetterDetail> {
    const letter = await this.query.visibleRow(user, letterId);
    if (!canManageRelations(user, letter)) {
      throw DomainException.forbidden('Letter relation management is forbidden');
    }
    const target = await this.targetOf(user, body.relatedLetterId);
    if (target.id === letterId) relationFail('cycle');

    await this.txRunner.run(async (tx) => {
      // Advisory-лок на граф связей до блокировки строк сериализует непересекающиеся
      // пары писем и исключает образование циклов в READ COMMITTED.
      await this.relations.lockRelationGraph?.(tx);
      await this.relations.lockLetters(tx, [letterId, target.id]);
      // Повторная проверка видимости и прав исходного письма под FOR UPDATE.
      const fresh = await this.repo.findDetailById(letterId, tx);
      if (!fresh || fresh.deletedAt !== null) {
        throw DomainException.notFound('Letter not found');
      }
      if (!(await this.canViewInTx(user, fresh, tx))) {
        throw DomainException.notFound('Letter not found');
      }
      if (!canManageRelations(user, fresh)) {
        throw DomainException.forbidden('Letter relation management is forbidden');
      }
      // Повторная проверка целевого письма под FOR UPDATE: могло быть удалено,
      // стать конфиденциальным или не соответствовать требованиям цели.
      const freshTarget = await this.repo.findDetailById(target.id, tx);
      if (!freshTarget || freshTarget.deletedAt !== null) relationFail('not_found');
      if (!(await this.canViewInTx(user, freshTarget, tx))) relationFail('not_found');
      if (freshTarget.registeredAt === null) relationFail('not_registered');

      if (await this.reaches(tx, target.id, letterId)) relationFail('cycle');
      const existing = await this.relations.relationOf(tx, letterId, body.kind);
      if (existing?.relatedLetterId === target.id) return;
      // Существующая связь на невидимую актору цель проверяется строго через tx.
      if (existing) {
        const existingParent = await this.repo.findDetailById(existing.relatedLetterId, tx);
        if (!existingParent || existingParent.deletedAt !== null) relationFail('not_found');
        if (!(await this.canViewInTx(user, existingParent, tx))) relationFail('not_found');
        if (!body.replace) relationFail('already_linked');
        // Монотонность грифа: автор черновика исходящего без права регистрации
        // не может заменить `reply_to` от конфиденциального родителя.
        if (
          body.kind === 'reply_to' &&
          fresh.direction === 'outgoing' &&
          !canRegisterLetters(user) &&
          existingParent.confidential
        ) {
          throw DomainException.forbidden(
            'Only registrar can replace reply to confidential letter',
          );
        }
      }
      const action = existing ? 'replaced' : 'linked';
      if (existing) await this.relations.replaceRelation(tx, existing.id, target.id);
      else {
        await this.relations.linkRelation(tx, {
          letterId,
          relatedLetterId: target.id,
          kind: body.kind,
          source: 'manual',
        });
      }
      // Монотонность грифа: исходящий ответ (`direction === 'outgoing'`, `reply_to`)
      // на конфиденциальное письмо автоматически наследует `confidential: true`.
      const inheritedConfidential =
        body.kind === 'reply_to' && fresh.direction === 'outgoing' && freshTarget.confidential;
      if (inheritedConfidential && !fresh.confidential) {
        await this.repo.update(tx, letterId, { confidential: true });
        const fileIds = await this.repo.fileIds(letterId, tx);
        const updRouting = this.audience
          ? await this.audience.routingFor({ ...fresh, confidential: true }, tx)
          : {};
        await this.eventBus.emit(
          tx,
          CORRESPONDENCE_EVENTS.LETTER_UPDATED,
          {
            letterId,
            changes: [{ field: 'confidential', from: 'false', to: 'true' }],
            confidential: true,
            ...(fileIds.length > 0 ? { fileIds } : {}),
            ...updRouting,
          },
          { actorId: user.id, aggregateType: 'letter', aggregateId: letterId },
        );
      }
      const effectiveFresh = inheritedConfidential ? { ...fresh, confidential: true } : fresh;
      const routing = this.audience ? await this.audience.routingFor(effectiveFresh, tx) : {};
      const counterparts: { id: string; action: 'linked' | 'replaced' | 'unlinked' }[] = [
        { id: target.id, action },
        ...(existing && existing.relatedLetterId !== target.id
          ? [{ id: existing.relatedLetterId, action: 'unlinked' as const }]
          : []),
      ];
      await emitLetterRelationEvents(
        { repo: this.repo, eventBus: this.eventBus, audience: this.audience },
        tx,
        {
          actorId: user.id,
          letterId,
          relatedLetterId: target.id,
          kind: body.kind,
          action,
          routing,
          counterparts,
        },
      );
    });
    return this.query.detail(user, letterId);
  }

  /** Снятие связи: канцелярия всегда, автор — в черновике исходящего (#464);
   *  несуществующая связь — тоже 204. */
  async unlink(user: AuthUser, letterId: string, relationId: string): Promise<void> {
    const letter = await this.query.visibleRow(user, letterId);
    if (!canManageRelations(user, letter)) {
      throw DomainException.forbidden('Letter relation management is forbidden');
    }
    await this.txRunner.run(async (tx) => {
      await this.relations.lockLetters(tx, [letterId]);
      // Повторная проверка видимости и права под замком строки.
      const fresh = await this.repo.findDetailById(letterId, tx);
      if (!fresh || fresh.deletedAt !== null) {
        throw DomainException.notFound('Letter not found');
      }
      if (!(await this.canViewInTx(user, fresh, tx))) {
        throw DomainException.notFound('Letter not found');
      }
      if (!canManageRelations(user, fresh)) {
        throw DomainException.forbidden('Letter relation management is forbidden');
      }
      const link = await this.relations.relationById(tx, letterId, relationId);
      if (!link) return;
      const related = await this.repo.findDetailById(link.relatedLetterId, tx);
      // Проверяем видимость связанного письма, чтобы нельзя было снять связь с недоступным конфиденциальным.
      if (related && related.deletedAt === null && !(await this.canViewInTx(user, related, tx))) {
        throw DomainException.notFound('Letter not found');
      }
      // Монотонность грифа: автор черновика исходящего без права регистрации не может
      // отвязать `reply_to` от конфиденциального письма (иначе потом снимет гриф).
      if (link.kind === 'reply_to' && fresh.direction === 'outgoing' && !canRegisterLetters(user)) {
        if (related?.confidential) {
          throw DomainException.forbidden('Only registrar can unlink reply to confidential letter');
        }
      }
      await this.relations.unlinkRelation(tx, relationId);
      const routing = this.audience ? await this.audience.routingFor(fresh, tx) : {};
      await emitLetterRelationEvents(
        { repo: this.repo, eventBus: this.eventBus, audience: this.audience },
        tx,
        {
          actorId: user.id,
          letterId,
          relatedLetterId: link.relatedLetterId,
          kind: link.kind as LetterRelationKind,
          action: 'unlinked',
          routing,
          counterparts: [{ id: link.relatedLetterId, action: 'unlinked' }],
        },
      );
    });
  }

  /** Проверка видимости письма внутри транзакции `tx`. */
  private async canViewInTx(
    user: AuthUser,
    row: NonNullable<Awaited<ReturnType<LettersRepository['findDetailById']>>>,
    tx: TransactionClient,
  ): Promise<boolean> {
    if (await isLetterHiddenBySecretProject(user, row.projectId, this.projects, tx)) return false;
    const needMembers = row.confidential || row.direction === 'outgoing';
    const members =
      needMembers && typeof this.repo.participants === 'function'
        ? new Set((await this.repo.participants(row.id, tx)).map((p) => p.userId))
        : undefined;
    return canViewLetter(user, row, members);
  }

  /** Цель связи: живое зарегистрированное письмо, видимое актору (с учётом облачной политики ИИ). */
  private async targetOf(user: AuthUser, id: string) {
    const visible = await this.query.visibleIds(user, [id]);
    if (!visible.has(id)) relationFail('not_found');
    const row = await this.repo.findDetailById(id);
    if (!row || row.deletedAt !== null) relationFail('not_found');
    if (row.registeredAt === null) relationFail('not_registered');
    return row;
  }

  /** Достижим ли `targetId`, поднимаясь от `from` по родителям обоих видов:
   *  использует рекурсивный CTE репозитория; fallback в unit-тестах fail-closed. */
  private async reaches(tx: TransactionClient, from: string, targetId: string): Promise<boolean> {
    if (from === targetId) return true;
    if (typeof this.relations.reaches === 'function') {
      return this.relations.reaches(tx, from, targetId);
    }
    const visited = new Set([from]);
    let frontier = [from];
    for (let step = 0; step < MAX_CYCLE_WALK && frontier.length > 0; step += 1) {
      const links = await this.relations.parentLinks(frontier, tx);
      const next: string[] = [];
      for (const link of links) {
        if (link.relatedLetterId === targetId) return true;
        if (visited.has(link.relatedLetterId)) continue;
        visited.add(link.relatedLetterId);
        next.push(link.relatedLetterId);
      }
      frontier = next;
    }
    // Fail-closed: если цепочка длиннее MAX_CYCLE_WALK и не исчерпана, запрещаем связь.
    return frontier.length > 0;
  }
}
