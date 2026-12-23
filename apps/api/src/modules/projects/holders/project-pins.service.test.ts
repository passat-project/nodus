import { describe, expect, it, vi } from 'vitest';
import { Permission, type AuthUser, type ProjectListItem } from '@nodus/contracts';

import type { PrismaService } from '../../../core/database/prisma.service.js';
import type { ProjectParticipantsRepository } from '../project-participants.repository.js';
import type { ProjectsRepository } from '../projects.repository.js';
import { ProjectPinsController } from './project-pins.controller.js';
import { attachProjectPinFlags, ProjectPinsRepository } from './project-pins.repository.js';
import { ProjectPinsService } from './project-pins.service.js';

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
  it('закрепляет и открепляет открытый проект идемпотентно (узкий findVisibilityById)', async () => {
    const projects = {
      findVisibilityById: vi.fn().mockResolvedValue({ id: PROJECT_ID, visibility: 'open' }),
    } as unknown as ProjectsRepository;
    const participantsRepo = {
      hasRow: vi.fn().mockResolvedValue(false),
    } as unknown as ProjectParticipantsRepository;
    const pinsRepo = {
      pin: vi.fn().mockResolvedValue(undefined),
      unpin: vi.fn().mockResolvedValue(undefined),
    } as unknown as ProjectPinsRepository;
    const service = new ProjectPinsService(projects, participantsRepo, pinsRepo);

    await service.pin(makeUser(), PROJECT_ID);
    await service.unpin(makeUser(), PROJECT_ID);

    expect(projects.findVisibilityById).toHaveBeenCalledWith(PROJECT_ID);
    expect(participantsRepo.hasRow).not.toHaveBeenCalled();
    expect(pinsRepo.pin).toHaveBeenCalledWith(PROJECT_ID, USER_ID);
    expect(pinsRepo.unpin).toHaveBeenCalledWith(PROJECT_ID, USER_ID);
  });

  it('возвращает 404 для секретного проекта без участия и без project.view_secret', async () => {
    const projects = {
      findVisibilityById: vi.fn().mockResolvedValue({ id: PROJECT_ID, visibility: 'secret' }),
    } as unknown as ProjectsRepository;
    const participantsRepo = {
      hasRow: vi.fn().mockResolvedValue(false),
    } as unknown as ProjectParticipantsRepository;
    const pinsRepo = {
      pin: vi.fn(),
      unpin: vi.fn(),
    } as unknown as ProjectPinsRepository;
    const service = new ProjectPinsService(projects, participantsRepo, pinsRepo);

    await expect(service.pin(makeUser(), PROJECT_ID)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(service.unpin(makeUser(), PROJECT_ID)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    expect(participantsRepo.hasRow).toHaveBeenCalledWith(PROJECT_ID, USER_ID);
    expect(pinsRepo.pin).not.toHaveBeenCalled();
    expect(pinsRepo.unpin).not.toHaveBeenCalled();
  });

  it('разрешает закрепление секретного проекта для участника и обладателя project.view_secret', async () => {
    const projects = {
      findVisibilityById: vi.fn().mockResolvedValue({ id: PROJECT_ID, visibility: 'secret' }),
    } as unknown as ProjectsRepository;
    const participantsRepo = {
      hasRow: vi.fn().mockResolvedValue(true),
    } as unknown as ProjectParticipantsRepository;
    const pinsRepo = {
      pin: vi.fn().mockResolvedValue(undefined),
      unpin: vi.fn().mockResolvedValue(undefined),
    } as unknown as ProjectPinsRepository;
    const service = new ProjectPinsService(projects, participantsRepo, pinsRepo);

    await service.pin(makeUser(), PROJECT_ID);
    await service.pin(makeUser([Permission.PROJECT_VIEW_SECRET]), PROJECT_ID);
    expect(pinsRepo.pin).toHaveBeenCalledTimes(2);
  });

  it('attachProjectPinFlags корректно проставляет isPinned и pinnedAt для Date и ISO-строки', () => {
    const pinnedAt = new Date('2026-12-23T12:00:00.000Z');
    const items = [
      { id: 'p1' } as ProjectListItem,
      { id: 'p2' } as ProjectListItem,
      { id: 'p3' } as ProjectListItem,
    ];
    const result = attachProjectPinFlags(
      items,
      new Map<string, Date | string>([
        ['p1', pinnedAt],
        ['p2', '2026-12-23T12:00:00.123456Z'],
      ]),
    );
    expect(result[0]).toMatchObject({ isPinned: true, pinnedAt: '2026-12-23T12:00:00.000Z' });
    expect(result[1]).toMatchObject({ isPinned: true, pinnedAt: '2026-12-23T12:00:00.123456Z' });
    expect(result[2]).toMatchObject({ isPinned: false, pinnedAt: null });
  });
});

describe('ProjectPinsRepository и ProjectPinsController', () => {
  it('pinnedMapForUser, pin и unpin вызывают ожидаемые операции Prisma', async () => {
    const pinnedAt = new Date('2026-12-23T12:00:00.000Z');
    const prisma = {
      projectPin: {
        findMany: vi.fn().mockResolvedValue([{ projectId: PROJECT_ID, pinnedAt }]),
        upsert: vi.fn().mockResolvedValue(undefined),
        deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    } as unknown as PrismaService;
    const repo = new ProjectPinsRepository(prisma);

    expect((await repo.pinnedMapForUser(USER_ID, [])).size).toBe(0);
    const map = await repo.pinnedMapForUser(USER_ID, [PROJECT_ID]);
    expect(map.get(PROJECT_ID)).toEqual(pinnedAt);

    await repo.pin(PROJECT_ID, USER_ID);
    await repo.unpin(PROJECT_ID, USER_ID);
    expect(prisma.projectPin.upsert).toHaveBeenCalledTimes(1);
    expect(prisma.projectPin.deleteMany).toHaveBeenCalledWith({
      where: { projectId: PROJECT_ID, userId: USER_ID },
    });
  });

  it('ProjectPinsController делегирует pin/unpin сервису', async () => {
    const service = {
      pin: vi.fn().mockResolvedValue(undefined),
      unpin: vi.fn().mockResolvedValue(undefined),
    } as unknown as ProjectPinsService;
    const controller = new ProjectPinsController(service);
    const user = makeUser();

    await controller.pin(PROJECT_ID, user);
    await controller.unpin(PROJECT_ID, user);
    expect(service.pin).toHaveBeenCalledWith(user, PROJECT_ID);
    expect(service.unpin).toHaveBeenCalledWith(user, PROJECT_ID);
  });
});
