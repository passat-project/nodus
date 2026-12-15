import { describe, expect, it, vi } from 'vitest';
import { Permission } from '@nodus/contracts';

import { AbsenceAccessService } from './absence-access.service.js';

const ME = 'me';
const OTHER = 'other';

const actor = (permissions: string[]) => ({
  id: ME,
  email: 'me@example.test',
  displayName: 'Тест Тест',
  permissions,
});

describe('AbsenceAccessService.scopeOf (#1097)', () => {
  it('отдел кадров ведёт всех — подчинённых не запрашиваем', async () => {
    const org = { subordinateIds: vi.fn() };
    const service = new AbsenceAccessService(org as never);
    const result = await service.scopeOf(actor([Permission.ABSENCE_MANAGE]));
    expect(result.all).toBe(true);
    expect(org.subordinateIds).not.toHaveBeenCalled();
  });

  it('руководитель ведёт подчинённых по оргструктуре', async () => {
    const org = { subordinateIds: vi.fn().mockResolvedValue([OTHER]) };
    const service = new AbsenceAccessService(org as never);
    const result = await service.scopeOf(actor([Permission.ABSENCE_MANAGE_SUBORDINATES]));
    expect(result.all).toBe(false);
    expect([...result.subordinateIds]).toEqual([OTHER]);
    expect(org.subordinateIds).toHaveBeenCalledWith(ME);
  });

  it('без прав — только своё', async () => {
    const org = { subordinateIds: vi.fn() };
    const service = new AbsenceAccessService(org as never);
    const result = await service.scopeOf(actor([Permission.DIRECTORY_READ]));
    expect(result).toEqual({
      actorId: ME,
      all: false,
      subordinateIds: new Set(),
      canApprove: false,
    });
    expect(org.subordinateIds).not.toHaveBeenCalled();
  });

  it('право absence.approve выставляет canApprove: true', async () => {
    const org = { subordinateIds: vi.fn().mockResolvedValue([OTHER]) };
    const service = new AbsenceAccessService(org as never);
    const result = await service.scopeOf(
      actor([Permission.ABSENCE_MANAGE_SUBORDINATES, Permission.ABSENCE_APPROVE]),
    );
    expect(result.canApprove).toBe(true);
    expect([...result.subordinateIds]).toEqual([OTHER]);
  });
});

describe('AbsenceAccessService — справочник согласующих (#1485)', () => {
  it('без RoleMembershipReader возвращает пустой справочник', async () => {
    const org = { subordinateIds: vi.fn() };
    const service = new AbsenceAccessService(org as never);
    const dir = await service.buildApproverDirectory();
    expect(dir.companyApproverIds).toEqual([]);
    expect(dir.subordinateApprovers.size).toBe(0);
    expect(service.approversForUser(dir, 'u-emp')).toEqual([]);
  });

  it('разделяет согласующих по компании и по подчинённым и исключает инициатора', async () => {
    const org = {
      subordinateIds: vi.fn().mockImplementation((id: string) => {
        if (id === 'lead-1') return Promise.resolve(['emp-1', 'emp-2']);
        return Promise.resolve([]);
      }),
    };
    const roles = {
      holdersOf: vi.fn().mockImplementation((perm: Permission) => {
        if (perm === Permission.ABSENCE_APPROVE) {
          return Promise.resolve([{ id: 'hr-1' }, { id: 'lead-1' }, { id: 'no-scope' }]);
        }
        if (perm === Permission.ABSENCE_MANAGE) {
          return Promise.resolve([{ id: 'hr-1' }, { id: 'admin-only' }]);
        }
        if (perm === Permission.ABSENCE_MANAGE_SUBORDINATES) {
          return Promise.resolve([{ id: 'lead-1' }]);
        }
        return Promise.resolve([]);
      }),
    };

    const service = new AbsenceAccessService(org as never, roles as never);
    const dir = await service.buildApproverDirectory();

    expect(dir.companyApproverIds).toEqual(['hr-1']);
    expect([...(dir.subordinateApprovers.get('lead-1') ?? [])]).toEqual(['emp-1', 'emp-2']);
    expect(dir.subordinateApprovers.has('no-scope')).toBe(false);

    // Для подчинённого emp-1 приходят и кадровик, и руководитель.
    expect(service.approversForUser(dir, 'emp-1')).toEqual(['hr-1', 'lead-1']);
    // При исключении самого инициатора (например, lead-1 создаёт заявку подчинённому) — только hr-1.
    expect(service.approversForUser(dir, 'emp-1', 'lead-1')).toEqual(['hr-1']);
    // Для чужого сотрудника — только кадровик компании.
    expect(service.approversForUser(dir, 'emp-foreign')).toEqual(['hr-1']);

    // Обёртка resolveApproverRecipients возвращает тот же состав.
    const resolved = await service.resolveApproverRecipients('emp-2', 'hr-1');
    expect(resolved).toEqual(['lead-1']);
  });
});
