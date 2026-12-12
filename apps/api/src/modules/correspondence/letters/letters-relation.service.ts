import { Injectable, Optional } from '@nestjs/common';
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
import { canManageRelations, canRegisterLetters, canViewLetter } from '../access/letter-access.js';
import {
  LetterAudienceService,
  type LetterEventRouting,
} from '../events/letter-audience.service.js';
import { LetterRelationsRepository } from './letter-relations.repository.js';
import { LettersQueryService } from './letters-query.service.js';
import { LettersRepository } from './letters.repository.js';
import { LettersTreeService } from './letters-tree.service.js';

/** Кап подъёма по цепочке при проверке цикла (защита от испорченных данных). */
const MAX_CYCLE_WALK = 64;

function relationFail(reason: LetterRelationReason): never {
  throw new DomainException(ErrorCode.LETTER_RELATION_INVALID, 'Letter relation is invalid', {
    field: 'relatedLetterId',
    reason,
  });
}

/**
 * Ограничивает маршрутизацию зеркального WS-события второй стороны видимостью
 * исходного письма (#1454, security): конфиденциальное письмо и черновик исходящего
 * не шлют broadcast в PRESENCE_ROOM, даже если вторая сторона открыта всем.
 */
function scopeCounterpartRouting(
  sourceRouting: LetterEventRouting,
  otherRouting: LetterEventRouting,
): LetterEventRouting | null {
  if (sourceRouting.realtimeBroadcast) return otherRouting;
  const sourceIds = sourceRouting.audience ?? [];
  if (sourceIds.length === 0) return null;
  if (otherRouting.realtimeBroadcast) return { audience: [...sourceIds] };
  const otherSet = new Set(otherRouting.audience ?? []);
  const intersection = sourceIds.filter((id) => otherSet.has(id));
  return intersection.length > 0 ? { audience: intersection } : null;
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
      // Порядок блокировок — по id (deadlock-free): встречные связи A→B и
      // B→A сериализуются, вторая транзакция видит свежую цепочку.
      await this.relations.lockLetters(tx, [letterId, target.id]);
      // Повторная проверка права под замком (TOCTOU, #464): пока запрос шёл,
      // черновик исходящего мог выйти на согласование.
      const fresh = await this.repo.findDetailById(letterId, tx);
      if (!fresh || fresh.deletedAt !== null) {
        throw DomainException.notFound('Letter not found');
      }
      if (!canManageRelations(user, fresh)) {
        throw DomainException.forbidden('Letter relation management is forbidden');
      }
      if (await this.reaches(tx, target.id, letterId)) relationFail('cycle');
      const existing = await this.relations.relationOf(tx, letterId, body.kind);
      if (existing?.relatedLetterId === target.id) return;
      // Существующая связь на невидимую актору цель (авто-связь на
      // конфиденциальное) не раскрывается: ни «уже связана», ни молчаливой
      // заменой — для актора её «нет» (404-семантика, #461, Р4).
      if (existing && !(await this.visibleToActor(user, existing.relatedLetterId))) {
        relationFail('not_found');
      }
      if (existing && !body.replace) relationFail('already_linked');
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
      // на конфиденциальное письмо обязан автоматически унаследовать `confidential: true`.
      // Открытое входящее по канону #461 Р4 остаётся видимым с маскировкой поля `replyTo`.
      const freshTarget =
        body.kind === 'reply_to' && fresh.direction === 'outgoing'
          ? await this.repo.findDetailById(target.id, tx)
          : null;
      if (freshTarget?.confidential && !fresh.confidential) {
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
      const routing = this.audience
        ? await this.audience.routingFor(
            freshTarget?.confidential ? { ...fresh, confidential: true } : fresh,
            tx,
          )
        : {};
      await this.eventBus.emit(
        tx,
        CORRESPONDENCE_EVENTS.LETTER_RELATIONS_CHANGED,
        { letterId, relatedLetterId: target.id, kind: body.kind, action, ...routing },
        { actorId: user.id, aggregateType: 'letter', aggregateId: letterId },
      );
      // Обновляем в реальном времени и вторую сторону связи (а при замене — и прежнюю, #1454).
      // Помечаем `counterpart: true`, чтобы история цели не инвертировала направление связи,
      // и сужаем маршрутизацию видимостью исходного письма (без утечки конфиденциальных/черновиков).
      const counterpartIds = new Set<string>([target.id]);
      if (existing && existing.relatedLetterId !== target.id) {
        counterpartIds.add(existing.relatedLetterId);
      }
      for (const otherId of counterpartIds) {
        const other = await this.repo.findDetailById(otherId, tx);
        if (!other || other.deletedAt !== null) continue;
        const otherRouting = this.audience
          ? scopeCounterpartRouting(routing, await this.audience.routingFor(other, tx))
          : {};
        if (!otherRouting) continue;
        await this.eventBus.emit(
          tx,
          CORRESPONDENCE_EVENTS.LETTER_RELATIONS_CHANGED,
          {
            letterId: otherId,
            relatedLetterId: letterId,
            kind: body.kind,
            action: otherId === target.id ? action : 'unlinked',
            counterpart: true,
            ...otherRouting,
          },
          { actorId: user.id, aggregateType: 'letter', aggregateId: otherId },
        );
      }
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
      // Повторная проверка права под замком (TOCTOU, #464).
      const fresh = await this.repo.findDetailById(letterId, tx);
      if (!fresh || fresh.deletedAt !== null) {
        throw DomainException.notFound('Letter not found');
      }
      if (!canManageRelations(user, fresh)) {
        throw DomainException.forbidden('Letter relation management is forbidden');
      }
      const link = await this.relations.relationById(tx, letterId, relationId);
      if (!link) return;
      // Монотонность грифа: автор черновика исходящего без права регистрации не может
      // отвязать `reply_to` от конфиденциального письма (иначе потом снимет гриф).
      if (link.kind === 'reply_to' && fresh.direction === 'outgoing' && !canRegisterLetters(user)) {
        const related = await this.repo.findDetailById(link.relatedLetterId, tx);
        if (related?.confidential) {
          throw DomainException.forbidden('Only registrar can unlink reply to confidential letter');
        }
      }
      await this.relations.unlinkRelation(tx, relationId);
      const routing = this.audience ? await this.audience.routingFor(fresh, tx) : {};
      await this.eventBus.emit(
        tx,
        CORRESPONDENCE_EVENTS.LETTER_RELATIONS_CHANGED,
        {
          letterId,
          relatedLetterId: link.relatedLetterId,
          kind: link.kind as LetterRelationKind,
          action: 'unlinked',
          ...routing,
        },
        { actorId: user.id, aggregateType: 'letter', aggregateId: letterId },
      );
      const other = await this.repo.findDetailById(link.relatedLetterId, tx);
      if (other && other.deletedAt === null) {
        const otherRouting = this.audience
          ? scopeCounterpartRouting(routing, await this.audience.routingFor(other, tx))
          : {};
        if (otherRouting) {
          await this.eventBus.emit(
            tx,
            CORRESPONDENCE_EVENTS.LETTER_RELATIONS_CHANGED,
            {
              letterId: link.relatedLetterId,
              relatedLetterId: letterId,
              kind: link.kind as LetterRelationKind,
              action: 'unlinked',
              counterpart: true,
              ...otherRouting,
            },
            { actorId: user.id, aggregateType: 'letter', aggregateId: link.relatedLetterId },
          );
        }
      }
    });
  }

  /** Видимо ли письмо актору (конфиденциальные и черновики исходящих — по участникам). */
  private async visibleToActor(user: AuthUser, id: string): Promise<boolean> {
    const row = await this.repo.findDetailById(id);
    if (!row || row.deletedAt !== null) return false;
    const needMembers = row.confidential || row.direction === 'outgoing';
    const members = needMembers
      ? new Set((await this.repo.participants(id)).map((participant) => participant.userId))
      : undefined;
    return canViewLetter(user, row, members);
  }

  /** Цель связи: живое зарегистрированное письмо, видимое актору (поиск и
   *  так отдаёт только видимое — проверка дублирует правило). */
  private async targetOf(user: AuthUser, id: string) {
    const row = await this.repo.findDetailById(id);
    if (!row || row.deletedAt !== null) relationFail('not_found');
    const needMembers = row.confidential || row.direction === 'outgoing';
    const participants = needMembers
      ? new Set((await this.repo.participants(id)).map((participant) => participant.userId))
      : undefined;
    if (!canViewLetter(user, row, participants)) relationFail('not_found');
    if (row.registeredAt === null) relationFail('not_registered');
    return row;
  }

  /** Достижим ли `targetId`, поднимаясь от `from` по родителям обоих видов:
   *  связь `targetId → … → letterId` замкнула бы круг. */
  private async reaches(tx: TransactionClient, from: string, targetId: string): Promise<boolean> {
    if (from === targetId) return true;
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
    return false;
  }
}
