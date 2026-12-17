/* eslint-disable nodus-internal/max-lines-warn -- создание/правка сотрудника и обязательные атрибуты #815 делят общий набор моков и фикстур */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ErrorCode, Permission } from '@nodus/contracts';

import { RoleAssignmentGuard } from './role-assignment-guard.service.js';
import { ReferenceGuard } from './reference-guard.service.js';
import { UsersService } from './users.service.js';

import { actor, cardRow, CREATE_DTO, withRoles } from './users-service.test-fixtures.js';
describe('UsersService: создание и правка сотрудника', () => {
  const users = {
    findPage: vi.fn(),
    findCardById: vi.fn(),
    emailExists: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    setRoles: vi.fn(),
    findRef: vi.fn(),
    findDepartmentId: vi.fn(),
  };
  const departments = { findRef: vi.fn() };
  /** Репозиторий подразделений (#923 — снятие главы/зама; read-сценарии). */
  const departmentsRepo = {
    clearHeadAndDeputy: vi.fn(),
    lockTree: vi.fn(),
    lockForUpdate: vi.fn(),
  };
  /** Производный руководитель (#923): пересчёт при смене подразделения. */
  const managers = { recomputeUsers: vi.fn(), recomputeDepartments: vi.fn() };
  const positions = { findRef: vi.fn(), lockMany: vi.fn() };
  const roles = {
    countByIds: vi.fn(),
    permissionsByIds: vi.fn(),
    lockForUpdate: vi.fn(),
    lockByCodeForUpdate: vi.fn(),
    countActiveDirectMembers: vi.fn(),
  };
  /** Эффективные роли (порт): по умолчанию — без добавившихся. */
  const membership = { effectiveRoleIds: vi.fn(), effectivePermissions: vi.fn() };
  let liveActorPerms: string[] = [];
  /** Создаёт фикстуру актора и синхронизирует его живые права в моке `membership`. */
  const actorWith = (permissions: string[] = []) => {
    liveActorPerms = [...permissions];
    return actor(permissions);
  };
  const passwords = { hash: vi.fn() };
  const tx = { run: vi.fn((cb: (t: string) => unknown) => cb('tx-handle')) };
  const eventBus = { emit: vi.fn() };
  const fields = {
    refs: vi.fn(),
    lockRegistry: vi.fn(),
    prepareUpdate: vi.fn(),
    definitions: vi.fn(),
  };

  let service: UsersService;

  beforeEach(() => {
    vi.resetAllMocks();
    liveActorPerms = [];
    membership.effectiveRoleIds.mockResolvedValue([]);
    membership.effectivePermissions.mockImplementation(async () => liveActorPerms);
    roles.lockByCodeForUpdate.mockResolvedValue(null);
    users.findDepartmentId.mockResolvedValue(null);
    fields.prepareUpdate.mockResolvedValue({ next: {}, changes: [] });
    fields.definitions.mockResolvedValue([]);
    const guard = new RoleAssignmentGuard(roles as never, membership as never);
    const references = new ReferenceGuard(users as never, departments as never, positions as never);
    service = new UsersService(
      users as never,
      roles as never,
      passwords as never,
      tx as never,
      eventBus as never,
      { fileContentUrl: vi.fn((id: string) => `/files/${id}/content`) } as never,
      guard,
      references,
      departmentsRepo as never,
      managers as never,
      { process: vi.fn() } as never,
      { subordinateIds: vi.fn(), managerChainOf: vi.fn() } as never,
      fields as never,
    );
  });

  describe('createUser', () => {
    it('создаёт с хэшем пароля и событием в той же транзакции', async () => {
      users.emailExists.mockResolvedValue(false);
      roles.countByIds.mockResolvedValue(1);
      passwords.hash.mockResolvedValue('argon2-hash');
      users.create.mockResolvedValue(cardRow());
      users.findCardById.mockResolvedValue(cardRow());
      // Порт после вставки видит прямые роли нового сотрудника; права роли — у актора.
      membership.effectiveRoleIds.mockResolvedValue(['role-1']);
      roles.permissionsByIds.mockResolvedValue(new Map([['role-1', [Permission.TASK_CREATE]]]));

      const card = await service.createUser(
        CREATE_DTO,
        actorWith([Permission.ROLE_MANAGE, Permission.TASK_CREATE]),
      );

      expect(passwords.hash).toHaveBeenCalledWith('Start!23456789');
      expect(users.create).toHaveBeenCalledWith(
        expect.objectContaining({
          email: 'new@nodus.by',
          passwordHash: 'argon2-hash',
          displayName: 'Новый Сотрудник',
        }),
        'tx-handle',
      );
      expect(users.setRoles).toHaveBeenCalledWith('user-1', ['role-1'], 'tx-handle');
      expect(eventBus.emit).toHaveBeenCalledWith(
        'tx-handle',
        'directory.user.created',
        { userId: 'user-1', email: 'new@nodus.by' },
        expect.objectContaining({ actorId: 'admin-1' }),
      );
      expect(card.email).toBe('new@nodus.by');
    });

    it('обязательный при приглашении атрибут не заполнен → 422 со списком', async () => {
      users.emailExists.mockResolvedValue(false);
      roles.countByIds.mockResolvedValue(1);
      passwords.hash.mockResolvedValue('argon2-hash');
      fields.definitions.mockResolvedValue([
        {
          id: 'field-required-1',
          name: 'Юридическая должность',
          requiredOnInvite: true,
          bindings: {
            processTypeIds: [],
            projectTypeIds: [],
            nodeKindIds: [],
            employeeCard: true,
          },
        },
      ]);

      await expect(
        service.createUser(CREATE_DTO, actorWith([Permission.ROLE_MANAGE])),
      ).rejects.toMatchObject({
        code: ErrorCode.CUSTOM_FIELD_REQUIRED,
        httpStatus: 422,
        details: {
          fields: [{ fieldId: 'field-required-1', name: 'Юридическая должность' }],
        },
      });
      expect(users.create).not.toHaveBeenCalled();
    });

    it('значения атрибутов сохраняются при прямом создании', async () => {
      users.emailExists.mockResolvedValue(false);
      roles.countByIds.mockResolvedValue(1);
      passwords.hash.mockResolvedValue('argon2-hash');
      users.create.mockResolvedValue(cardRow());
      users.findCardById.mockResolvedValue(cardRow());
      fields.prepareUpdate.mockResolvedValue({
        next: { 'field-required-1': 'Ведущий юрист' },
        changes: [],
      });

      const actorArg = actorWith([Permission.ROLE_MANAGE]);
      await service.createUser(
        { ...CREATE_DTO, customFields: { 'field-required-1': 'Ведущий юрист' } },
        actorArg,
      );

      expect(fields.prepareUpdate).toHaveBeenCalledWith(
        {
          current: {},
          patch: { 'field-required-1': 'Ведущий юрист' },
          actor: actorArg,
          target: { kind: 'employee' },
        },
        'tx-handle',
      );
      expect(users.create).toHaveBeenCalledWith(
        expect.objectContaining({
          customFields: { 'field-required-1': 'Ведущий юрист' },
        }),
        'tx-handle',
      );
    });

    it('занятый email → DIRECTORY_EMAIL_TAKEN, создания нет', async () => {
      users.emailExists.mockResolvedValue(true);

      await expect(
        service.createUser(CREATE_DTO, actorWith([Permission.ROLE_MANAGE])),
      ).rejects.toMatchObject({
        code: ErrorCode.DIRECTORY_EMAIL_TAKEN,
      });
      expect(users.create).not.toHaveBeenCalled();
      expect(eventBus.emit).not.toHaveBeenCalled();
    });

    it('неизвестные роли → VALIDATION_FAILED', async () => {
      users.emailExists.mockResolvedValue(false);
      roles.countByIds.mockResolvedValue(0);

      await expect(
        service.createUser(CREATE_DTO, actorWith([Permission.ROLE_MANAGE])),
      ).rejects.toMatchObject({
        code: ErrorCode.VALIDATION_FAILED,
      });
    });

    it('bind (#490): явная роль с правами, которых нет у актора → 403 ROLE_PERMISSION_NOT_HELD', async () => {
      users.emailExists.mockResolvedValue(false);
      roles.countByIds.mockResolvedValue(1);
      users.create.mockResolvedValue(cardRow());
      // Порт после вставки возвращает назначенные прямые роли сотрудника.
      membership.effectiveRoleIds.mockResolvedValue(['role-1']);
      roles.permissionsByIds.mockResolvedValue(new Map([['role-1', [Permission.WORKFLOW_MANAGE]]]));

      await expect(
        service.createUser(CREATE_DTO, actorWith([Permission.ROLE_MANAGE, Permission.TASK_CREATE])),
      ).rejects.toMatchObject({
        code: ErrorCode.ROLE_PERMISSION_NOT_HELD,
        details: { permissions: [Permission.WORKFLOW_MANAGE] },
      });
      // Якорь порядка замков bind-пути: admin первым, затем добавленная роль.
      expect(roles.lockByCodeForUpdate).toHaveBeenCalledWith('admin', 'tx-handle');
      expect(roles.lockForUpdate).toHaveBeenCalledWith('role-1', 'tx-handle');
      expect(eventBus.emit).not.toHaveBeenCalled();
    });

    it('bind (#490): неявная роль подразделения сверх прав актора → 403', async () => {
      users.emailExists.mockResolvedValue(false);
      roles.countByIds.mockResolvedValue(0);
      users.create.mockResolvedValue(cardRow({ departmentId: 'dep-1' }));
      departments.findRef.mockResolvedValue({ id: 'dep-1', kind: 'management', isActive: true });
      // Прямых ролей нет (roleIds: []), подразделение добавляет связанную.
      membership.effectiveRoleIds.mockResolvedValue(['role-dept']);
      roles.permissionsByIds.mockResolvedValue(new Map([['role-dept', [Permission.CRM_MANAGE]]]));

      await expect(
        service.createUser({ ...CREATE_DTO, roleIds: [], departmentId: 'dep-1' }, actor()),
      ).rejects.toMatchObject({ code: ErrorCode.ROLE_PERMISSION_NOT_HELD });
      expect(eventBus.emit).not.toHaveBeenCalled();
    });
  });

  describe('updateUser', () => {
    it('правка полей без ролей и подразделения — порт прав не вызывается', async () => {
      users.findCardById.mockResolvedValue(cardRow());

      await service.updateUser('user-1', { mobilePhone: '+375291234567' }, actor());

      expect(membership.effectiveRoleIds).not.toHaveBeenCalled();
      expect(users.setRoles).not.toHaveBeenCalled();
      expect(eventBus.emit).toHaveBeenCalledWith(
        'tx-handle',
        'directory.user.updated',
        expect.objectContaining({ userId: 'user-1' }),
        expect.anything(),
      );
      // displayName — денормализация ФИО: без присланного ФИО не переписывается.
      expect(users.update).toHaveBeenLastCalledWith(
        'user-1',
        { mobilePhone: '+375291234567' },
        'tx-handle',
      );

      users.update.mockClear();
      await service.updateUser('user-1', { lastName: 'Петров' }, actor());
      expect(users.update).toHaveBeenCalledWith(
        'user-1',
        expect.objectContaining({ lastName: 'Петров', displayName: 'Петров Сотрудник' }),
        'tx-handle',
      );
    });

    it('добавляет роль, все права которой есть у актора', async () => {
      users.findCardById.mockResolvedValue(cardRow());
      roles.countByIds.mockResolvedValue(1);
      membership.effectiveRoleIds.mockResolvedValueOnce([]).mockResolvedValueOnce(['role-1']);
      roles.permissionsByIds.mockResolvedValue(new Map([['role-1', [Permission.TASK_CREATE]]]));

      await service.updateUser(
        'user-1',
        { roleIds: ['role-1'] },
        actorWith([Permission.ROLE_MANAGE, Permission.TASK_CREATE]),
      );

      expect(users.setRoles).toHaveBeenCalledWith('user-1', ['role-1'], 'tx-handle');
      // bind реально посчитал права добавленной роли, а не вышел по пустому diff.
      expect(roles.permissionsByIds).toHaveBeenCalledWith(['role-1'], 'tx-handle');
    });

    it('bind (#490): добавленная роль с чужими правами → 403', async () => {
      users.findCardById.mockResolvedValue(cardRow());
      roles.countByIds.mockResolvedValue(1);
      membership.effectiveRoleIds.mockResolvedValueOnce([]).mockResolvedValueOnce(['role-1']);
      roles.permissionsByIds.mockResolvedValue(
        new Map([['role-1', [Permission.DIRECTORY_MANAGE]]]),
      );

      await expect(
        service.updateUser(
          'user-1',
          { roleIds: ['role-1'] },
          actorWith([Permission.ROLE_MANAGE, Permission.TASK_CREATE]),
        ),
      ).rejects.toMatchObject({ code: ErrorCode.ROLE_PERMISSION_NOT_HELD });
      expect(eventBus.emit).not.toHaveBeenCalled();
    });

    it('снятие роли правами не ограничено — даже роли с чужими правами', async () => {
      users.findCardById.mockResolvedValue(
        withRoles([{ id: 'role-1', code: 'editor', name: 'Р' }]),
      );
      roles.countByIds.mockResolvedValue(0);
      membership.effectiveRoleIds.mockResolvedValueOnce(['role-1']).mockResolvedValueOnce([]);

      await service.updateUser('user-1', { roleIds: [] }, actorWith([Permission.ROLE_MANAGE]));

      expect(users.setRoles).toHaveBeenCalledWith('user-1', [], 'tx-handle');
      expect(roles.permissionsByIds).not.toHaveBeenCalled();
    });

    it('bind (#490): перевод в подразделение с привязанной ролью → 403', async () => {
      users.findCardById.mockResolvedValue(cardRow());
      departments.findRef.mockResolvedValue({ id: 'dep-1', kind: 'management', isActive: true });
      // «До» — без ролей, «после» перевода подразделение добавляет свою роль.
      membership.effectiveRoleIds.mockResolvedValueOnce([]).mockResolvedValueOnce(['role-dept']);
      roles.permissionsByIds.mockResolvedValue(new Map([['role-dept', [Permission.CRM_MANAGE]]]));

      await expect(
        service.updateUser('user-1', { departmentId: 'dep-1' }, actor()),
      ).rejects.toMatchObject({ code: ErrorCode.ROLE_PERMISSION_NOT_HELD });
    });

    it('перевод в подразделение, роль которого у сотрудника уже есть — разрешён', async () => {
      users.findCardById.mockResolvedValue(cardRow());
      departments.findRef.mockResolvedValue({ id: 'dep-1', kind: 'management', isActive: true });
      membership.effectiveRoleIds.mockResolvedValue(['role-dept']);
      roles.permissionsByIds.mockResolvedValue(new Map([['role-dept', [Permission.CRM_MANAGE]]]));

      await service.updateUser('user-1', { departmentId: 'dep-1' }, actor([Permission.CRM_MANAGE]));

      expect(eventBus.emit).toHaveBeenCalled();
    });

    it('смена подразделения меняет действующие роли — access_changed по разнице (#923)', async () => {
      users.findCardById.mockResolvedValue(cardRow());
      departments.findRef.mockResolvedValue({ id: 'dep-1', kind: 'management', isActive: true });
      membership.effectiveRoleIds
        .mockResolvedValueOnce(['role-old'])
        .mockResolvedValueOnce(['role-new'])
        .mockResolvedValueOnce(['role-new']);
      roles.permissionsByIds.mockResolvedValue(new Map([['role-new', [Permission.CRM_MANAGE]]]));

      await service.updateUser(
        'user-1',
        { departmentId: 'dep-1' },
        actorWith([Permission.CRM_MANAGE]),
      );

      expect(eventBus.emit).toHaveBeenCalledWith(
        'tx-handle',
        'directory.role.access_changed',
        { roleId: 'role-old', reason: 'membership', userIds: ['user-1'] },
        expect.objectContaining({ actorId: 'admin-1' }),
      );
      expect(eventBus.emit).toHaveBeenCalledWith(
        'tx-handle',
        'directory.role.access_changed',
        { roleId: 'role-new', reason: 'membership', userIds: ['user-1'] },
        expect.objectContaining({ actorId: 'admin-1' }),
      );
    });

    it('последний администратор: снятие роли admin → 409 ROLE_LAST_ADMIN под замком', async () => {
      users.findCardById.mockResolvedValue(
        withRoles([{ id: 'role-admin', code: 'admin', name: 'Администратор' }]),
      );
      roles.countByIds.mockResolvedValue(0);
      roles.lockByCodeForUpdate.mockResolvedValue('role-admin');
      roles.countActiveDirectMembers.mockResolvedValue(0);

      await expect(
        service.updateUser(
          'user-1',
          { roleIds: [] },
          actorWith([Permission.CORE_ADMIN, Permission.ROLE_MANAGE]),
        ),
      ).rejects.toMatchObject({ code: ErrorCode.ROLE_LAST_ADMIN });
      expect(roles.lockByCodeForUpdate).toHaveBeenCalledWith('admin', 'tx-handle');
      expect(eventBus.emit).not.toHaveBeenCalled();
    });

    it('снятие роли admin, когда есть другой активный участник — разрешено', async () => {
      users.findCardById.mockResolvedValue(
        withRoles([{ id: 'role-admin', code: 'admin', name: 'Администратор' }]),
      );
      roles.countByIds.mockResolvedValue(0);
      roles.lockByCodeForUpdate.mockResolvedValue('role-admin');
      roles.countActiveDirectMembers.mockResolvedValue(2);

      await service.updateUser(
        'user-1',
        { roleIds: [] },
        actorWith([Permission.CORE_ADMIN, Permission.ROLE_MANAGE]),
      );

      expect(eventBus.emit).toHaveBeenCalled();
    });
  });
});
