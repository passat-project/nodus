/* eslint-disable nodus-internal/max-lines-warn -- сценарии приглашений #101 и обязательных атрибутов #815 живут в одном наборе моков сервиса */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DIRECTORY_EVENTS,
  ErrorCode,
  Permission,
  type AuthUser,
  type CreateInvitationDto,
} from '@nodus/contracts';

import { InvitationsService, INVITE_TTL_MS, RESET_TTL_MS } from './invitations.service.js';

const ACTOR: AuthUser = {
  id: 'admin-1',
  email: 'admin@nodus.by',
  displayName: 'Админ',
  permissions: [],
};

const DTO: CreateInvitationDto = {
  email: 'new.hire@nodus.by',
  lastName: 'Новиков',
  firstName: 'Иван',
  middleName: null,
  positionId: 'position-1',
  departmentId: 'department-1',
  workRate: 0.5,
  hiredAt: '2026-11-01',
};

const RAW_TOKEN = 'raw-token-'.padEnd(64, 'x');

const REQUIRED_FIELD = {
  id: 'field-required-1',
  name: 'Юридическая должность',
  requiredOnInvite: true,
  bindings: {
    processTypeIds: [],
    projectTypeIds: [],
    nodeKindIds: [],
    employeeCard: true,
  },
};

function tokenEntry(overrides: Record<string, unknown> = {}) {
  return {
    id: 'token-1',
    userId: 'user-1',
    kind: 'invite',
    expiresAt: new Date(Date.now() + 60_000),
    usedAt: null,
    revokedAt: null,
    user: {
      id: 'user-1',
      email: 'new.hire@nodus.by',
      displayName: 'Новиков Иван',
      status: 'invited',
      departmentId: 'department-1',
      positionId: 'position-1',
      activatedAt: null,
      invitedAt: new Date(),
      department: { name: 'Проектный отдел' },
      position: { name: 'Инженер' },
    },
    ...overrides,
  };
}

describe('InvitationsService (админ, #101)', () => {
  const invitations = {
    createToken: vi.fn(),
    findByHash: vi.fn(),
    revokeActive: vi.fn(),
    markUsed: vi.fn(),
    lockUser: vi.fn(),
    findUserById: vi.fn(),
    deleteUser: vi.fn(),
    grantEmployeeRoleIfNone: vi.fn(),
    lockExpiryCandidates: vi.fn(),
  };
  const users = {
    emailExists: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    findCardById: vi.fn(),
  };
  const passwords = {
    hash: vi.fn(async () => 'argon2-hash'),
    generateSecureToken: vi.fn(() => RAW_TOKEN),
  };
  const eventBus = { emit: vi.fn() };
  const references = {
    lockDepartmentTree: vi.fn(),
    ensureDepartment: vi.fn(),
    ensurePosition: vi.fn(),
    lockPositions: vi.fn(),
  };
  const managers = { recomputeUsers: vi.fn() };
  const guard = {
    assertEffectiveRolesHeld: vi.fn(),
    lockAdminRole: vi.fn(),
    liveActorPermissions: vi.fn(),
  };
  const fields = {
    lockRegistry: vi.fn(),
    prepareUpdate: vi.fn(async () => ({ next: {}, changes: [] })),
    definitions: vi.fn(),
  };
  const tx = { run: vi.fn(async (fn: (client: unknown) => unknown) => fn({})) };
  const systemMailer = {
    isAvailable: vi.fn(() => true),
    publicUrl: vi.fn(() => 'https://nodus.passatproekt.by'),
    send: vi.fn(
      async (): Promise<
        | { status: 'sent' | 'stub' | 'not_configured' }
        | {
            status: 'failed';
            reasonCode:
              'smtp_unavailable' | 'smtp_auth_failed' | 'smtp_rejected' | 'timeout' | 'unknown';
          }
      > => ({ status: 'sent' }),
    ),
  };

  let service: InvitationsService;

  beforeEach(() => {
    vi.clearAllMocks();
    tx.run.mockImplementation(async (fn: (client: unknown) => unknown) => fn({}));
    fields.definitions.mockResolvedValue([]);
    guard.liveActorPermissions.mockResolvedValue([
      Permission.DIRECTORY_MANAGE,
      Permission.USER_MANAGE,
    ]);
    systemMailer.isAvailable.mockReturnValue(true);
    systemMailer.publicUrl.mockReturnValue('https://nodus.passatproekt.by');
    systemMailer.send.mockResolvedValue({ status: 'sent' });
    service = new InvitationsService(
      invitations as never,
      users as never,
      passwords as never,
      tx as never,
      eventBus as never,
      references as never,
      managers as never,
      guard as never,
      fields as never,
      systemMailer as never,
    );
  });

  describe('создание', () => {
    it('дубль почты → DIRECTORY_EMAIL_TAKEN', async () => {
      users.emailExists.mockResolvedValue(true);
      await expect(service.createInvitation(DTO, ACTOR)).rejects.toMatchObject({
        code: ErrorCode.DIRECTORY_EMAIL_TAKEN,
      });
      expect(users.create).not.toHaveBeenCalled();
    });

    it('создаёт строку invited без пароля и одноразовую ссылку на 7 дней', async () => {
      users.emailExists.mockResolvedValue(false);
      users.create.mockResolvedValue({ id: 'user-1', email: DTO.email });
      invitations.createToken.mockImplementation(async () => ({
        id: 'token-1',
        userId: 'user-1',
        expiresAt: new Date(Date.now() + INVITE_TTL_MS),
      }));

      const result = await service.createInvitation(DTO, ACTOR);

      expect(users.create).toHaveBeenCalledWith(
        expect.objectContaining({
          email: 'new.hire@nodus.by',
          status: 'invited',
          passwordHash: null,
          invitedAt: expect.any(Date),
          activatedAt: null,
          displayName: 'Новиков Иван',
          workRate: 0.5,
          hiredAt: '2026-11-01',
        }),
        expect.anything(),
      );
      expect(references.ensureDepartment).toHaveBeenCalledWith(
        'department-1',
        'management',
        'departmentId',
        expect.anything(),
      );
      expect(references.lockDepartmentTree).toHaveBeenCalledWith(expect.anything());
      expect(managers.recomputeUsers).toHaveBeenCalledWith(['user-1'], expect.anything());
      expect(guard.assertEffectiveRolesHeld).toHaveBeenCalledWith(
        ACTOR,
        'user-1',
        [],
        expect.anything(),
        { includeInactive: true },
      );
      expect(invitations.createToken).toHaveBeenCalledWith(
        expect.objectContaining({ userId: 'user-1', kind: 'invite', createdBy: 'admin-1' }),
        expect.anything(),
      );
      expect(eventBus.emit).toHaveBeenCalledWith(
        expect.anything(),
        DIRECTORY_EVENTS.INVITATION_CREATED,
        expect.objectContaining({ userId: 'user-1', email: 'new.hire@nodus.by' }),
        expect.anything(),
      );
      expect(result.path).toBe(`/invite/${RAW_TOKEN}`);
      expect(result.mailDelivery).toEqual({ status: 'sent' });
      expect(systemMailer.send).toHaveBeenCalledWith(
        expect.objectContaining({ kind: 'invite', to: 'new.hire@nodus.by' }),
      );
      const expires = new Date(result.expiresAt).getTime();
      expect(expires - Date.now()).toBeGreaterThan(INVITE_TTL_MS - 5_000);
    });

    it('при отказе SMTP приглашение сохраняется и возвращается failed(reasonCode) (#991)', async () => {
      users.emailExists.mockResolvedValue(false);
      users.create.mockResolvedValue({ id: 'user-1', email: DTO.email });
      invitations.createToken.mockResolvedValue({
        id: 'token-1',
        userId: 'user-1',
        expiresAt: new Date(Date.now() + INVITE_TTL_MS),
      });
      systemMailer.send.mockResolvedValueOnce({ status: 'failed', reasonCode: 'smtp_unavailable' });

      const result = await service.createInvitation(DTO, ACTOR);

      expect(result.id).toBe('user-1');
      expect(result.mailDelivery).toEqual({ status: 'failed', reasonCode: 'smtp_unavailable' });
    });

    it('при выключенной системной почте не вызывает send и возвращает not_configured (#991)', async () => {
      users.emailExists.mockResolvedValue(false);
      users.create.mockResolvedValue({ id: 'user-1', email: DTO.email });
      invitations.createToken.mockResolvedValue({
        id: 'token-1',
        userId: 'user-1',
        expiresAt: new Date(Date.now() + INVITE_TTL_MS),
      });
      systemMailer.isAvailable.mockReturnValue(false);

      const result = await service.createInvitation(DTO, ACTOR);

      expect(result.mailDelivery).toEqual({ status: 'not_configured' });
      expect(systemMailer.send).not.toHaveBeenCalled();
    });

    it('обязательный атрибут не заполнен → 422 CUSTOM_FIELD_REQUIRED со списком', async () => {
      users.emailExists.mockResolvedValue(false);
      fields.definitions.mockResolvedValue([REQUIRED_FIELD]);
      fields.prepareUpdate.mockResolvedValue({ next: {}, changes: [] });

      await expect(service.createInvitation(DTO, ACTOR)).rejects.toMatchObject({
        code: ErrorCode.CUSTOM_FIELD_REQUIRED,
        httpStatus: 422,
        details: {
          fields: [{ fieldId: REQUIRED_FIELD.id, name: REQUIRED_FIELD.name }],
        },
      });
      expect(users.create).not.toHaveBeenCalled();
    });

    it('значения обязательных атрибутов уходят в карточку приглашённого', async () => {
      users.emailExists.mockResolvedValue(false);
      users.create.mockResolvedValue({ id: 'user-1', email: DTO.email });
      invitations.createToken.mockResolvedValue({
        id: 'token-1',
        userId: 'user-1',
        expiresAt: new Date(Date.now() + INVITE_TTL_MS),
      });
      fields.definitions.mockResolvedValue([REQUIRED_FIELD]);
      fields.prepareUpdate.mockResolvedValue({
        next: { [REQUIRED_FIELD.id]: 'Ведущий юрист' },
        changes: [],
      });

      await service.createInvitation(
        { ...DTO, customFields: { [REQUIRED_FIELD.id]: 'Ведущий юрист' } },
        ACTOR,
      );

      expect(fields.lockRegistry).toHaveBeenCalled();
      expect(fields.prepareUpdate).toHaveBeenCalledWith(
        {
          current: {},
          patch: { [REQUIRED_FIELD.id]: 'Ведущий юрист' },
          actor: ACTOR,
          target: { kind: 'employee' },
        },
        expect.anything(),
      );
      expect(users.create).toHaveBeenCalledWith(
        expect.objectContaining({
          customFields: { [REQUIRED_FIELD.id]: 'Ведущий юрист' },
        }),
        expect.anything(),
      );
    });

    it('гонка уникального email (P2002) → DIRECTORY_EMAIL_TAKEN', async () => {
      users.emailExists.mockResolvedValue(false);
      users.create.mockRejectedValue(Object.assign(new Error('unique'), { code: 'P2002' }));
      await expect(service.createInvitation(DTO, ACTOR)).rejects.toMatchObject({
        code: ErrorCode.DIRECTORY_EMAIL_TAKEN,
      });
    });
  });

  describe('перевыпуск и отмена', () => {
    it('перевыпуск приглашённого: прежние гаснут, новая ссылка и событие', async () => {
      invitations.lockUser.mockResolvedValue({
        id: 'user-1',
        status: 'invited',
        activatedAt: null,
      });
      invitations.findUserById.mockResolvedValue(tokenEntry().user);
      invitations.createToken.mockResolvedValue({
        id: 'token-2',
        userId: 'user-1',
        expiresAt: new Date(Date.now() + INVITE_TTL_MS),
      });

      const result = await service.reissueInvitation('user-1', ACTOR);

      expect(invitations.revokeActive).toHaveBeenCalledWith('user-1', 'invite', expect.anything());
      expect(result.path).toBe(`/invite/${RAW_TOKEN}`);
      expect(result.mailDelivery).toEqual({ status: 'sent' });
      expect(systemMailer.send).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: 'invite_reissue',
          to: 'new.hire@nodus.by',
        }),
      );
      expect(eventBus.emit).toHaveBeenCalledWith(
        expect.anything(),
        DIRECTORY_EVENTS.INVITATION_CREATED,
        expect.objectContaining({ userId: 'user-1', email: 'new.hire@nodus.by' }),
        expect.anything(),
      );
    });

    it('перевыпуск не-приглашённого → CONFLICT', async () => {
      invitations.lockUser.mockResolvedValue({
        id: 'user-1',
        status: 'active',
        activatedAt: new Date(),
      });
      await expect(service.reissueInvitation('user-1', ACTOR)).rejects.toMatchObject({
        code: ErrorCode.CONFLICT,
      });
      expect(invitations.createToken).not.toHaveBeenCalled();
    });

    it('отмена никогда не активированной строки удаляет её и шлёт user.deleted', async () => {
      invitations.lockUser.mockResolvedValue({
        id: 'user-1',
        status: 'invited',
        activatedAt: null,
      });
      invitations.findUserById.mockResolvedValue(tokenEntry().user);

      await service.cancelInvitation('user-1', ACTOR);

      expect(invitations.deleteUser).toHaveBeenCalledWith('user-1', expect.anything());
      const types = eventBus.emit.mock.calls.map((call) => call[1]);
      expect(types).toContain(DIRECTORY_EVENTS.INVITATION_REVOKED);
      expect(types).toContain(DIRECTORY_EVENTS.USER_DELETED);
      expect(users.update).not.toHaveBeenCalled();
    });

    it('отмена бывшего сотрудника возвращает «Уволен» и шлёт user.deactivated', async () => {
      invitations.lockUser.mockResolvedValue({
        id: 'user-1',
        status: 'invited',
        activatedAt: new Date('2026-01-01T00:00:00Z'),
      });
      invitations.findUserById.mockResolvedValue(tokenEntry().user);

      await service.cancelInvitation('user-1', ACTOR);

      expect(users.update).toHaveBeenCalledWith(
        'user-1',
        { status: 'deactivated' },
        expect.anything(),
      );
      const types = eventBus.emit.mock.calls.map((call) => call[1]);
      expect(types).toContain(DIRECTORY_EVENTS.USER_DEACTIVATED);
      expect(invitations.deleteUser).not.toHaveBeenCalled();
    });
  });

  describe('сброс пароля', () => {
    it('неизвестный сотрудник → NOT_FOUND', async () => {
      invitations.lockUser.mockResolvedValue(null);
      await expect(service.issuePasswordReset('nope', ACTOR)).rejects.toMatchObject({
        code: ErrorCode.NOT_FOUND,
      });
    });

    it('приглашённому и уволенному сброс не выпускается → CONFLICT', async () => {
      invitations.lockUser.mockResolvedValue({
        id: 'user-1',
        status: 'invited',
        activatedAt: null,
      });
      await expect(service.issuePasswordReset('user-1', ACTOR)).rejects.toMatchObject({
        code: ErrorCode.CONFLICT,
      });
      invitations.lockUser.mockResolvedValue({ id: 'user-1', status: 'deactivated' });
      await expect(service.issuePasswordReset('user-1', ACTOR)).rejects.toMatchObject({
        code: ErrorCode.CONFLICT,
      });
      expect(invitations.createToken).not.toHaveBeenCalled();
    });

    it('себе сброс не выпускается → DIRECTORY_SELF_RESET, до чтения строки', async () => {
      const selfReset = { code: ErrorCode.DIRECTORY_SELF_RESET };
      await expect(service.issuePasswordReset(ACTOR.id, ACTOR)).rejects.toMatchObject(selfReset);
      // UUID верхнего регистра не обходит запрет (канонизация id).
      await expect(service.issuePasswordReset(ACTOR.id.toUpperCase(), ACTOR)).rejects.toMatchObject(
        selfReset,
      );
      expect(invitations.lockUser).not.toHaveBeenCalled();
      expect(invitations.createToken).not.toHaveBeenCalled();
    });

    it('действующему выпускается reset-ссылка на 24 часа + событие отзыва', async () => {
      invitations.lockUser.mockResolvedValue({ id: 'user-1', status: 'active' });
      invitations.findUserById.mockResolvedValue({
        id: 'user-1',
        email: 'user1@nodus.by',
        displayName: 'Иванов Иван',
      });
      invitations.createToken.mockImplementation(async () => ({
        id: 'token-2',
        userId: 'user-1',
        expiresAt: new Date(Date.now() + RESET_TTL_MS),
      }));

      const result = await service.issuePasswordReset('user-1', ACTOR);

      expect(result.path).toMatch(/^\/reset\//);
      expect(result.mailDelivery).toEqual({ status: 'sent' });
      expect(systemMailer.send).toHaveBeenCalledWith(
        expect.objectContaining({ kind: 'admin_password_reset', to: 'user1@nodus.by' }),
      );
      expect(eventBus.emit).toHaveBeenCalledWith(
        expect.anything(),
        DIRECTORY_EVENTS.USER_PASSWORD_RESET_ISSUED,
        { userId: 'user-1', byAdminId: 'admin-1' },
        expect.anything(),
      );
      const expires = new Date(result.expiresAt).getTime();
      expect(expires - Date.now()).toBeGreaterThan(RESET_TTL_MS - 5_000);
    });
  });

  describe('автоистечение', () => {
    it('новая строка удаляется, бывший сотрудник возвращается в «Уволен»', async () => {
      invitations.lockExpiryCandidates.mockResolvedValue([
        { id: 'new-user', activatedAt: null },
        { id: 'former', activatedAt: new Date('2026-01-01T00:00:00Z') },
      ]);

      const result = await service.expireInvitations(50);

      expect(result).toEqual([
        { userId: 'new-user', removed: true },
        { userId: 'former', removed: false },
      ]);
      expect(invitations.deleteUser).toHaveBeenCalledWith('new-user', expect.anything());
      expect(users.update).toHaveBeenCalledWith(
        'former',
        { status: 'deactivated' },
        expect.anything(),
      );
      const types = eventBus.emit.mock.calls.map((call) => call[1]);
      expect(types.filter((type) => type === DIRECTORY_EVENTS.INVITATION_EXPIRED)).toHaveLength(2);
      expect(types).toContain(DIRECTORY_EVENTS.USER_DELETED);
      expect(types).toContain(DIRECTORY_EVENTS.USER_DEACTIVATED);
    });
  });
});
