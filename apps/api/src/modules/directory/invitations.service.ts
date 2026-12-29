import { createHash } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import {
  DIRECTORY_EVENTS,
  ErrorCode,
  Permission,
  type AuthUser,
  type CreateInvitationDto,
  type InvitationCreated,
  type IssuePasswordResetResponse,
} from '@nodus/contracts';

import { PasswordService } from '../../core/crypto/password.service.js';
import type { TransactionClient } from '../../core/database/transaction-runner.js';
import { TransactionRunner } from '../../core/database/transaction-runner.js';
import { DomainException } from '../../core/errors/domain-exception.js';
import { EventBus } from '../../core/events/event-bus.js';
import { assertSupervisionEmailManageable } from '../../core/http/admin-supervision-emails.js';
import { SYSTEM_MAILER, type SystemMailer } from '../../core/ports/system-mailer.port.js';
import { sendAdminLinkMail } from './invitation-mail.helper.js';
import {
  CUSTOM_FIELD_REGISTRY,
  type CustomFieldRegistry,
} from '../custom-fields/ports/custom-field-registry.port.js';
import { InvitationsRepository, type UserTokenKind } from './invitations.repository.js';
import { ManagerDerivationService } from './manager-derivation.service.js';
import { ReferenceGuard } from './reference-guard.service.js';
import { RoleAssignmentGuard } from './role-assignment-guard.service.js';
import { UsersRepository } from './users.repository.js';
import { buildDisplayName } from './user-dto.js';
import { prepareCreateEmployeeFields } from './users-custom-fields.js';
import { expireInvitationsInTx, type ExpiredInvitation } from './invitations-expiry.helper.js';

export type { ExpiredInvitation };

/** Сроки ссылок (#101): приглашение — 7 дней, сброс пароля — 24 часа. */
export const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const RESET_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * Админская сторона приглашения по ссылке (#101, ADR-0054): создание,
 * перевыпуск и отмена одноразовой ссылки, сброс пароля, автоистечение.
 * Публичное принятие — `InvitationAcceptService` (I5: файлы по
 * ответственности).
 *
 * Модель — «приглашённый = пользователь со статусом invited». Токены в БД
 * только хешем; сырой токен отдаётся один раз. Все мутации — транзакция +
 * outbox-событие (I9); аудит HTTP-маршрутов — `@Audit`, автоистечения —
 * напрямую `AuditRepository` в job.
 */
@Injectable()
export class InvitationsService {
  constructor(
    private readonly invitations: InvitationsRepository,
    private readonly users: UsersRepository,
    private readonly passwords: PasswordService,
    private readonly tx: TransactionRunner,
    private readonly eventBus: EventBus,
    private readonly references: ReferenceGuard,
    private readonly managers: ManagerDerivationService,
    private readonly guard: RoleAssignmentGuard,
    @Inject(CUSTOM_FIELD_REGISTRY) private readonly fields: CustomFieldRegistry,
    @Inject(SYSTEM_MAILER) private readonly systemMailer: SystemMailer,
  ) {}

  /** Новый сотрудник сразу строкой «Приглашён» + одноразовая ссылка и письмо (#991). */
  async createInvitation(dto: CreateInvitationDto, actor: AuthUser): Promise<InvitationCreated> {
    const email = dto.email.trim().toLowerCase();
    // Защита от захвата незаведённого email из ADMIN_SUPERVISION_EMAILS обычным админом (#2018).
    assertSupervisionEmailManageable(email);
    if (await this.users.emailExists(email)) {
      throw new DomainException(ErrorCode.DIRECTORY_EMAIL_TAKEN, 'Email already registered');
    }
    let committed: {
      response: Omit<InvitationCreated, 'mailDelivery'>;
      email: string;
      displayName: string;
      expiresAt: Date;
    };
    try {
      committed = await this.tx.run(async (tx) => {
        // #1639: advisory-лок дерева до проверки ссылок и bind-правила —
        // исключает TOCTOU write-skew с параллельным переносом предка подразделения.
        if (dto.departmentId != null) await this.references.lockDepartmentTree(tx);
        await this.references.ensureDepartment(dto.departmentId, 'management', 'departmentId', tx);
        await this.references.lockPositions([dto.positionId], tx);
        await this.references.ensurePosition(dto.positionId, 'management', 'positionId', tx);
        // W9-06: замок `admin` ДО `prepareCreateEmployeeFields` (`lockRegistry`) — единый DAG,
        // и проверка живых прав `directory.manage` актора в БД под замками транзакции.
        await this.guard.lockAdminRole(tx);
        await this.assertLivePermissions(actor, [Permission.DIRECTORY_MANAGE], tx);
        // Атрибуты сотрудника (#815): валидация и проверка обязательных под
        // локом реестра (порядок локов: tree → department → positions → adminRole → registry → user).
        const customFields = await prepareCreateEmployeeFields(
          this.fields,
          dto.customFields,
          actor,
          tx,
        );
        const displayName = buildDisplayName(dto);
        const created = await this.users.create(
          {
            email,
            passwordHash: null,
            status: 'invited',
            invitedAt: new Date(),
            activatedAt: null,
            lastName: dto.lastName,
            firstName: dto.firstName,
            middleName: dto.middleName,
            displayName,
            departmentId: dto.departmentId,
            positionId: dto.positionId,
            // HR-поля задаёт администратор при приглашении (#101): сотрудник их
            // сам не правит, после активации в карточке их уже не заполнить.
            workRate: dto.workRate,
            hiredAt: dto.hiredAt,
            customFields,
          },
          tx,
        );
        // Руководитель производный (ADR-0053): ближайший глава подразделения.
        await this.managers.recomputeUsers([created.id], tx);
        // bind (#490, #1639, ADR-0034): роли, эффективно полученные от подразделения
        // приглашённым (`status = 'invited'`), должны быть у актора (`includeInactive: true`).
        await this.guard.assertEffectiveRolesHeld(actor, created.id, [], tx, {
          includeInactive: true,
        });
        const issued = await this.issueToken(tx, created.id, 'invite', actor.id);
        await this.eventBus.emit(
          tx,
          DIRECTORY_EVENTS.INVITATION_CREATED,
          { userId: created.id, email, expiresAt: issued.expiresAt.toISOString() },
          { actorId: actor.id, aggregateType: 'user', aggregateId: created.id },
        );
        return {
          response: {
            id: created.id,
            token: issued.token,
            path: `/invite/${issued.token}`,
            expiresAt: issued.expiresAt.toISOString(),
          },
          email,
          displayName,
          expiresAt: issued.expiresAt,
        };
      });
    } catch (error) {
      if ((error as { code?: string }).code === 'P2002') {
        throw new DomainException(ErrorCode.DIRECTORY_EMAIL_TAKEN, 'Email already registered');
      }
      throw error;
    }
    const mailDelivery = await sendAdminLinkMail(this.systemMailer, {
      kind: 'invite',
      email: committed.email,
      displayName: committed.displayName,
      path: committed.response.path,
      expiresAt: committed.expiresAt,
    });
    return { ...committed.response, mailDelivery };
  }

  /** Новая ссылка: прежняя гаснет, строка остаётся «Приглашён»; отправка письма после коммита. */
  async reissueInvitation(userId: string, actor: AuthUser): Promise<InvitationCreated> {
    // UUID канонически в нижнем регистре (ParseUUIDPipe пропускает верхний):
    // иначе события/ключи стоп-листа получают id в другом регистре и не
    // совпадают с `sub` токена (security-аудит #101).
    const targetId = userId.toLowerCase();
    const committed = await this.tx.run(async (tx) => {
      // W9-06: единый DAG `tree → adminRole → user` и проверка живых прав актора в БД.
      await this.references.lockDepartmentTree(tx);
      await this.guard.lockAdminRole(tx);
      const user = await this.lockInvitedUser(targetId, tx);
      await this.assertLivePermissions(actor, [Permission.DIRECTORY_MANAGE], tx);
      await this.guard.assertEffectiveRolesHeld(actor, targetId, [], tx, { includeInactive: true });
      await this.invitations.revokeActive(targetId, 'invite', tx);
      const issued = await this.issueToken(tx, targetId, 'invite', actor.id);
      await this.eventBus.emit(
        tx,
        DIRECTORY_EVENTS.INVITATION_CREATED,
        { userId: targetId, email: user.email, expiresAt: issued.expiresAt.toISOString() },
        { actorId: actor.id, aggregateType: 'user', aggregateId: targetId },
      );
      return {
        response: {
          id: targetId,
          token: issued.token,
          path: `/invite/${issued.token}`,
          expiresAt: issued.expiresAt.toISOString(),
        },
        email: user.email,
        displayName: user.displayName,
        expiresAt: issued.expiresAt,
      };
    });
    const mailDelivery = await sendAdminLinkMail(this.systemMailer, {
      kind: 'invite_reissue',
      email: committed.email,
      displayName: committed.displayName,
      path: committed.response.path,
      expiresAt: committed.expiresAt,
    });
    return { ...committed.response, mailDelivery };
  }

  /**
   * Отмена приглашения: ссылки гаснут; строку, которую НИКОГДА не
   * активировали, удаляем, бывшего сотрудника возвращаем в «Уволен»
   * (история цела). События: `invitation.revoked` + `user.deleted` либо
   * `user.deactivated`.
   */
  async cancelInvitation(userId: string, actor: AuthUser): Promise<void> {
    const targetId = userId.toLowerCase();
    await this.tx.run(async (tx) => {
      // W9-06: единый DAG `tree → adminRole → user` и проверка живых прав актора в БД.
      await this.references.lockDepartmentTree(tx);
      await this.guard.lockAdminRole(tx);
      const user = await this.lockInvitedUser(targetId, tx);
      await this.assertLivePermissions(actor, [Permission.DIRECTORY_MANAGE], tx);
      await this.guard.assertEffectiveRolesHeld(actor, targetId, [], tx, { includeInactive: true });
      await this.invitations.revokeActive(targetId, 'invite', tx);
      await this.eventBus.emit(
        tx,
        DIRECTORY_EVENTS.INVITATION_REVOKED,
        { userId: targetId, reason: 'cancelled' },
        { actorId: actor.id, aggregateType: 'user', aggregateId: targetId },
      );
      if (user.activatedAt === null) {
        await this.invitations.deleteUser(targetId, tx);
        await this.eventBus.emit(
          tx,
          DIRECTORY_EVENTS.USER_DELETED,
          { userId: targetId },
          { actorId: actor.id, aggregateType: 'user', aggregateId: targetId },
        );
        return;
      }
      await this.users.update(targetId, { status: 'deactivated' }, tx);
      await this.eventBus.emit(
        tx,
        DIRECTORY_EVENTS.USER_DEACTIVATED,
        { userId: targetId },
        { actorId: actor.id, aggregateType: 'user', aggregateId: targetId },
      );
    });
  }

  /**
   * Сброс пароля (админ): только действующий сотрудник, себе — запрещено.
   * Уволенного сначала возвращают в работу («Вернуть в работу»), затем
   * выпускают ссылку; приглашённому — ссылка-приглашение, а не сброс.
   */
  async issuePasswordReset(userId: string, actor: AuthUser): Promise<IssuePasswordResetResponse> {
    const targetId = userId.toLowerCase();
    // Себе — нельзя (I8): сброс по ссылке — действие над ДРУГИМ сотрудником,
    // кнопка в UI скрыта, но сервер обязан отказать. Сравнение по каноническому
    // UUID: ParseUUIDPipe пропускает верхний регистр (security-аудит #101).
    if (targetId === actor.id.toLowerCase()) {
      throw new DomainException(ErrorCode.DIRECTORY_SELF_RESET, 'Cannot reset your own password');
    }
    const committed = await this.tx.run(async (tx) => {
      // W9-06: единый DAG `tree → adminRole → user` и проверка живых прав актора в БД.
      await this.references.lockDepartmentTree(tx);
      await this.guard.lockAdminRole(tx);
      const locked = await this.invitations.lockUser(targetId, tx);
      if (!locked) throw DomainException.notFound('User not found');
      if (locked.status !== 'active') {
        throw new DomainException(
          ErrorCode.CONFLICT,
          'Password reset is available only for an active user',
        );
      }
      const user = await this.invitations.findUserById(targetId, tx);
      if (!user) throw DomainException.notFound('User not found');
      assertSupervisionEmailManageable(user.email);
      await this.assertLivePermissions(
        actor,
        [Permission.DIRECTORY_MANAGE, Permission.USER_MANAGE],
        tx,
      );
      await this.guard.assertEffectiveRolesHeld(actor, targetId, [], tx);
      await this.invitations.revokeActive(targetId, 'reset', tx);
      const issued = await this.issueToken(tx, targetId, 'reset', actor.id);
      await this.eventBus.emit(
        tx,
        DIRECTORY_EVENTS.USER_PASSWORD_RESET_ISSUED,
        { userId: targetId, byAdminId: actor.id },
        { actorId: actor.id, aggregateType: 'user', aggregateId: targetId },
      );
      return {
        response: {
          id: targetId,
          token: issued.token,
          path: `/reset/${issued.token}`,
          expiresAt: issued.expiresAt.toISOString(),
        },
        email: user.email,
        displayName: user.displayName,
        expiresAt: issued.expiresAt,
      };
    });
    const mailDelivery = await sendAdminLinkMail(this.systemMailer, {
      kind: 'admin_password_reset',
      email: committed.email,
      displayName: committed.displayName,
      path: committed.response.path,
      expiresAt: committed.expiresAt,
    });
    return { ...committed.response, mailDelivery };
  }

  /** Автоистечение просроченных приглашений под `FOR UPDATE SKIP LOCKED` (#101). */
  async expireInvitations(limit = 50): Promise<ExpiredInvitation[]> {
    return this.tx.run((tx) =>
      expireInvitationsInTx(
        { invitations: this.invitations, users: this.users, eventBus: this.eventBus },
        limit,
        tx,
      ),
    );
  }

  /** Проверяет живые права актора в БД под замками транзакции (W9-06). */
  private async assertLivePermissions(
    actor: AuthUser,
    required: readonly Permission[],
    tx: TransactionClient,
  ): Promise<void> {
    const live = await this.guard.liveActorPermissions(actor, tx);
    const missing = required.find((permission) => !live.includes(permission));
    if (missing) throw DomainException.forbidden(`Permission ${missing} is required`);
  }

  /** Строка приглашённого под `FOR UPDATE`: перевыпуск/отмена сериализуются (с защитой надзора #2018). */
  private async lockInvitedUser(userId: string, tx: TransactionClient) {
    const locked = await this.invitations.lockUser(userId, tx);
    if (!locked) throw DomainException.notFound('User not found');
    if (locked.status !== 'invited') {
      throw new DomainException(ErrorCode.CONFLICT, 'User is not invited');
    }
    const user = await this.invitations.findUserById(userId, tx);
    if (!user) throw DomainException.notFound('User not found');
    assertSupervisionEmailManageable(user.email);
    // Момент активации — из строки под замком (снимок до него мог устареть).
    return { ...user, activatedAt: locked.activatedAt };
  }

  private async issueToken(
    tx: TransactionClient,
    userId: string,
    kind: UserTokenKind,
    createdBy: string,
  ): Promise<{ token: string; expiresAt: Date }> {
    const token = this.passwords.generateSecureToken(32);
    const tokenHash = createHash('sha256').update(token).digest('hex');
    const expiresAt = new Date(Date.now() + (kind === 'invite' ? INVITE_TTL_MS : RESET_TTL_MS));
    await this.invitations.createToken({ userId, kind, tokenHash, expiresAt, createdBy }, tx);
    return { token, expiresAt };
  }
}
