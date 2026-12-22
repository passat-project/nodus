import { Injectable, Optional } from '@nestjs/common';

import { PrismaService } from '../../../core/database/prisma.service.js';
import { canViewLetter } from '../access/letter-access.js';
import { LettersRepository } from '../letters/letters.repository.js';
import type { LetterVisibilityReader, LetterVisibilityViewer } from './letter-visibility.port.js';

/**
 * Реализация порта видимости писем (#461, Р4): та же функция `canViewLetter`,
 * что у карточки и реестра, — счётчик CRM не расходится со вкладкой
 * «Письма». Конфиденциальные строки проверяются по составу обсуждения
 * (один батч-запрос участников).
 */
@Injectable()
export class LetterVisibilityProvider implements LetterVisibilityReader {
  constructor(
    private readonly letters: LettersRepository,
    @Optional() private readonly prisma?: PrismaService,
  ) {}

  async visibleLetterIds(
    letterIds: readonly string[],
    viewer: LetterVisibilityViewer,
    opts: { includeDeleted?: boolean } = {},
  ): Promise<ReadonlySet<string>> {
    const rows = await this.letters.visibilityRows(letterIds);
    // Участники нужны для конфиденциальных писем и незарегистрированных исходящих (#464).
    const needParticipantsIds = rows
      .filter(
        (row) => row.confidential || (row.direction === 'outgoing' && row.registeredAt === null),
      )
      .map((row) => row.id);
    const participants = await this.letters.participantsOf(needParticipantsIds);
    // Группируем участников по id письма за один проход (O(N+M), аудит PERF-03),
    // чтобы не фильтровать весь массив заново на каждой строке письма.
    const participantsByLetter = new Map<string, Set<string>>();
    for (const participant of participants) {
      let members = participantsByLetter.get(participant.letterId);
      if (!members) {
        members = new Set<string>();
        participantsByLetter.set(participant.letterId, members);
      }
      members.add(participant.userId);
    }
    const emptyMembers = new Set<string>();
    const visible = new Set<string>();
    for (const row of rows) {
      // Надгробия не считаются: число совпадает со списком (Р13, #461).
      // Исключение — «была видима до удаления» для плашки значения-ссылки
      // (#631 Р5): доступ проверяется тем же правилом, оракула нет.
      if (!opts.includeDeleted && row.deletedAt !== null) continue;
      const members = participantsByLetter.get(row.id) ?? emptyMembers;
      if (canViewLetter(viewer, row, members)) visible.add(row.id);
    }
    return visible;
  }

  /** Проверяет доступ к одному письму сразу для списка сотрудников (один батч-запрос к БД). */
  async visibleViewerIdsForLetter(
    letterId: string,
    viewers: readonly LetterVisibilityViewer[],
  ): Promise<ReadonlySet<string>> {
    const allowed = new Set<string>();
    if (viewers.length === 0) return allowed;
    const [row] = await this.letters.visibilityRows([letterId]);
    if (!row || row.deletedAt !== null) return allowed;
    const needParticipants =
      row.confidential || (row.direction === 'outgoing' && row.registeredAt === null);
    const participants = needParticipants ? await this.letters.participantsOf([letterId]) : [];
    const members = new Set(participants.map((p) => p.userId));
    for (const viewer of viewers) {
      if (canViewLetter(viewer, row, members)) allowed.add(viewer.id);
    }
    return allowed;
  }

  /** Проверяет наличие ссылок на контрагента в любых живых письмах (вкл. черновики) и приложенных ссылках. */
  async hasCounterpartyReferences(counterpartyId: string): Promise<boolean> {
    if (!this.prisma) return false;
    const direct = await this.prisma.letter.findFirst({
      where: { counterpartyId, deletedAt: null },
      select: { id: true },
    });
    if (direct) return true;
    const attached = await this.prisma.letterAttachedRef.findFirst({
      where: {
        counterpartyId,
        letter: { deletedAt: null },
      },
      select: { id: true },
    });
    return attached !== null;
  }
}
