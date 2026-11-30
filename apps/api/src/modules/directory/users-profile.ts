import {
  DIRECTORY_EVENTS,
  ErrorCode,
  type CustomFieldValues,
  type UpdateMyProfileDto,
  type UserCard,
} from '@nodus/contracts';

import { Prisma } from '../../generated/prisma/client.js';
import { DomainException } from '../../core/errors/domain-exception.js';
import type { EventBus } from '../../core/events/event-bus.js';
import type { TransactionRunner } from '../../core/database/transaction-runner.js';
import type { CustomFieldRegistry } from '../custom-fields/ports/custom-field-registry.port.js';
import type { ProjectActor } from '../projects/ports/project-reader.port.js';
import type { RolesRepository } from './roles.repository.js';
import { buildDisplayName, toUserCard } from './user-dto.js';
import { cardWithRefs } from './users-custom-fields.js';
import type { UsersRepository } from './users.repository.js';

/**
 * Профиль сотрудника и проверка ролей (#919): правка своих полей и
 * существование ролей. Вынесено из `users.service.ts` (I5); транзакция и
 * событие — в одной точке, как и было.
 */

export interface ProfileDeps {
  users: UsersRepository;
  tx: TransactionRunner;
  eventBus: EventBus;
  avatarUrlOf: (fileId: string | null) => string | null;
  /** Реестр атрибутов (#814): имена ссылок значений в ответе PATCH /me. */
  registry: CustomFieldRegistry;
}

/** Правка своего профиля (#923/#814): только разрешённые поля по strict-allowlist,
 *  displayName пересчитывается из ФИО, событие — в той же транзакции.
 *  Свои значения кастомных атрибутов — через реестр под локом реестра и
 *  строки сотрудника: read-modify-write JSONB без лока терял параллельные
 *  ключи, а патч против удаления определения оставлял осиротевший ключ. */
export async function updateMyProfileOf(
  userId: string,
  dto: UpdateMyProfileDto,
  actor: ProjectActor,
  deps: ProfileDeps,
): Promise<UserCard> {
  const before = await deps.users.findCardById(userId);
  if (!before) {
    throw DomainException.notFound('User not found');
  }
  const names = {
    lastName: dto.lastName ?? before.lastName,
    firstName: dto.firstName ?? before.firstName,
    middleName: dto.middleName === undefined ? before.middleName : dto.middleName,
  };
  // displayName пересчитывается только при присланном ФИО: правка контактов не
  // должна откатывать имя, изменённое параллельно из устаревшего снимка (#923).
  const namesProvided =
    dto.lastName !== undefined || dto.firstName !== undefined || dto.middleName !== undefined;
  // #814: customFields — не колонка «как есть», а патч значений под
  // валидацией реестра; в сырой `users.update` он не попадает.
  const { customFields, ...fields } = dto;
  return deps.tx.run(async (tx) => {
    // Порядок локов — как у карточки администратора: registry (431,0) → user.
    let nextCustomFields: CustomFieldValues | undefined;
    if (customFields !== undefined) {
      await deps.registry.lockRegistry(tx);
      await deps.users.lockForUpdate(userId, tx);
      const fresh = (await deps.users.findCardById(userId, tx))!;
      const prepared = await deps.registry.prepareUpdate(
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
    // displayName — денормализация ФИО для всех ~40 мест UI: смена имени в
    // профиле обязана обновить топбар и списки (событие ниже).
    await deps.users.update(
      userId,
      {
        ...fields,
        ...(nextCustomFields !== undefined
          ? { customFields: nextCustomFields as Prisma.InputJsonValue }
          : {}),
        ...(namesProvided ? { displayName: buildDisplayName(names) } : {}),
      },
      tx,
    );
    await deps.eventBus.emit(
      tx,
      DIRECTORY_EVENTS.USER_UPDATED,
      { userId, changedFields: Object.keys(dto) },
      { actorId: userId, aggregateType: 'user', aggregateId: userId },
    );
    return cardWithRefs(
      toUserCard((await deps.users.findCardById(userId, tx))!, deps.avatarUrlOf),
      deps.registry,
      actor,
    );
  });
}

/** Роли из тела запроса должны существовать (иначе 400 с перечнем). */
export async function assertRolesExist(
  roles: RolesRepository,
  roleIds: readonly string[],
): Promise<void> {
  if (roleIds.length === 0) return;
  const found = await roles.countByIds([...roleIds]);
  if (found !== roleIds.length) {
    throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Unknown role ids', { roleIds });
  }
}
