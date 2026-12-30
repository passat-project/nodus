import { Injectable } from '@nestjs/common';

import { PrismaService } from '../../../core/database/prisma.service.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';

/**
 * Репозиторий мутаций вложений письма (#464): добавление, поиск и удаление
 * основного документа черновика, приложений и скана бумажной подписи.
 * Вынесен из `LettersRepository` по I5 (лимит размера файла).
 */
@Injectable()
export class LetterAttachmentsRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Вложение письма по id (проверка принадлежности перед удалением). */
  findById(letterId: string, attachmentId: string, tx?: TransactionClient) {
    return (tx ?? this.prisma).letterAttachment.findFirst({
      where: { id: attachmentId, letterId },
    });
  }

  /** Добавить вложение в письмо (документ черновика, приложение или скан). */
  add(
    tx: TransactionClient,
    data: { letterId: string; fileId: string; role: string; sortOrder: number },
  ) {
    return tx.letterAttachment.create({ data });
  }

  /** Удалить строку вложения письма по id. */
  async delete(tx: TransactionClient, attachmentId: string): Promise<void> {
    await tx.letterAttachment.delete({ where: { id: attachmentId } });
  }

  /** Удалить вложения указанной роли у письма (замена `main` или `signed_scan`). */
  async deleteByRole(tx: TransactionClient, letterId: string, role: string): Promise<string[]> {
    const existing = await tx.letterAttachment.findMany({
      where: { letterId, role },
      select: { id: true, fileId: true },
    });
    if (existing.length > 0) {
      await tx.letterAttachment.deleteMany({
        where: { id: { in: existing.map((item) => item.id) } },
      });
    }
    return existing.map((item) => item.fileId);
  }

  /** Письма, в которых лежит файл, — видимость и заморозка для контрибьютора
   *  прав файлов (#55, #461, #464). Состав участников читается для
   *  конфиденциальных и для исходящих (в черновике правка разрешена автору и
   *  участникам обсуждения). */
  async visibilityByFile(
    fileId: string,
    tx?: TransactionClient,
  ): Promise<
    {
      direction: string;
      systemState: string;
      createdBy: string;
      registeredAt: Date | null;
      deletedAt: Date | null;
      confidential: boolean;
      projectId: string | null;
      registrarId: string | null;
      addresseeId: string | null;
      executorId: string | null;
      resolverId: string | null;
      signedById: string | null;
      participants: string[];
      discussionParticipants: string[];
    }[]
  > {
    const db = tx ?? this.prisma;
    const rows = await db.letterAttachment.findMany({
      where: { fileId },
      select: {
        letter: {
          select: {
            id: true,
            direction: true,
            systemState: true,
            createdBy: true,
            registeredAt: true,
            deletedAt: true,
            confidential: true,
            projectId: true,
            registrarId: true,
            addresseeId: true,
            executorId: true,
            resolverId: true,
            signedById: true,
          },
        },
      },
    });
    const needIds = rows
      .filter((row) => row.letter.confidential || row.letter.direction === 'outgoing')
      .map((row) => row.letter.id);
    const participants =
      needIds.length > 0
        ? await db.letterParticipant.findMany({
            where: { letterId: { in: needIds } },
            select: { letterId: true, userId: true, role: true },
          })
        : [];
    return rows.map(({ letter }) => ({
      direction: letter.direction,
      systemState: letter.systemState,
      createdBy: letter.createdBy,
      registeredAt: letter.registeredAt,
      deletedAt: letter.deletedAt,
      confidential: letter.confidential,
      projectId: letter.projectId,
      registrarId: letter.registrarId,
      addresseeId: letter.addresseeId,
      executorId: letter.executorId,
      resolverId: letter.resolverId,
      signedById: letter.signedById,
      participants: participants
        .filter((participant) => participant.letterId === letter.id)
        .map((participant) => participant.userId),
      discussionParticipants: participants
        .filter(
          (participant) => participant.letterId === letter.id && participant.role === 'participant',
        )
        .map((participant) => participant.userId),
    }));
  }

  /** Батчево возвращает поля приватности писем по списку `fileIds` (без N+1, W11-08, #1709). */
  async textPrivacyByFileIds(
    fileIds: readonly string[],
    tx?: TransactionClient,
  ): Promise<
    {
      fileId: string;
      deletedAt: Date | null;
      confidential: boolean;
      projectId: string | null;
    }[]
  > {
    const unique = [...new Set(fileIds)];
    if (unique.length === 0) return [];
    const rows = await (tx ?? this.prisma).letterAttachment.findMany({
      where: { fileId: { in: unique } },
      select: {
        fileId: true,
        letter: {
          select: {
            deletedAt: true,
            confidential: true,
            projectId: true,
          },
        },
      },
    });
    return rows.map((row) => ({
      fileId: row.fileId,
      deletedAt: row.letter.deletedAt,
      confidential: row.letter.confidential,
      projectId: row.letter.projectId,
    }));
  }

  /** Возвращает уникальные `fileId` вложений всех писем указанного проекта (ADR-0050, #1709). */
  async findFileIdsByProjectId(projectId: string, tx?: TransactionClient): Promise<string[]> {
    const rows = await (tx ?? this.prisma).letterAttachment.findMany({
      where: { letter: { projectId } },
      select: { fileId: true },
      distinct: ['fileId'],
    });
    return rows.map((row) => row.fileId);
  }

  /** Возвращает уникальные `fileId` вложений указанного письма (ADR-0050, #1709). */
  async findFileIdsByLetterId(letterId: string, tx?: TransactionClient): Promise<string[]> {
    const rows = await (tx ?? this.prisma).letterAttachment.findMany({
      where: { letterId },
      select: { fileId: true },
      distinct: ['fileId'],
    });
    return rows.map((row) => row.fileId);
  }

  /**
   * Живые неконфиденциальные письма проекта (keyset-пагинация по `id`, #2038).
   * Используется при переводе проекта `open → secret` для батчевого включения `confidential: true`.
   */
  async findNonConfidentialLetterIdsByProjectId(
    projectId: string,
    opts?: { afterId?: string; take?: number },
    tx?: TransactionClient,
  ): Promise<string[]> {
    const rows = await (tx ?? this.prisma).letter.findMany({
      where: {
        projectId,
        deletedAt: null,
        confidential: false,
        ...(opts?.afterId ? { id: { gt: opts.afterId } } : {}),
      },
      select: { id: true },
      orderBy: { id: 'asc' },
      take: opts?.take ?? 25,
    });
    return rows.map((row) => row.id);
  }
}
