import { Inject, Injectable } from '@nestjs/common';
import { ABSENCE_TYPES, Permission, type AbsenceType, type AuthUser } from '@nodus/contracts';

import {
  ORG_STRUCTURE_READER,
  type OrgStructureReader,
} from '../../core/ports/org-structure.port.js';

/** Чьи отсутствия ведёт сотрудник — считается один раз на запрос. */
export interface AbsenceScope {
  actorId: string;
  /** Ведёт отсутствия всех (отдел кадров). */
  all: boolean;
  /** Подчинённые по оргструктуре — если выдано право вести их отсутствия. */
  subordinateIds: ReadonlySet<string>;
}

interface AbsenceOwnership {
  userId: string;
  type: AbsenceType;
  createdById: string | null;
}

/** Ведёт ли сотрудник отсутствия этого человека (кадры или руководитель). */
export function canManageAbsencesOf(scope: AbsenceScope, userId: string): boolean {
  return scope.all || scope.subordinateIds.has(userId);
}

/** Видит ли причину без маски и комментарий: ведущий или сам сотрудник. */
export function canSeeAbsenceDetails(scope: AbsenceScope, userId: string): boolean {
  return canManageAbsencesOf(scope, userId) || scope.actorId === userId;
}

/**
 * Может ли править и удалять запись: ведущий — любую запись своих людей;
 * сам сотрудник — только своё отсутствие, которое сам и внёс, и только с
 * причиной, доступной для самостоятельного ввода (запись кадров о его
 * отпуске или прогуле он не меняет).
 */
export function canEditAbsence(scope: AbsenceScope, absence: AbsenceOwnership): boolean {
  if (canManageAbsencesOf(scope, absence.userId)) return true;
  return (
    absence.userId === scope.actorId &&
    absence.createdById === scope.actorId &&
    ABSENCE_TYPES[absence.type].selfService
  );
}

/**
 * Права на отсутствия (I8): смотреть график могут все, вести — по двум
 * правам каталога. Подчинённость считает порт оргструктуры (ADR-0012).
 */
@Injectable()
export class AbsenceAccessService {
  constructor(@Inject(ORG_STRUCTURE_READER) private readonly org: OrgStructureReader) {}

  async scopeOf(actor: AuthUser): Promise<AbsenceScope> {
    const all = actor.permissions.includes(Permission.ABSENCE_MANAGE);
    const leads = !all && actor.permissions.includes(Permission.ABSENCE_MANAGE_SUBORDINATES);
    const subordinateIds = leads ? await this.org.subordinateIds(actor.id) : [];
    return { actorId: actor.id, all, subordinateIds: new Set(subordinateIds) };
  }
}
