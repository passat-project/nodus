import { describe, expect, it } from 'vitest';

import {
  DEFAULT_RESOURCE_TYPE_ACCESS,
  RESTRICTED_RESOURCE_TYPE_ACCESS,
  resolveResourceTypeViewerAccess,
} from './resource-access.js';

const USER_ID = '00000000-0000-4000-8000-000000000001';
const DEPT_ID = '00000000-0000-4000-8000-000000000010';
const ROLE_ID = '00000000-0000-4000-8000-000000000100';

describe('resource-access: расчёт прав доступа к типу ресурса', () => {
  it('по умолчанию обычный сотрудник может бронировать, но не наполнять ресурсы', () => {
    expect(
      resolveResourceTypeViewerAccess(DEFAULT_RESOURCE_TYPE_ACCESS, {
        userId: USER_ID,
        departmentId: DEPT_ID,
        roleIds: [ROLE_ID],
        canManageAll: false,
      }),
    ).toEqual({ canBook: true, canManageResources: false });
  });

  it('держатель calendar.manage_all получает полный доступ даже при закрытом правиле', () => {
    expect(
      resolveResourceTypeViewerAccess(RESTRICTED_RESOURCE_TYPE_ACCESS, {
        userId: USER_ID,
        departmentId: null,
        roleIds: [],
        canManageAll: true,
      }),
    ).toEqual({ canBook: true, canManageResources: true });
  });

  it('сотрудник АХО получает право наполнения через роль, отдел или прямой userId', () => {
    const byRole = {
      book: DEFAULT_RESOURCE_TYPE_ACCESS.book,
      manageResources: {
        mode: 'restricted' as const,
        roleIds: [ROLE_ID],
        departmentIds: [],
        userIds: [],
      },
    };
    expect(
      resolveResourceTypeViewerAccess(byRole, {
        userId: USER_ID,
        departmentId: null,
        roleIds: [ROLE_ID],
        canManageAll: false,
      }).canManageResources,
    ).toBe(true);

    const byDept = {
      book: DEFAULT_RESOURCE_TYPE_ACCESS.book,
      manageResources: {
        mode: 'restricted' as const,
        roleIds: [],
        departmentIds: [DEPT_ID],
        userIds: [],
      },
    };
    expect(
      resolveResourceTypeViewerAccess(byDept, {
        userId: USER_ID,
        departmentId: DEPT_ID,
        roleIds: [],
        canManageAll: false,
      }).canManageResources,
    ).toBe(true);
  });
});
