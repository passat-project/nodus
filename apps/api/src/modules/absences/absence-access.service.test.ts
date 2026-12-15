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
