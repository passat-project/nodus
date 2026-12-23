import { describe, expect, it, vi } from 'vitest';
import { Permission, type AuthUser, type ProjectListItem } from '@nodus/contracts';

import { attachProjectPinFlags, type ProjectPinsRepository } from './project-pins.repository.js';
import { ProjectPinsService } from './project-pins.service.js';
import type { ProjectsRepository } from '../projects.repository.js';

const USER_ID = '00000000-0000-4000-8000-000000000010';
const PROJECT_ID = '00000000-0000-4000-8000-000000000020';

function makeUser(permissions: string[] = []): AuthUser {
  return {
    id: USER_ID,
    email: 'test@nodus.local',
    displayName: 'Тест Пользователь',
    avatarUrl: null,
    roles: [],
    permissions,
    departmentId: null,
    isActive: true,
    mustChangePassword: false,
  } as unknown as AuthUser;
}

describe('ProjectPinsService', () => {
  it('закрепляет и открепляет открытый проект идемпотентно', async () => {
    const projects = {
      findById: vi.fn().mockResolvedValue({ id: PROJECT_ID, visibility: 'open' }),
      participantProjectIds: vi.fn().mockResolvedValue([]),
    } as unknown as ProjectsRepository;
    const pinsRepo = {
      pin: vi.fn().mockResolvedValue(undefined),
      unpin: vi.fn().mockResolvedValue(undefined),
    } as unknown as ProjectPinsRepository;
    const service = new ProjectPinsService(projects, pinsRepo);

    await service.pin(makeUser(), PROJECT_ID);
    await service.unpin(makeUser(), PROJECT_ID);

    expect(pinsRepo.pin).toHaveBeenCalledWith(PROJECT_ID, USER_ID);
    expect(pinsRepo.unpin).toHaveBeenCalledWith(PROJECT_ID, USER_ID);
  });

  it('возвращает 404 для секретного проекта без участия и без project.view_secret', async () => {
    const projects = {
      findById: vi.fn().mockResolvedValue({ id: PROJECT_ID, visibility: 'secret' }),
      participantProjectIds: vi.fn().mockResolvedValue([]),
    } as unknown as ProjectsRepository;
    const pinsRepo = {
      pin: vi.fn(),
      unpin: vi.fn(),
    } as unknown as ProjectPinsRepository;
    const service = new ProjectPinsService(projects, pinsRepo);

    await expect(service.pin(makeUser(), PROJECT_ID)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(service.unpin(makeUser(), PROJECT_ID)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    expect(pinsRepo.pin).not.toHaveBeenCalled();
    expect(pinsRepo.unpin).not.toHaveBeenCalled();
  });

  it('разрешает закрепление секретного проекта для обладателя project.view_secret', async () => {
    const projects = {
      findById: vi.fn().mockResolvedValue({ id: PROJECT_ID, visibility: 'secret' }),
      participantProjectIds: vi.fn().mockResolvedValue([]),
    } as unknown as ProjectsRepository;
    const pinsRepo = {
      pin: vi.fn().mockResolvedValue(undefined),
      unpin: vi.fn().mockResolvedValue(undefined),
    } as unknown as ProjectPinsRepository;
    const service = new ProjectPinsService(projects, pinsRepo);

    await service.pin(makeUser([Permission.PROJECT_VIEW_SECRET]), PROJECT_ID);
    expect(pinsRepo.pin).toHaveBeenCalledWith(PROJECT_ID, USER_ID);
  });

  it('attachProjectPinFlags корректно проставляет isPinned и pinnedAt', () => {
    const pinnedAt = new Date('2026-12-23T12:00:00.000Z');
    const items = [{ id: 'p1' } as ProjectListItem, { id: 'p2' } as ProjectListItem];
    const result = attachProjectPinFlags(items, new Map([['p1', pinnedAt]]));
    expect(result[0]).toMatchObject({ isPinned: true, pinnedAt: '2026-12-23T12:00:00.000Z' });
    expect(result[1]).toMatchObject({ isPinned: false, pinnedAt: null });
  });
});
