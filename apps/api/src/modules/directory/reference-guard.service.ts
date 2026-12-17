import { Injectable } from '@nestjs/common';
import { ErrorCode } from '@nodus/contracts';

import type { TransactionClient } from '../../core/database/transaction-runner.js';
import { DomainException } from '../../core/errors/domain-exception.js';
import { DepartmentsRepository } from './departments.repository.js';
import { PositionsRepository } from './positions.repository.js';
import { UsersRepository } from './users.repository.js';

/** Вид структуры: должности и подразделения живут в двух деревьях (ADR-0001). */
type OrgUnitKind = 'management' | 'legal';

type ReferenceReason = 'not_found' | 'inactive' | 'kind_mismatch';

/**
 * Проверки ссылок оргструктуры (#441): руководитель и зам подразделения,
 * подразделение/должность/руководитель сотрудника. Ссылка обязана указывать на
 * существующий активный объект нужного вида структуры — иначе висячие связи
 * (дерево показывает `headName: null`, а данные выглядят назначенными).
 * Отказ — `400 DIRECTORY_REFERENCE_INVALID` (`details { field, reason }`).
 * null/undefined — «не задано/очистить», проверки нет.
 */
@Injectable()
export class ReferenceGuard {
  constructor(
    private readonly users: UsersRepository,
    private readonly departments: DepartmentsRepository,
    private readonly positions: PositionsRepository,
  ) {}

  /** Advisory-лок дерева оргструктуры (#1639): сериализует создание/приглашение с переносом узлов. */
  async lockDepartmentTree(tx: TransactionClient): Promise<void> {
    await this.departments.lockTree(tx);
  }

  /** Активный сотрудник (руководитель/зам подразделения, managerId). */
  async ensureActiveUser(
    id: string | null | undefined,
    field: string,
    tx?: TransactionClient,
  ): Promise<void> {
    if (id === null || id === undefined) return;
    const user = await this.users.findRef(id, tx);
    if (!user) this.fail(field, 'not_found');
    if (user.status !== 'active') this.fail(field, 'inactive');
  }

  /** Пачка активных сотрудников (заместители подразделения, #817): первый
   *  неактивный/несуществующий — отказ с тем же `details { field, reason }`. */
  async ensureActiveUsers(
    ids: readonly string[],
    field: string,
    tx?: TransactionClient,
  ): Promise<void> {
    for (const id of ids) {
      await this.ensureActiveUser(id, field, tx);
    }
  }

  /** Активное подразделение нужного вида структуры (родитель узла, подразделение сотрудника). */
  async ensureDepartment(
    id: string | null | undefined,
    kind: OrgUnitKind,
    field: string,
    tx?: TransactionClient,
  ): Promise<void> {
    if (id === null || id === undefined) return;
    const department = await this.departments.findRef(id, tx);
    if (!department) this.fail(field, 'not_found');
    if (!department.isActive) this.fail(field, 'inactive');
    if (department.kind !== kind) this.fail(field, 'kind_mismatch');
  }

  /** Должность нужного вида структуры (должность сотрудника). Удаление
   *  строки жёсткое (#768): «неактивных» должностей не бывает — только
   *  существующие или отсутствующие. */
  async ensurePosition(
    id: string | null | undefined,
    kind: OrgUnitKind,
    field: string,
    tx?: TransactionClient,
  ): Promise<void> {
    if (id === null || id === undefined) return;
    const position = await this.positions.findRef(id, tx);
    if (!position) this.fail(field, 'not_found');
    if (position.kind !== kind) this.fail(field, 'kind_mismatch');
  }

  /** Замки строк должностей перед проверкой ссылок (#768): параллельное
   *  удаление должности ждёт коммита назначения и затем видит её держателя;
   *  порядок захватов — по id (`lockMany`), встречные назначения без дедлока. */
  async lockPositions(
    ids: ReadonlyArray<string | null | undefined>,
    tx: TransactionClient,
  ): Promise<void> {
    const list = ids.filter((id): id is string => typeof id === 'string');
    if (list.length === 0) return;
    await this.positions.lockMany(list, tx);
  }

  private fail(field: string, reason: ReferenceReason): never {
    throw new DomainException(
      ErrorCode.DIRECTORY_REFERENCE_INVALID,
      'Directory reference is invalid',
      {
        field,
        reason,
      },
    );
  }
}
