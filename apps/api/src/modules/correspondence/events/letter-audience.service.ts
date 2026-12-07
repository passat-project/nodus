import { Inject, Injectable } from '@nestjs/common';
import { Permission } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import {
  ROLE_MEMBERSHIP_READER,
  type RoleMembershipReader,
} from '../../../core/ports/role-membership.port.js';
import type { LetterDetailRow } from '../letters/letter-row.js';
import { LettersRepository } from '../letters/letters.repository.js';

/** Адресация realtime-события корреспонденции для gateway (#465). */
export interface LetterEventRouting {
  audience?: string[];
  realtimeBroadcast?: boolean;
}

/**
 * Вычисляет безопасную адресацию realtime-событий `correspondence.*` (#465):
 * - зарегистрированное НЕконфиденциальное письмо → `realtimeBroadcast: true` (видят все);
 * - незарегистрированное входящее («Новые») → только держатели `correspondence.register`;
 * - незарегистрированное исходящее → автор, подписавший, участники `participants`
 *   (+ канцелярия после выхода из черновика, для конфиденциального — только после
 *   подписи; + держатели `view_confidential` для конфиденциального вне черновика);
 * - зарегистрированное конфиденциальное → круг письма + `view_confidential`.
 *
 * Посторонний никогда не получает WebSocket-сигнал о конфиденциальном письме
 * или чужом черновике.
 */
@Injectable()
export class LetterAudienceService {
  constructor(
    private readonly letters: LettersRepository,
    @Inject(ROLE_MEMBERSHIP_READER) private readonly membership: RoleMembershipReader,
  ) {}

  /** Возвращает `{ realtimeBroadcast: true }` или `{ audience: [...] }` для данного письма. */
  async routingFor(
    letter: Pick<
      LetterDetailRow,
      | 'id'
      | 'direction'
      | 'systemState'
      | 'createdBy'
      | 'registeredAt'
      | 'confidential'
      | 'registrarId'
      | 'addresseeId'
      | 'executorId'
      | 'resolverId'
      | 'signedById'
    >,
    tx?: TransactionClient,
    extraUserIds: readonly string[] = [],
  ): Promise<LetterEventRouting> {
    if (letter.registeredAt !== null && !letter.confidential) {
      return { realtimeBroadcast: true };
    }
    const recipients = new Set<string>(extraUserIds);
    if (letter.registeredAt === null) {
      if (letter.direction === 'outgoing') {
        recipients.add(letter.createdBy);
        if (letter.signedById) recipients.add(letter.signedById);
        const participants = await this.letters.participants(letter.id, tx);
        for (const p of participants) recipients.add(p.userId);
        if (letter.systemState !== 'backlog') {
          if (!letter.confidential || letter.signedById) {
            const registrars = await this.membership.holdersOf(
              Permission.CORRESPONDENCE_REGISTER,
              tx,
            );
            for (const h of registrars) recipients.add(h.id);
          }
          if (letter.confidential) {
            const confHolders = await this.membership.holdersOf(
              Permission.CORRESPONDENCE_VIEW_CONFIDENTIAL,
              tx,
            );
            for (const h of confHolders) recipients.add(h.id);
          }
        }
        return { audience: [...recipients] };
      }
      // Незарегистрированное входящее («Новые») — только канцелярия.
      const registrars = await this.membership.holdersOf(Permission.CORRESPONDENCE_REGISTER, tx);
      for (const h of registrars) recipients.add(h.id);
      return { audience: [...recipients] };
    }

    // Зарегистрированное конфиденциальное письмо: круг письма + view_confidential.
    for (const id of [
      letter.registrarId,
      letter.addresseeId,
      letter.executorId,
      letter.resolverId,
      letter.signedById,
      letter.direction === 'outgoing' ? letter.createdBy : null,
    ]) {
      if (id) recipients.add(id);
    }
    const [participants, confHolders] = await Promise.all([
      this.letters.participants(letter.id, tx),
      this.membership.holdersOf(Permission.CORRESPONDENCE_VIEW_CONFIDENTIAL, tx),
    ]);
    for (const p of participants) recipients.add(p.userId);
    for (const h of confHolders) recipients.add(h.id);
    return { audience: [...recipients] };
  }

  /** Адресация канцелярии для новых входящих (без чтения строки письма). */
  async registrarsRouting(tx?: TransactionClient): Promise<LetterEventRouting> {
    const registrars = await this.membership.holdersOf(Permission.CORRESPONDENCE_REGISTER, tx);
    return { audience: registrars.map((h) => h.id) };
  }
}
