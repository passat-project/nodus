import { describe, expect, it, vi } from 'vitest';
import type { AuthUser, CreateSavedViewBody } from '@nodus/contracts';

import { SavedViewsService } from './saved-views.service.js';

const REGISTRY_ID = '00000000-0000-4000-8000-000000000601';
const VIEW_ID = '00000000-0000-4000-8000-000000000602';
const USER: AuthUser = {
  id: '00000000-0000-4000-8000-000000000603',
  email: 'user@nodus.local',
  displayName: 'Пользователь',
  role: 'member',
  permissions: [],
} as unknown as AuthUser;

/** Собирает строку сохранённого вида из БД для тестов сервиса. */
function makeRow(patch: Record<string, unknown> = {}) {
  const now = new Date('2026-12-03T10:00:00.000Z');
  return {
    id: VIEW_ID,
    name: 'Мой вид реестра',
    entity: 'registry_row',
    level: 'personal',
    ownerId: USER.id,
    createdBy: USER.id,
    projectId: null,
    typeId: null,
    registryId: REGISTRY_ID,
    scopeJson: { kind: 'registry', registryId: REGISTRY_ID },
    configJson: {
      filter: [],
      sort: [],
      group: null,
      totals: [],
      columns: [],
    },
    createdAt: now,
    updatedAt: now,
    ...patch,
  };
}

/** Создаёт экземпляр SavedViewsService с заглушками репозитория и порта реестров. */
function makeService(canView = true) {
  const repo = {
    create: vi.fn(async () => makeRow()),
    personalInRegistry: vi.fn(async () => [makeRow()]),
  };
  const registries = {
    canViewRegistry: vi.fn(async () => canView),
  };
  const service = new SavedViewsService(
    repo as never,
    {} as never,
    {} as never,
    registries as never,
  );
  return { service, repo, registries };
}

describe('SavedViewsService для рамки реестра (#636)', () => {
  it('list: возвращает личные виды реестра при наличии права просмотра и 404 при отказе', async () => {
    const { service, repo, registries } = makeService(true);
    const list = await service.list(USER, { kind: 'registry', registryId: REGISTRY_ID });

    expect(registries.canViewRegistry).toHaveBeenCalledWith(REGISTRY_ID, USER);
    expect(repo.personalInRegistry).toHaveBeenCalledWith(USER.id, REGISTRY_ID);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      id: VIEW_ID,
      scope: { kind: 'registry', registryId: REGISTRY_ID },
    });

    const denied = makeService(false);
    await expect(
      denied.service.list(USER, { kind: 'registry', registryId: REGISTRY_ID }),
    ).rejects.toThrow('Registry not found');
    expect(denied.repo.personalInRegistry).not.toHaveBeenCalled();
  });

  it('create: создаёт личный вид в реестре при доступе и отклоняет при отсутствии права или неверном level', async () => {
    const body = {
      name: 'Вид реестра',
      entity: 'registry_row',
      scope: { kind: 'registry', registryId: REGISTRY_ID },
      filter: [],
      sort: [],
      totals: [],
      columns: [],
    } as unknown as CreateSavedViewBody;

    const { service, repo, registries } = makeService(true);
    const created = await service.create(USER, body);
    expect(registries.canViewRegistry).toHaveBeenCalledWith(REGISTRY_ID, USER);
    expect(repo.create).toHaveBeenCalledWith(body, 'personal', USER.id);
    expect(created.id).toBe(VIEW_ID);

    const denied = makeService(false);
    await expect(denied.service.create(USER, body)).rejects.toThrow('Registry not found');
    expect(denied.repo.create).not.toHaveBeenCalled();

    // Для рамки registry допустим только level === 'personal'.
    await expect(
      service.create(USER, { ...body, level: 'project' } as CreateSavedViewBody),
    ).rejects.toThrow('View level does not match its scope');
  });

  it('list и create работают fail-closed без порта registries (возвращают 404)', async () => {
    const repo = {
      create: vi.fn(async () => makeRow()),
      personalInRegistry: vi.fn(async () => [makeRow()]),
    };
    const service = new SavedViewsService(repo as never, {} as never, {} as never);

    await expect(service.list(USER, { kind: 'registry', registryId: REGISTRY_ID })).rejects.toThrow(
      'Registry not found',
    );

    const body = {
      name: 'Вид',
      entity: 'registry_row',
      scope: { kind: 'registry', registryId: REGISTRY_ID },
      filter: [],
      sort: [],
      totals: [],
      columns: [],
    } as unknown as CreateSavedViewBody;
    await expect(service.create(USER, body)).rejects.toThrow('Registry not found');
    expect(repo.create).not.toHaveBeenCalled();
  });
});
