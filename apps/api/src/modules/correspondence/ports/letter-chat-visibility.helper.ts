import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { FeatureFlagService } from '../../../core/feature-flags/feature-flag.service.js';
import type { ProjectReader } from '../../projects/ports/project-reader.port.js';
import { canInviteLetterParticipants, canViewLetter } from '../access/letter-access.js';
import { isLetterHiddenBySecretProject } from '../access/letter-secret-project-access.js';
import type { LettersRepository } from '../letters/letters.repository.js';
import type { LetterViewer } from './letter-chat-reader.port.js';

/** Проверяет видимость письма для чата/обратных ссылок с учётом закрытого проекта (свежее чтение, #2038). */
export async function canViewLetterForChat(
  letters: LettersRepository,
  projects: ProjectReader | undefined,
  letterId: string,
  viewer: LetterViewer,
): Promise<boolean> {
  const row = await letters.findDetailById(letterId);
  if (!row || row.deletedAt !== null) return false;
  if (await isLetterHiddenBySecretProject(viewer, row.projectId, projects, undefined, true)) {
    return false;
  }
  const needParticipants =
    row.confidential || (row.direction === 'outgoing' && row.registeredAt === null);
  const participants = needParticipants
    ? new Set((await letters.participants(letterId)).map((item) => item.userId))
    : undefined;
  return canViewLetter(viewer, row, participants);
}

/** Проверяет право приглашать наблюдателей в письмо с учётом закрытого проекта (#2038). */
export async function canInviteLetterObservers(
  letters: LettersRepository,
  projects: ProjectReader | undefined,
  letterId: string,
  viewer: LetterViewer,
): Promise<boolean> {
  const row = await letters.findDetailById(letterId);
  if (!row || row.deletedAt !== null) return false;
  if (await isLetterHiddenBySecretProject(viewer, row.projectId, projects, undefined, true)) {
    return false;
  }
  const needParticipants =
    row.confidential || (row.direction === 'outgoing' && row.registeredAt === null);
  const participants = needParticipants
    ? new Set((await letters.participants(letterId)).map((item) => item.userId))
    : undefined;
  if (!canViewLetter(viewer, row, participants)) return false;
  return canInviteLetterParticipants(viewer, row, 'observer');
}

/** Возвращает видимые сотруднику id писем проекта с проверкой доступа к закрытому проекту (#2038). */
export async function loadVisibleLetterIdsInProject(
  prisma: Pick<TransactionClient, 'letter'> | undefined,
  flags: FeatureFlagService | undefined,
  projects: ProjectReader | undefined,
  viewer: LetterViewer,
  projectId: string,
  onlyIds?: readonly string[],
): Promise<string[]> {
  if (!prisma) return [];
  if (onlyIds !== undefined && onlyIds.length === 0) return [];
  if (flags && !(await flags.isEnabled('correspondence'))) return [];
  if (await isLetterHiddenBySecretProject(viewer, projectId, projects, undefined, true)) {
    return [];
  }
  const rows = await prisma.letter.findMany({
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
