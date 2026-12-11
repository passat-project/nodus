import { describe, expect, it, vi } from 'vitest';
import { Permission, type AuthUser } from '@nodus/contracts';

import { DomainException } from '../../../core/errors/domain-exception.js';
import { ProjectCountersService } from './project-counters.service.js';

const USER: AuthUser = {
  id: 'u1',
  email: 'u1@nodus.local',
  displayName: 'Иван',
  permissions: [],
};

describe('ProjectCountersService (#1416)', () => {
  it('считает счётчики с учётом участия и права project.view_secret', async () => {
    const projects = { participantProjectIds: vi.fn().mockResolvedValue(['p1']) };
    const holdersRepo = {
      countSummary: vi.fn().mockResolvedValue({
        actionRequired: 2,
        buckets: { urgent: 0, important: 1, normal: 1, quiet: 0 },
      }),
    };
    const service = new ProjectCountersService(projects as never, holdersRepo as never);
    const res = await service.counters({ ...USER, permissions: [Permission.PROJECT_VIEW_SECRET] });
    expect(res.actionRequired).toBe(2);
    expect(holdersRepo.countSummary).toHaveBeenCalledWith('u1', ['p1'], true, expect.any(Date));
  });

  it('отклоняет markViewed с 404 для секретного проекта без участия', async () => {
    const projects = {
      findById: vi.fn().mockResolvedValue({ id: 'p-secret', visibility: 'secret' }),
      participantProjectIds: vi.fn().mockResolvedValue([]),
    };
    const holdersRepo = { markViewed: vi.fn() };
    const service = new ProjectCountersService(projects as never, holdersRepo as never);

    await expect(service.markViewed(USER, 'p-secret')).rejects.toBeInstanceOf(DomainException);
    expect(holdersRepo.markViewed).not.toHaveBeenCalled();
  });

  it('фиксирует просмотр открытого проекта', async () => {
    const projects = {
      findById: vi.fn().mockResolvedValue({ id: 'p-open', visibility: 'open' }),
      participantProjectIds: vi.fn(),
    };
    const holdersRepo = { markViewed: vi.fn().mockResolvedValue(undefined) };
    const service = new ProjectCountersService(projects as never, holdersRepo as never);

    await service.markViewed(USER, 'p-open');
    expect(holdersRepo.markViewed).toHaveBeenCalledWith('p-open', 'u1');
  });
});
