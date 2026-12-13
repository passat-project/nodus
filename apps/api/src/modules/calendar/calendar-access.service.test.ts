import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_RESOURCE_TYPE_ACCESS,
  Permission,
  RESTRICTED_RESOURCE_TYPE_ACCESS,
  type AuthUser,
  type ResourceAccessActor,
  type ResourceTypeViewerAccess,
} from '@nodus/contracts';

import {
  CalendarAccessService,
  hasCalendarManageAll,
  hasWorkflowManage,
  parseResourceTypeAccess,
  parseResourceTypeForm,
} from './calendar-access.service.js';

/** Идентификатор тестируемого пользователя. */
const USER_ID = '00000000-0000-4000-8000-000000000001';
/** Идентификатор постороннего пользователя. */
const OTHER_ID = '00000000-0000-4000-8000-000000000002';

/** Фабрика объекта авторизованного пользователя. */
function makeUser(permissions: string[]): AuthUser {
  return {
    id: USER_ID,
    email: 'user@nodus.test',
    displayName: 'Иван Петров',
    permissions,
  };
}

/** Фабрика базового контекста актёра. */
function makeActor(overrides: Partial<ResourceAccessActor> = {}): ResourceAccessActor {
  return {
    userId: USER_ID,
    departmentId: 'dept-1',
    roleIds: ['role-1'],
    canManageAll: false,
    ...overrides,
  };
}

describe('Хелперы calendar-access.service', () => {
  it('parseResourceTypeAccess возвращает валидную матрицу и fail-closed при битом JSON', () => {
    expect(parseResourceTypeAccess(DEFAULT_RESOURCE_TYPE_ACCESS)).toEqual(
      DEFAULT_RESOURCE_TYPE_ACCESS,
    );
    expect(parseResourceTypeAccess(null)).toEqual(RESTRICTED_RESOURCE_TYPE_ACCESS);
    expect(parseResourceTypeAccess({ book: { mode: 'broken' } })).toEqual(
      RESTRICTED_RESOURCE_TYPE_ACCESS,
    );
  });

  it('parseResourceTypeForm разбирает валидную форму и возвращает пустую при ошибке', () => {
    const valid = {
      fields: [{ fieldId: '00000000-0000-4000-8000-0000000000f1', state: 'required' }],
    };
    expect(parseResourceTypeForm(valid)).toEqual(valid);
    expect(parseResourceTypeForm('broken')).toEqual({ fields: [] });
  });

  it('hasCalendarManageAll и hasWorkflowManage проверяют строго профильные права без CORE_ADMIN', () => {
    expect(hasCalendarManageAll(makeUser([Permission.CALENDAR_MANAGE_ALL]))).toBe(true);
    expect(hasCalendarManageAll(makeUser([Permission.CORE_ADMIN]))).toBe(false);
    expect(hasCalendarManageAll(makeUser([Permission.WORKFLOW_MANAGE]))).toBe(false);

    expect(hasWorkflowManage(makeUser([Permission.WORKFLOW_MANAGE]))).toBe(true);
    expect(hasWorkflowManage(makeUser([Permission.CORE_ADMIN]))).toBe(false);
    expect(hasWorkflowManage(makeUser([Permission.CALENDAR_MANAGE_ALL]))).toBe(false);
  });
});

describe('CalendarAccessService', () => {
  it('resolveActor возвращает canManageAll без запросов в роли и оргструктуру для админа', async () => {
    const roles = { effectiveRoleIds: vi.fn(), memberIdsOfRoles: vi.fn() };
    const org = { departmentAncestorIds: vi.fn() };
    const users = {
      listActiveIds: vi.fn(),
      findIdsByDepartments: vi.fn(),
      filterActiveUserIds: vi.fn(),
    };
    const service = new CalendarAccessService(roles as never, org as never, users as never);

    const actor = await service.resolveActor(makeUser([Permission.CALENDAR_MANAGE_ALL]));
    expect(actor).toEqual({
      userId: USER_ID,
      departmentId: null,
      departmentIds: [],
      roleIds: [],
      canManageAll: true,
    });
    expect(roles.effectiveRoleIds).not.toHaveBeenCalled();
    expect(org.departmentAncestorIds).not.toHaveBeenCalled();
  });

  it('resolveActor загружает роли и цепочку отделов обычного сотрудника с передачей tx', async () => {
    const roles = { effectiveRoleIds: vi.fn().mockResolvedValue(['r1', 'r2']) };
    const org = { departmentAncestorIds: vi.fn().mockResolvedValue(['dept-9', 'dept-root']) };
    const users = {};
    const tx = { tag: 'tx' } as never;
    const service = new CalendarAccessService(roles as never, org as never, users as never);

    const actor = await service.resolveActor(makeUser([]), tx);
    expect(actor).toEqual({
      userId: USER_ID,
      departmentId: 'dept-9',
      departmentIds: ['dept-9', 'dept-root'],
      roleIds: ['r1', 'r2'],
      canManageAll: false,
    });
    expect(roles.effectiveRoleIds).toHaveBeenCalledWith(USER_ID, tx);
    expect(org.departmentAncestorIds).toHaveBeenCalledWith(USER_ID, tx);
  });

  it('viewerFor вычисляет права зрителя по accessJson', () => {
    const service = new CalendarAccessService({} as never, {} as never, {} as never);
    const viewer = service.viewerFor(DEFAULT_RESOURCE_TYPE_ACCESS, makeActor());
    expect(viewer).toEqual({ canBook: true, canManageResources: false });

    const adminViewer = service.viewerFor(
      RESTRICTED_RESOURCE_TYPE_ACCESS,
      makeActor({ canManageAll: true }),
    );
    expect(adminViewer).toEqual({ canBook: true, canManageResources: true });
  });

  it('resolveApprovalManagerUserIds при mode=all возвращает всех активных пользователей', async () => {
    const users = { listActiveIds: vi.fn().mockResolvedValue(['u1', 'u2']) };
    const service = new CalendarAccessService({} as never, {} as never, users as never);
    const tx = { tag: 'tx' } as never;

    const result = await service.resolveApprovalManagerUserIds(
      {
        book: { mode: 'all' },
        manageResources: { mode: 'all' },
      },
      tx,
    );
    expect(result).toEqual(['u1', 'u2']);
    expect(users.listActiveIds).toHaveBeenCalledWith(tx);
  });

  it('resolveApprovalManagerUserIds при mode=restricted объединяет роли, отделы и прямых пользователей без дублей', async () => {
    const roleUuid = '00000000-0000-4000-8000-0000000000a1';
    const deptUuid = '00000000-0000-4000-8000-0000000000b1';
    const u3 = '00000000-0000-4000-8000-0000000000c3';
    const u4 = '00000000-0000-4000-8000-0000000000c4';
    const roles = { memberIdsOfRoles: vi.fn().mockResolvedValue(['u1', 'u2']) };
    const users = {
      findIdsByDepartments: vi.fn().mockResolvedValue(['u2', u3]),
      filterActiveUserIds: vi.fn().mockResolvedValue([u3, u4]),
    };
    const service = new CalendarAccessService(roles as never, {} as never, users as never);

    const result = await service.resolveApprovalManagerUserIds({
      book: { mode: 'all' },
      manageResources: {
        mode: 'restricted',
        roleIds: [roleUuid],
        departmentIds: [deptUuid],
        userIds: [u3, u4],
      },
    });
    expect(result).toEqual(['u1', 'u2', u3, u4]);
  });

  it('resolveApprovalManagerUserIds не падает при пустых списках и отсутствии опциональных методов портов', async () => {
    const roles = {};
    const users = { filterActiveUserIds: vi.fn().mockResolvedValue([]) };
    const service = new CalendarAccessService(roles as never, {} as never, users as never);

    const result = await service.resolveApprovalManagerUserIds({
      book: { mode: 'all' },
      manageResources: {
        mode: 'restricted',
        roleIds: ['00000000-0000-4000-8000-0000000000a1'],
        departmentIds: ['00000000-0000-4000-8000-0000000000b1'],
        userIds: [],
      },
    });
    expect(result).toEqual([]);
    expect(users.filterActiveUserIds).not.toHaveBeenCalled();
  });

  it('canSeeDetails учитывает админа, менеджера типа, держателя, автора и владельцев ресурсов', () => {
    const service = new CalendarAccessService({} as never, {} as never, {} as never);
    const baseViewer: ResourceTypeViewerAccess = { canBook: true, canManageResources: false };
    const baseInput = {
      actor: makeActor(),
      viewer: baseViewer,
      holderUserId: OTHER_ID,
      createdById: OTHER_ID,
      resourceOwnerId: OTHER_ID,
      linkedResourceOwnerId: OTHER_ID,
    };

    expect(service.canSeeDetails(baseInput)).toBe(false);
    expect(service.canSeeDetails({ ...baseInput, actor: makeActor({ canManageAll: true }) })).toBe(
      true,
    );
    expect(
      service.canSeeDetails({ ...baseInput, viewer: { canBook: true, canManageResources: true } }),
    ).toBe(true);
    expect(service.canSeeDetails({ ...baseInput, holderUserId: USER_ID })).toBe(true);
    expect(service.canSeeDetails({ ...baseInput, createdById: USER_ID })).toBe(true);
    expect(service.canSeeDetails({ ...baseInput, resourceOwnerId: USER_ID })).toBe(true);
    expect(service.canSeeDetails({ ...baseInput, linkedResourceOwnerId: USER_ID })).toBe(true);
  });

  it('canDecide не даёт владельцу связанного ресурса обходить согласование основного типа', () => {
    const service = new CalendarAccessService({} as never, {} as never, {} as never);
    const baseViewer: ResourceTypeViewerAccess = { canBook: true, canManageResources: false };
    const baseInput = {
      actor: makeActor(),
      viewer: baseViewer,
      resourceOwnerId: OTHER_ID,
      linkedResourceOwnerId: OTHER_ID,
    };

    expect(service.canDecide(baseInput)).toBe(false);
    expect(service.canDecide({ ...baseInput, actor: makeActor({ canManageAll: true }) })).toBe(
      true,
    );
    expect(
      service.canDecide({ ...baseInput, viewer: { canBook: true, canManageResources: true } }),
    ).toBe(true);
    expect(service.canDecide({ ...baseInput, resourceOwnerId: USER_ID })).toBe(true);
    // При requiresApproval основного типа водитель не может обойти ответственного за основной ресурс.
    expect(
      service.canDecide({ ...baseInput, linkedResourceOwnerId: USER_ID, requiresApproval: true }),
    ).toBe(false);
    // Если согласования требует только связанный тип — менеджер основного типа не может его утвердить.
    expect(
      service.canDecide({
        ...baseInput,
        viewer: { canBook: true, canManageResources: true },
        requiresApproval: false,
        linkedRequiresApproval: true,
        linkedViewer: { canBook: true, canManageResources: false },
      }),
    ).toBe(false);
    // Но владелец связанного типа вправе утверждать, когда согласование нужно только на связанный тип.
    expect(
      service.canDecide({
        ...baseInput,
        linkedResourceOwnerId: USER_ID,
        requiresApproval: false,
        linkedRequiresApproval: true,
      }),
    ).toBe(true);
    // Если оба контура требуют согласования — нужны права на оба (одного владельца авто недостаточно).
    expect(
      service.canDecide({
        ...baseInput,
        resourceOwnerId: USER_ID,
        linkedResourceOwnerId: OTHER_ID,
        requiresApproval: true,
        linkedRequiresApproval: true,
      }),
    ).toBe(false);
  });

  it('canManageBooking исключает владельца связанного ресурса, а canSeeRowDetails наследует приватность родителя', () => {
    const service = new CalendarAccessService({} as never, {} as never, {} as never);
    const baseViewer: ResourceTypeViewerAccess = { canBook: true, canManageResources: false };
    expect(
      service.canManageBooking({
        actor: makeActor(),
        viewer: baseViewer,
        holderUserId: OTHER_ID,
        createdById: OTHER_ID,
        resourceOwnerId: OTHER_ID,
      }),
    ).toBe(false);
    expect(
      service.canManageBooking({
        actor: makeActor(),
        viewer: baseViewer,
        holderUserId: OTHER_ID,
        createdById: OTHER_ID,
        resourceOwnerId: USER_ID,
      }),
    ).toBe(true);

    // Менеджер дочернего типа «Водители» без прав на родительский тип «Автомобили» не видит приватные детали.
    const driverManagerCanSee = service.canSeeRowDetails({
      actor: makeActor(),
      row: {
        holderUserId: OTHER_ID,
        createdById: OTHER_ID,
        resource: {
          ownerUserId: OTHER_ID,
          type: {
            accessJson: {
              book: { mode: 'all' },
              manageResources: { mode: 'all' },
            },
          },
        },
        linkedParentBooking: {
          holderUserId: OTHER_ID,
          createdById: OTHER_ID,
          resource: {
            ownerUserId: OTHER_ID,
            type: { accessJson: RESTRICTED_RESOURCE_TYPE_ACCESS },
          },
        },
      },
    });
    expect(driverManagerCanSee).toBe(false);

    // Отстранённый водитель (отменённая дочерняя бронь) теряет доступ к приватным деталям родителя.
    const cancelledChildCanSee = service.canSeeRowDetails({
      actor: makeActor(),
      row: {
        status: 'cancelled',
        holderUserId: OTHER_ID,
        createdById: OTHER_ID,
        resource: {
          ownerUserId: USER_ID,
          type: { accessJson: DEFAULT_RESOURCE_TYPE_ACCESS },
        },
        linkedParentBooking: {
          holderUserId: OTHER_ID,
          createdById: OTHER_ID,
          resource: {
            ownerUserId: OTHER_ID,
            type: { accessJson: RESTRICTED_RESOURCE_TYPE_ACCESS },
          },
        },
      },
    });
    expect(cancelledChildCanSee).toBe(false);
  });
});
