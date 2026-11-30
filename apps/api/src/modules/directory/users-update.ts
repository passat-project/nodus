import type { AuthUser, CustomFieldValues, UpdateUserDto, UserCard } from '@nodus/contracts';
import { DIRECTORY_EVENTS, ErrorCode, SystemRole } from '@nodus/contracts';

import { Prisma } from '../../generated/prisma/client.js';
import type { TransactionRunner } from '../../core/database/transaction-runner.js';
import { DomainException } from '../../core/errors/domain-exception.js';
import type { EventBus } from '../../core/events/event-bus.js';
import type { CustomFieldRegistry } from '../custom-fields/ports/custom-field-registry.port.js';
import type { DepartmentsRepository } from './departments.repository.js';
import type { ManagerDerivationService } from './manager-derivation.service.js';
import type { ReferenceGuard } from './reference-guard.service.js';
import type { RoleAssignmentGuard } from './role-assignment-guard.service.js';
import type { RolesRepository } from './roles.repository.js';
import { buildDisplayName, toUserCard } from './user-dto.js';
import { cardWithRefs } from './users-custom-fields.js';
import { assertRolesExist } from './users-profile.js';
import { emitAccessChanged } from './users-deactivation.js';
import type { UsersRepository } from './users.repository.js';
import { transferUserToDepartment } from './users-transfer.js';
import { adminRoleOf } from './users-lifecycle.js';

/**
 * Правка карточки администратором (#923/#814): вынесено из `UsersService`
 * (I5). Перевод, роли, орг-ссылки, дисплей-имя и кастомные атрибуты — одна
 * транзакция; события — одно на запрос; порог файла — users.service.ts.
 */

export interface UpdateUserDeps {
  users: UsersRepository;
  roles: RolesRepository;
  tx: TransactionRunner;
  eventBus: EventBus;
  guard: RoleAssignmentGuard;
  references: ReferenceGuard;
  departments: DepartmentsRepository;
  managers: ManagerDerivationService;
  fields: CustomFieldRegistry;
  avatarUrlOf: (fileId: string | null) => string | null;
}

export async function updateUserOf(
  id: string,
  dto: UpdateUserDto,
  actor: AuthUser,
  deps: UpdateUserDeps,
): Promise<UserCard> {
  const before = await deps.users.findCardById(id);
  if (!before) {
    throw DomainException.notFound('User not found');
  }
  if (before.status === 'invited' && dto.roleIds !== undefined) {
    // Роль до активации не выдаётся (#101): базовую «Сотрудник» привязывает
    // принятие приглашения, остальные права — после входа.
    throw new DomainException(ErrorCode.CONFLICT, 'Invited user cannot receive roles');
  }
  if (dto.roleIds) {
    await assertRolesExist(deps.roles, dto.roleIds);
  }
  const names = {
    lastName: dto.lastName ?? before.lastName,
    firstName: dto.firstName ?? before.firstName,
    middleName: dto.middleName === undefined ? before.middleName : dto.middleName,
  };
  // displayName — денормализация ФИО: пишем его только когда ФИО реально
  // прислали. Иначе правка «город/ставка» из устаревшего снимка `before`
  // откатывала бы имя, изменённое параллельной транзакцией (#923).
  const namesProvided =
    dto.lastName !== undefined || dto.firstName !== undefined || dto.middleName !== undefined;
  // #814: customFields — не колонка «как есть», а патч значений под
  // валидацией реестра; в сырой `users.update` он не попадает (C18).
  const { roleIds, departmentId, customFields, ...fields } = dto;

  await deps.tx.run(async (tx) => {
    // #946: перевод карточкой сериализуется advisory-локом дерева с
    // назначением главы/зама — иначе встречные переводы/назначения одного
    // сотрудника могли бы оставить руководящую роль в чужом узле.
    if (departmentId !== undefined) await deps.departments.lockTree(tx);
    // #946: целевой узел — под FOR UPDATE до проверки активности: архивация
    // не закоммитится между чтением isActive и записью department_id
    // (порядок замков tree → node → users), TOCTOU «перевод в архивный узел» закрыт.
    if (departmentId !== undefined && departmentId !== null) {
      await deps.departments.lockForUpdate(departmentId, tx);
    }
    // Ссылки оргструктуры (#441): undefined — не трогаем, null — очистка.
    // Внутри транзакции — без окна TOCTOU между проверкой и записью.
    // Руководитель здесь не принимается (#923): производное поле, ниже
    // пересчитывается от подразделения (циклы при этом невозможны — обход
    // всегда идёт вверх по дереву и пропускает самого сотрудника).
    await deps.references.ensureDepartment(dto.departmentId, 'management', 'departmentId', tx);
    // Замки должностей до проверки: удаление должности ждёт коммита назначения.
    await deps.references.lockPositions([dto.positionId, dto.legalPositionId], tx);
    await deps.references.ensurePosition(dto.positionId, 'management', 'positionId', tx);
    await deps.references.ensureDepartment(dto.legalDepartmentId, 'legal', 'legalDepartmentId', tx);
    await deps.references.ensurePosition(dto.legalPositionId, 'legal', 'legalPositionId', tx);
    // Замок строки admin (#490): решение о «последнем администраторе» —
    // по составу, прочитанному ПОД замком, не по снимку вне транзакции
    // (иначе параллельная выдача роли проходит мимо защиты).
    let adminRoleId: string | null = null;
    if (roleIds !== undefined) {
      const lockedId = await deps.roles.lockByCodeForUpdate(SystemRole.ADMIN, tx);
      if (lockedId !== null) {
        const current = (await deps.users.findCardById(id, tx))!;
        const adminRole = adminRoleOf(current);
        if (adminRole !== null && !roleIds.includes(adminRole.id)) {
          adminRoleId = adminRole.id;
        }
      }
    }
    // Кастомные атрибуты (#814): read-modify-write JSONB — только под локом
    // строки сотрудника, иначе два параллельных PATCH теряли ключи (C2), а
    // PATCH против удаления определения оставлял осиротевший ключ (C1).
    // Порядок локов: tree → department → positions → adminRole → registry
    // (431,0) → user — встречного порядка нет (definitions.service.remove
    // держит реестр, строки users не берёт).
    let nextCustomFields: CustomFieldValues | undefined;
    if (customFields !== undefined) {
      await deps.fields.lockRegistry(tx);
      await deps.users.lockForUpdate(id, tx);
      const fresh = (await deps.users.findCardById(id, tx))!;
      const prepared = await deps.fields.prepareUpdate(
        {
          current: (fresh.customFields ?? {}) as CustomFieldValues,
          patch: customFields,
          actor,
          target: { kind: 'employee' },
        },
        tx,
      );
      nextCustomFields = prepared.next;
    }
    // #923/#946: один сотрудник — одно место в управленческой структуре.
    // Перевод — общее транзакционное ядро (снятие роли старого узла, запись
    // подразделения, пересчёт руководителя, bind, отзыв токенов); событие
    // `user.updated` здесь одно на запрос — ядро его не дублирует.
    if (departmentId !== undefined) {
      const moved = await transferUserToDepartment(
        {
          userId: id,
          departmentId,
          actor,
          changedFields: Object.keys(dto),
          emitUserUpdated: false,
        },
        tx,
        {
          users: deps.users,
          departments: deps.departments,
          managers: deps.managers,
          guard: deps.guard,
          eventBus: deps.eventBus,
        },
      );
      // Повторная установка того же подразделения — no-op для ролей и
      // событий, но производный руководитель пересчитывается (поведение
      // карточки до #946): поле могло устареть после параллельной правки.
      if (!moved) await deps.managers.recomputeUsers([id], tx);
    }
    await deps.users.update(
      id,
      {
        ...fields,
        ...(nextCustomFields !== undefined
          ? { customFields: nextCustomFields as Prisma.InputJsonValue }
          : {}),
        ...(namesProvided ? { displayName: buildDisplayName(names) } : {}),
      },
      tx,
    );
    if (roleIds) {
      // bind/отзыв — по снимку «до» ЯВНОЙ смены набора ролей: роли от
      // подразделения уже проверены и отозваны ядром перевода выше.
      const beforeRoleIds = await deps.guard.effectiveRoleIds(id, tx);
      await deps.users.setRoles(id, roleIds, tx);
      await deps.guard.assertEffectiveRolesHeld(actor, id, beforeRoleIds, tx);
      // #923/AUD-002: состав действующих ролей изменился — access-токены
      // сотрудника обесцениваются (права из JWT не живут до TTL, #866).
      await emitAccessChanged(tx, id, beforeRoleIds, actor.id, {
        guard: deps.guard,
        eventBus: deps.eventBus,
      });
    }
    if (
      adminRoleId !== null &&
      (await deps.roles.countActiveDirectMembers(adminRoleId, tx)) === 0
    ) {
      throw new DomainException(ErrorCode.ROLE_LAST_ADMIN, 'Last administrator', {
        roleId: adminRoleId,
      });
    }
    await deps.eventBus.emit(
      tx,
      DIRECTORY_EVENTS.USER_UPDATED,
      { userId: id, changedFields: Object.keys(dto) },
      { actorId: actor.id, aggregateType: 'user', aggregateId: id },
    );
  });
  // Ответ собирается ПОСЛЕ коммита: `cardWithRefs` ходит в реестр и в
  // справочники за именами ссылок, и внутри транзакции эти чтения занимали бы
  // второе соединение пула, пока держится глобальный advisory-лок реестра
  // (очередь параллельных PATCH могла выесть весь пул — security-аудит #814).
  const updated = (await deps.users.findCardById(id))!;
  return cardWithRefs(toUserCard(updated, deps.avatarUrlOf), deps.fields, actor);
}
