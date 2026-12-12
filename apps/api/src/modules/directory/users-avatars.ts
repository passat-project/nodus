import type { Readable } from 'node:stream';
import { DIRECTORY_EVENTS, type UserCard } from '@nodus/contracts';

import type { TransactionRunner } from '../../core/database/transaction-runner.js';
import { DomainException } from '../../core/errors/domain-exception.js';
import type { EventBus } from '../../core/events/event-bus.js';
import type { AvatarProcessor } from '../../core/ports/avatar-processor.port.js';
import type { FileStorage } from '../../core/ports/file-storage.port.js';
import { toUserCard } from './user-dto.js';
import type { UsersRepository } from './users.repository.js';

/**
 * Аватар профиля — только СВОЙ (#186): чужие карточки просмотр. Квадратизация
 * идёт конвейером модуля files (sharp WebP ≤640), на сотрудника вешается
 * fileId деривата; событие `directory.user.updated` обновляет имя-аватар во
 * всех DTO (чаты, задачи) через подписчиков. Вынесено из `UsersService` (I5).
 */

export interface AvatarDeps {
  users: UsersRepository;
  tx: TransactionRunner;
  eventBus: EventBus;
  avatars: AvatarProcessor;
  avatarUrlOf: (fileId: string | null) => string | null;
  /** Порт хранилища для отправки заменённого аватара в 30-дневную корзину (#1238 F2). */
  storage?: FileStorage;
}

export async function setMyAvatarOf(
  userId: string,
  input: { name: string; size: number },
  content: Readable,
  deps: AvatarDeps,
): Promise<UserCard> {
  const before = await deps.users.findCardById(userId);
  if (!before) throw DomainException.notFound('User not found');
  const prevAvatarFileId = before.avatarFileId;
  const { fileId } = await deps.avatars.process({ ownerId: userId, ...input }, content);
  const card = await deps.tx.run(async (tx) => {
    await deps.users.update(userId, { avatarFileId: fileId }, tx);
    await deps.eventBus.emit(
      tx,
      DIRECTORY_EVENTS.USER_UPDATED,
      { userId, changedFields: ['avatarFileId'] },
      { actorId: userId, aggregateType: 'user', aggregateId: userId },
    );
    return toUserCard((await deps.users.findCardById(userId, tx))!, deps.avatarUrlOf);
  });
  if (prevAvatarFileId && prevAvatarFileId !== fileId) {
    await deps.storage?.trashAvatar?.(prevAvatarFileId, userId).catch(() => undefined);
  }
  return card;
}

/** Убрать свой аватар (вернутся инициалы, #186). */
export async function removeMyAvatarOf(userId: string, deps: AvatarDeps): Promise<UserCard> {
  const before = await deps.users.findCardById(userId);
  if (!before) throw DomainException.notFound('User not found');
  const prevAvatarFileId = before.avatarFileId;
  const card = await deps.tx.run(async (tx) => {
    await deps.users.update(userId, { avatarFileId: null }, tx);
    await deps.eventBus.emit(
      tx,
      DIRECTORY_EVENTS.USER_UPDATED,
      { userId, changedFields: ['avatarFileId'] },
      { actorId: userId, aggregateType: 'user', aggregateId: userId },
    );
    return toUserCard((await deps.users.findCardById(userId, tx))!, deps.avatarUrlOf);
  });
  if (prevAvatarFileId) {
    await deps.storage?.trashAvatar?.(prevAvatarFileId, userId).catch(() => undefined);
  }
  return card;
}
