import { ErrorCode, type AuthUser } from '@nodus/contracts';

import type { TransactionClient } from '../../core/database/transaction-runner.js';
import { DomainException } from '../../core/errors/domain-exception.js';
import type { ProjectsService } from './projects.service.js';

/**
 * Гард мутаций структуры (#467): права = правке полей проекта (руководство
 * или project.manage, ProjectsService.loadForManage); архивный проект
 * заморожен — узлы не меняются (400). Общий для сервиса структуры и сервиса
 * переносов — инвариант один, точка одна.
 */
export async function loadForStructureManage(
  projects: ProjectsService,
  user: AuthUser,
  projectId: string,
) {
  const { row } = await projects.loadForManage(user, projectId);
  if (row.status === 'archived') {
    throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Project is archived', { projectId });
  }
  return { row };
}

/** Аудитория WS-доставки событий узлов проекта: участники проекта плюс актор (#1454). */
export async function nodeAudienceOf(
  formulaEvents: { audienceOf(tx: TransactionClient, projectId: string): Promise<string[]> },
  tx: TransactionClient,
  projectId: string,
  actorId: string,
): Promise<string[]> {
  return [...new Set([...(await formulaEvents.audienceOf(tx, projectId)), actorId])];
}
