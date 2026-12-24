import { ErrorCode, OUTGOING_FIELD_IDS } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import type { ProjectReader } from '../../projects/ports/project-reader.port.js';
import { dateOnly } from './letter-refs.js';

/** Собирает тему ответа по входящему: «На № … от … . <тема>» без лишних разделителей. */
export function buildReplySubject(target: {
  theirNumber: string | null;
  regNumber: string | null;
  theirDate: Date | null;
  regDate: Date | null;
  subject: string | null;
}): string {
  const num = target.theirNumber?.trim() || target.regNumber?.trim() || '';
  const dt = dateOnly(target.theirDate ?? target.regDate) ?? '';
  const prefix = num && dt ? `На № ${num} от ${dt}` : num ? `На № ${num}` : '';
  const base = target.subject?.trim() ?? '';
  const combined = prefix && base ? `${prefix}. ${base}` : prefix || base;
  return combined.slice(0, 500);
}

/** Извлекает дедуплицированный список UUID согласующих и подписантов из атрибутов письма. */
export function roundParticipantIdsFromCustomFields(
  customFields: Record<string, unknown> | null | undefined,
): string[] {
  if (!customFields) return [];
  const ids = new Set<string>();
  for (const fieldId of [OUTGOING_FIELD_IDS.approvers, OUTGOING_FIELD_IDS.signers]) {
    const raw = customFields[fieldId];
    if (Array.isArray(raw)) {
      for (const item of raw) {
        if (typeof item === 'string' && item.length > 0) ids.add(item);
      }
    }
  }
  return [...ids];
}

/**
 * Проверяет членство сотрудников в секретном проекте письма, не раскрывая `projectId`
 * и признак секретности в тексте/деталях ошибки, если проект скрыт от актёра.
 */
export async function assertProjectMembersMasked(
  projects: ProjectReader | undefined,
  projectId: string | null | undefined,
  userIds: readonly string[],
  tx?: TransactionClient,
  actor?: { id: string; permissions: readonly string[] },
): Promise<void> {
  if (!projectId || !projects || typeof projects.assertMembersAllowed !== 'function') return;
  if (userIds.length === 0) return;
  try {
    await projects.assertMembersAllowed(projectId, userIds, tx);
  } catch (error) {
    if (error instanceof DomainException && error.code === ErrorCode.PROJECT_TASK_MEMBERS_INVALID) {
      let hideProject = !actor;
      if (actor && typeof projects.viewScopeFor === 'function') {
        const scope = await projects.viewScopeFor(actor, tx);
        const normalizedProjectId = projectId.toLowerCase();
        hideProject = scope.hiddenProjectIds.some((id) => id.toLowerCase() === normalizedProjectId);
      }
      if (hideProject) {
        const details = (error.details ?? {}) as { userIds?: string[] };
        throw new DomainException(
          ErrorCode.PROJECT_TASK_MEMBERS_INVALID,
          'Selected users cannot be assigned to this letter',
          details.userIds ? { userIds: details.userIds } : undefined,
        );
      }
    }
    throw error;
  }
}
