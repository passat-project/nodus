import { Inject, Injectable } from '@nestjs/common';
import { Permission, type AbsenceViewerScope, type AuthUser } from '@nodus/contracts';

import {
  ORG_STRUCTURE_READER,
  type OrgStructureReader,
} from '../../core/ports/org-structure.port.js';

/** Чьи отсутствия ведёт сотрудник — считается один раз на запрос. Правила
 *  над областью (`canEditAbsence` и др.) — в контрактах: одна грамматика на
 *  сервер, моки веба и интерфейс. */
export type AbsenceScope = AbsenceViewerScope;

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
