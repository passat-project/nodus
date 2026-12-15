import { Inject, Injectable, Optional } from '@nestjs/common';
import { Permission, type AbsenceViewerScope, type AuthUser } from '@nodus/contracts';

import type { TransactionClient } from '../../core/database/transaction-runner.js';
import {
  ORG_STRUCTURE_READER,
  type OrgStructureReader,
} from '../../core/ports/org-structure.port.js';
import {
  ROLE_MEMBERSHIP_READER,
  type RoleMembershipReader,
} from '../../core/ports/role-membership.port.js';

/** Чьи отсутствия ведёт и согласует сотрудник — считается один раз на запрос. */
export type AbsenceScope = AbsenceViewerScope;

/** Снимок всех согласующих компании для быстрого O(1)-расчёта получателей в батче (#1485). */
export interface ApproverDirectory {
  /** Держатели `absence.approve` + `absence.manage` (согласуют по всей компании). */
  companyApproverIds: readonly string[];
  /** Держатели `absence.approve` + `absence.manage_subordinates` (без `manage`) и их подчинённые. */
  subordinateApprovers: ReadonlyMap<string, ReadonlySet<string>>;
}

/**
 * Права на отсутствия (I8, #1097, #1485):
 * - смотреть график могут все сотрудники с `directory.read`;
 * - вести — по `absence.manage` (всех) и `absence.manage_subordinates` (подчинённых);
 * - согласовывать — по `absence.approve` в пределах области ведения.
 */
@Injectable()
export class AbsenceAccessService {
  constructor(
    @Inject(ORG_STRUCTURE_READER) private readonly org: OrgStructureReader,
    @Optional() @Inject(ROLE_MEMBERSHIP_READER) private readonly roles?: RoleMembershipReader,
  ) {}

  /** Вычисляет область ведения и согласования текущего пользователя. */
  async scopeOf(actor: AuthUser): Promise<AbsenceScope> {
    const all = actor.permissions.includes(Permission.ABSENCE_MANAGE);
    const leads = !all && actor.permissions.includes(Permission.ABSENCE_MANAGE_SUBORDINATES);
    const canApprove = actor.permissions.includes(Permission.ABSENCE_APPROVE);
    const subordinateIds = leads ? await this.org.subordinateIds(actor.id) : [];
    return {
      actorId: actor.id,
      all,
      subordinateIds: new Set(subordinateIds),
      canApprove,
    };
  }

  /**
   * Собирает справочник всех согласующих компании за минимальное число запросов (#1485):
   * - держатели `ABSENCE_APPROVE ∩ ABSENCE_MANAGE` согласуют всех;
   * - держатели `(ABSENCE_APPROVE \ ABSENCE_MANAGE) ∩ ABSENCE_MANAGE_SUBORDINATES`
   *   согласуют своих подчинённых по `org.subordinateIds` (включая `department_deputies`).
   */
  async buildApproverDirectory(tx?: TransactionClient): Promise<ApproverDirectory> {
    if (!this.roles) {
      return { companyApproverIds: [], subordinateApprovers: new Map() };
    }
    const [approveHolders, manageHolders, subHolders] = await Promise.all([
      this.roles.holdersOf(Permission.ABSENCE_APPROVE, tx),
      this.roles.holdersOf(Permission.ABSENCE_MANAGE, tx),
      this.roles.holdersOf(Permission.ABSENCE_MANAGE_SUBORDINATES, tx),
    ]);
    const manageAllSet = new Set(manageHolders.map((h) => h.id));
    const manageSubSet = new Set(subHolders.map((h) => h.id));

    const companyApproverIds: string[] = [];
    const subordinateApproverIds: string[] = [];
    for (const holder of approveHolders) {
      if (manageAllSet.has(holder.id)) {
        companyApproverIds.push(holder.id);
      } else if (manageSubSet.has(holder.id)) {
        subordinateApproverIds.push(holder.id);
      }
    }

    const subordinateApprovers = new Map<string, ReadonlySet<string>>();
    if (subordinateApproverIds.length > 0) {
      const lists = await Promise.all(
        subordinateApproverIds.map(
          async (approverId) =>
            [approverId, new Set(await this.org.subordinateIds(approverId, tx))] as const,
        ),
      );
      for (const [approverId, ids] of lists) {
        subordinateApprovers.set(approverId, ids);
      }
    }
    return { companyApproverIds, subordinateApprovers };
  }

  /** Возвращает ID всех активных согласующих для конкретного сотрудника из готового справочника. */
  approversForUser(
    directory: ApproverDirectory,
    userId: string,
    excludeUserId?: string | null,
  ): string[] {
    const result = new Set<string>();
    for (const id of directory.companyApproverIds) {
      if (id !== excludeUserId) result.add(id);
    }
    for (const [approverId, subordinates] of directory.subordinateApprovers) {
      if (approverId !== excludeUserId && subordinates.has(userId)) {
        result.add(approverId);
      }
    }
    return [...result];
  }

  /** Удобная обёртка для одиночной мутации: собрать получателей кадровых уведомлений по сотруднику. */
  async resolveApproverRecipients(
    userId: string,
    excludeUserId?: string | null,
    tx?: TransactionClient,
  ): Promise<string[]> {
    const directory = await this.buildApproverDirectory(tx);
    return this.approversForUser(directory, userId, excludeUserId);
  }
}
