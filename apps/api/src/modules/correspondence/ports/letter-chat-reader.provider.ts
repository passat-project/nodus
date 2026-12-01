import { Injectable } from '@nestjs/common';
import type { LetterRef } from '@nodus/contracts';

import { canViewLetter } from '../access/letter-access.js';
import { LettersRepository } from '../letters/letters.repository.js';
import type {
  LetterChatReader,
  LetterChatRoster,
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
  constructor(private readonly letters: LettersRepository) {}

  async roster(letterId: string): Promise<LetterChatRoster | null> {
    const row = await this.letters.chatRoster(letterId);
    if (!row || row.deletedAt !== null) return null;
    const participants = await this.letters.participants(letterId);
    if (row.direction === 'outgoing') {
      // Исходящее (#464): владелец беседы — автор; члены — участники обсуждения,
      // согласующие, подписанты (`round`) и подписавший; канцелярия не входит.
      const members = [row.createdBy, row.signedById, ...participants.map((item) => item.userId)];
      return {
        ownerId: row.createdBy,
        members: [...new Set(members)]
          .filter((userId): userId is string => Boolean(userId))
          .map((userId) => ({ userId, muted: false })),
      };
    }
    if (row.registeredAt !== null) {
      // Зарегистрированное входящее: владелец — адресат (без адресата беседы нет).
      if (!row.addresseeId) return null;
      return { ownerId: row.addresseeId, members: this.membersOf(row, participants) };
    }
    // Незарегистрированное входящее: обсуждение существует, только если
    // канцелярия его начала (есть участники); создатель — первый по времени участник.
    if (participants.length === 0) return null;
    return { ownerId: participants[0]!.userId, members: this.membersOf(row, participants) };
  }

  /** Члены беседы письма (#463): исполнитель письма, расписавший и все
   *  участники любых ролей — без дублей (у человека может быть несколько
   *  ролей). Регистратор в чат не входит (В2). */
  private membersOf(
    row: { executorId: string | null; resolverId: string | null },
    participants: readonly { userId: string }[],
  ): { userId: string; muted: boolean }[] {
    const userIds = [row.executorId, row.resolverId, ...participants.map((item) => item.userId)];
    return [...new Set(userIds)]
      .filter((userId): userId is string => Boolean(userId))
      .map((userId) => ({ userId, muted: false }));
  }

  refs(ids: readonly string[]): Promise<LetterRef[]> {
    return this.letters.refs(ids) as Promise<LetterRef[]>;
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
}
