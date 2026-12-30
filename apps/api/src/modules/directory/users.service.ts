import { Inject, Injectable, Optional } from '@nestjs/common';
import type { Readable } from 'node:stream';
import {
  DIRECTORY_EVENTS,
  ErrorCode,
  Permission,
  SystemRole,
  type AuthUser,
  type ChangeUserEmailDto,
  type ChangeUserEmailResponse,
  type CreateUserDto,
  type ListUsersQuery,
  type MyOrganization,
  type Paginated,
  type UpdateMyProfileDto,
  type UpdateUserDto,
  type UserCard,
  type UserListItem,
} from '@nodus/contracts';

import { PasswordService } from '../../core/crypto/password.service.js';
import { SignedUrlService } from '../../core/crypto/signed-url.service.js';
import { TransactionRunner } from '../../core/database/transaction-runner.js';
import { DomainException } from '../../core/errors/domain-exception.js';
import { EventBus } from '../../core/events/event-bus.js';
import { assertSupervisionEmailManageable } from '../../core/http/admin-supervision-emails.js';
import { AVATAR_PROCESSOR, type AvatarProcessor } from '../../core/ports/avatar-processor.port.js';
import { FILE_STORAGE, type FileStorage } from '../../core/ports/file-storage.port.js';
import {
  FILTER_ACTOR_RESOLVER,
  type FilterActorResolver,
} from '../../core/ports/filter-actor-resolver.port.js';
import {
  ORG_STRUCTURE_READER,
  type OrgStructureReader,
} from '../../core/ports/org-structure.port.js';
import { SYSTEM_MAILER, type SystemMailer } from '../../core/ports/system-mailer.port.js';
import { avatarUrlOf as signAvatarUrl } from './avatar-url.js';
import {
  CUSTOM_FIELD_REGISTRY,
  type CustomFieldRegistry,
} from '../custom-fields/ports/custom-field-registry.port.js';
import { PROJECT_READER, type ProjectReader } from '../projects/ports/project-reader.port.js';
import { SAVED_VIEW_READER, type SavedViewReader } from '../views/ports/saved-view-reader.port.js';
import { DepartmentsRepository } from './departments.repository.js';
import { InvitationsRepository } from './invitations.repository.js';
import { ManagerDerivationService } from './manager-derivation.service.js';
import { ReferenceGuard } from './reference-guard.service.js';
import { RoleAssignmentGuard } from './role-assignment-guard.service.js';
import { RolesRepository } from './roles.repository.js';
import { UsersRepository } from './users.repository.js';
import { buildDisplayName, toUserCard } from './user-dto.js';
import { prepareCreateEmployeeFields } from './users-custom-fields.js';
import { updateUserOf } from './users-update.js';
import { removeMyAvatarOf, setMyAvatarOf, type AvatarDeps } from './users-avatars.js';
import { assertRolesExist, updateMyProfileOf } from './users-profile.js';
import { activateUserOf, deactivateUserOf, lifecycleDepsOf } from './users-lifecycle.js';
import { changeUserEmailOf } from './users-email.js';
import {
  listUsersOf,
  myOrganizationOf,
  organizationDepsOf,
  userCardOf,
} from './users-organization.js';

/**
 * Сценарии справочника сотрудников. Prisma — только репозиторий;
 * каждая мутация — tx + outbox-событие (I9), аудит — контроллером (@Audit).
 * Смена ролей сотрудника (явные `roleIds` и перевод в подразделение) — под
 * bind-правилом #490; состав роли «Администратор» защищён замком строки
 * (последнего активного прямого участника нельзя снять или деактивировать).
 */
@Injectable()
export class UsersService {
  constructor(
    private readonly users: UsersRepository,
    private readonly roles: RolesRepository,
    private readonly passwords: PasswordService,
    private readonly tx: TransactionRunner,
    private readonly eventBus: EventBus,
    private readonly signedUrls: SignedUrlService,
    private readonly guard: RoleAssignmentGuard,
    private readonly references: ReferenceGuard,
    private readonly departments: DepartmentsRepository,
    private readonly managers: ManagerDerivationService,
    @Inject(AVATAR_PROCESSOR) private readonly avatars: AvatarProcessor,
    @Inject(ORG_STRUCTURE_READER) private readonly org: OrgStructureReader,
    @Inject(CUSTOM_FIELD_REGISTRY) private readonly fields: CustomFieldRegistry,
    // #1238 (F2): отправка заменённого аватара в 30-дневную корзину.
    @Optional() @Inject(FILE_STORAGE) private readonly storage?: FileStorage,
    @Optional() @Inject(SAVED_VIEW_READER) private readonly savedViews?: SavedViewReader,
    @Optional() @Inject(FILTER_ACTOR_RESOLVER) private readonly actorResolver?: FilterActorResolver,
    @Optional() private readonly invitations?: InvitationsRepository,
    @Optional() @Inject(PROJECT_READER) private readonly projects?: ProjectReader,
    @Optional() @Inject(SYSTEM_MAILER) private readonly systemMailer?: SystemMailer,
  ) {}

  /** Аватар — файл-дериват (#186): подписная ссылка отдачи; null — инициалы.
   *  Arrow-свойство: передаётся в свободные функции-мапперы БЕЗ потери this. */
  private readonly avatarUrlOf = (fileId: string | null): string | null =>
    signAvatarUrl(this.signedUrls, fileId);

  /** Зависимости конвейера аватара (#186, #1238): вынесено в users-avatars.ts. */
  private avatarDeps(): AvatarDeps {
    return {
      users: this.users,
      tx: this.tx,
      eventBus: this.eventBus,
      avatars: this.avatars,
      avatarUrlOf: this.avatarUrlOf,
      storage: this.storage,
    };
  }

  async listUsers(query: ListUsersQuery, actor?: AuthUser): Promise<Paginated<UserListItem>> {
    return listUsersOf(
      query,
      organizationDepsOf(
        this.users,
        this.org,
        this.departments,
        this.avatarUrlOf,
        this.fields,
        this.savedViews,
        this.actorResolver,
        this.projects,
      ),
      actor,
    );
  }

  /** «Кто я» (#919): профиль, руководитель, подразделение, подчинённые. */
  async myOrganization(userId: string): Promise<MyOrganization> {
    return myOrganizationOf(
      userId,
      organizationDepsOf(this.users, this.org, this.departments, this.avatarUrlOf, this.fields),
    );
  }

  async getUserCard(id: string, actor: AuthUser): Promise<UserCard> {
    return userCardOf(
      id,
      organizationDepsOf(this.users, this.org, this.departments, this.avatarUrlOf, this.fields),
      actor,
    );
  }

  async createUser(dto: CreateUserDto, actor: AuthUser): Promise<UserCard> {
    // Защита от создания учётки с email из ADMIN_SUPERVISION_EMAILS обычным админом (#2018).
    assertSupervisionEmailManageable(dto.email);
    const normalizedRoleIds = dto.roleIds.map((roleId) => roleId.toLowerCase());
    if (await this.users.emailExists(dto.email)) {
      throw new DomainException(ErrorCode.DIRECTORY_EMAIL_TAKEN, 'Email already registered');
    }
    await assertRolesExist(this.roles, normalizedRoleIds);
    const passwordHash = await this.passwords.hash(dto.password);

    return this.tx.run(async (tx) => {
      // #1639: advisory-лок дерева до проверки ссылок и bind-правила —
      // исключает TOCTOU write-skew с параллельным переносом предка подразделения.
      if (dto.departmentId != null) await this.departments.lockTree(tx);
      // Ссылки оргструктуры (#441): подразделения и должности — только
      // существующие объекты управленческой структуры. Внутри транзакции — без
      // окна TOCTOU между проверкой и записью. Строки должностей предварительно
      // лочатся: параллельное удаление ждёт коммита.
      // Руководитель не принимается (#923): он производный, считается ниже.
      await this.references.ensureDepartment(dto.departmentId, 'management', 'departmentId', tx);
      await this.references.lockPositions([dto.positionId], tx);
      await this.references.ensurePosition(dto.positionId, 'management', 'positionId', tx);
      // #1639: замок `admin` берётся ДО `prepareCreateEmployeeFields` (`lockRegistry`)
      // всегда, когда возможны роли (прямые или от подразделения): единый порядок
      // замков `positions → adminRole → registry → user → addedRoles` исключает deadlock.
      const lockedId =
        normalizedRoleIds.length > 0 || dto.departmentId != null
          ? await this.roles.lockByCodeForUpdate(SystemRole.ADMIN, tx)
          : null;
      if (normalizedRoleIds.length > 0) {
        const livePermissions = await this.guard.liveActorPermissions(actor, tx);
        if (!livePermissions.includes(Permission.ROLE_MANAGE)) {
          throw DomainException.forbidden('Role management permission required');
        }
        if (
          lockedId !== null &&
          normalizedRoleIds.includes(lockedId.toLowerCase()) &&
          !livePermissions.includes(Permission.CORE_ADMIN)
        ) {
          throw DomainException.forbidden('Only an active administrator can assign admin role');
        }
      }
      // Атрибуты сотрудника (#815): валидация и проверка обязательных на прямом создании.
      const customFields = await prepareCreateEmployeeFields(
        this.fields,
        dto.customFields,
        actor,
        tx,
      );
      const created = await this.users.create(
        {
          email: dto.email,
          passwordHash,
          lastName: dto.lastName,
          firstName: dto.firstName,
          middleName: dto.middleName,
          displayName: buildDisplayName(dto),
          departmentId: dto.departmentId,
          positionId: dto.positionId,
          customFields,
        },
        tx,
      );
      // #923: руководитель — ближайший глава подразделения сотрудника.
      await this.managers.recomputeUsers([created.id], tx);
      if (normalizedRoleIds.length > 0) {
        await this.users.setRoles(created.id, normalizedRoleIds, tx);
      }
      // bind (#490): роли нового сотрудника — явные и от подразделения —
      // только из прав актора; отказ откатывает создание целиком.
      await this.guard.assertEffectiveRolesHeld(actor, created.id, [], tx);
      await this.eventBus.emit(
        tx,
        DIRECTORY_EVENTS.USER_CREATED,
        { userId: created.id, email: created.email },
        { actorId: actor.id, aggregateType: 'user', aggregateId: created.id },
      );
      return toUserCard((await this.users.findCardById(created.id, tx))!, this.avatarUrlOf);
    });
  }

  async updateUser(id: string, dto: UpdateUserDto, actor: AuthUser): Promise<UserCard> {
    return updateUserOf(id, dto, actor, {
      users: this.users,
      roles: this.roles,
      tx: this.tx,
      eventBus: this.eventBus,
      guard: this.guard,
      references: this.references,
      departments: this.departments,
      managers: this.managers,
      fields: this.fields,
      avatarUrlOf: this.avatarUrlOf,
    });
  }

  /** Деактивация (увольнение): статус + событие; сессии отзовёт подписчик auth. */
  async deactivateUser(id: string, actor: AuthUser): Promise<UserCard> {
    return deactivateUserOf(
      id,
      actor,
      lifecycleDepsOf(
        this.users,
        this.roles,
        this.tx,
        this.eventBus,
        this.departments,
        this.managers,
        this.guard,
        this.avatarUrlOf,
        this.invitations,
      ),
    );
  }

  /** Возврат в работу (AUD-016): снятие деактивации + парное событие. Сессии
   *  не восстанавливаются — вход заново (стоп-лист допускает новые токены);
   *  роли и история сохраняются. Повторная активация — без записи и события. */
  async activateUser(id: string, actor: AuthUser): Promise<UserCard> {
    return activateUserOf(
      id,
      actor,
      lifecycleDepsOf(
        this.users,
        this.roles,
        this.tx,
        this.eventBus,
        this.departments,
        this.managers,
        this.guard,
        this.avatarUrlOf,
        this.invitations,
      ),
    );
  }

  /** Смена рабочей почты (логина) сотрудника администратором в «Режиме администратора» (#2043). */
  async changeUserEmail(
    id: string,
    dto: ChangeUserEmailDto,
    actor: AuthUser,
  ): Promise<ChangeUserEmailResponse> {
    return changeUserEmailOf(id, dto, actor, {
      users: this.users,
      tx: this.tx,
      eventBus: this.eventBus,
      guard: this.guard,
      avatarUrlOf: this.avatarUrlOf,
      invitations: this.invitations,
      systemMailer: this.systemMailer,
    });
  }

  /** Саморедактирование (#923): ФИО и личные/контактные поля по строгому
   *  allowlist (`updateMyProfileSchema`); структура, email, HR-данные, роли и
   *  статус сюда не попадают — сервер отвечает 400 на попытку их прислать. */
  async updateMyProfile(
    userId: string,
    dto: UpdateMyProfileDto,
    actor: AuthUser,
  ): Promise<UserCard> {
    return updateMyProfileOf(userId, dto, actor, {
      users: this.users,
      tx: this.tx,
      eventBus: this.eventBus,
      avatarUrlOf: this.avatarUrlOf,
      registry: this.fields,
    });
  }

  /** Аватар профиля — только СВОЙ (#186): конвейер files → WebP-дериват,
   *  событие user.updated обновляет копии в DTO (чаты, задачи). */
  setMyAvatar(
    userId: string,
    input: { name: string; size: number },
    content: Readable,
  ): Promise<UserCard> {
    return setMyAvatarOf(userId, input, content, this.avatarDeps());
  }

  /** Убрать свой аватар (вернутся инициалы, #186). */
  removeMyAvatar(userId: string): Promise<UserCard> {
    return removeMyAvatarOf(userId, this.avatarDeps());
  }
}
