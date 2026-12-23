import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ErrorCode, PROJECT_EVENTS, type AuthUser } from '@nodus/contracts';

import { ProjectLifecycleService } from './project-lifecycle.service.js';

const ID = '00000000-0000-4000-8000-000000000001';
const MANAGER = '00000000-0000-4000-8000-0000000000a1';
const HIP = '00000000-0000-4000-8000-0000000000a2';
const HELPER = '00000000-0000-4000-8000-0000000000a3';

function user(id: string, permissions: string[] = []): AuthUser {
  return { id, email: 'u@nodus.by', displayName: 'u', permissions };
}

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: ID,
    managerId: MANAGER,
    assistantIds: [HELPER],
    visibility: 'open',
    status: 'active',
    workflowId: '51000000-0000-4000-8000-000000000001',
    stageId: '51000000-0000-4000-8100-000000000001',
    systemState: 'active',
    stateChangedAt: new Date('2026-10-01T10:00:00.000Z'),
    completedAt: null,
    archivedAt: null,
    createdAt: new Date('2026-10-01T10:00:00.000Z'),
    updatedAt: new Date('2026-10-01T10:00:00.000Z'),
    ...overrides,
  };
}

describe('ProjectLifecycleService (#52: статусы и передача, Т5/Т6)', () => {
  const repo = {
    update: vi.fn(),
    touch: vi.fn(),
    // Гард по свежей строке под FOR UPDATE (#866, AUD-013).
    lockForUpdate: vi.fn(),
    findById: vi.fn(),
  };
  const participantsRepo = { rowsOfProject: vi.fn(), add: vi.fn() };
  const members = { syncManagement: vi.fn() };
  const queries = { detail: vi.fn() };
  const projects = { loadForManage: vi.fn() };
  const profiles = { filterActiveUserIds: vi.fn() };
  const txRunner = { run: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({})) };
  const eventBus = { emit: vi.fn() };
  let service: ProjectLifecycleService;

  beforeEach(() => {
    vi.clearAllMocks();
    projects.loadForManage.mockResolvedValue({ row: row() });
    repo.update.mockResolvedValue(row());
    // Свежая строка под замком по умолчанию совпадает со снимком.
    repo.lockForUpdate.mockResolvedValue({ id: ID, visibility: 'open', status: 'active' });
    repo.findById.mockResolvedValue(row());
    participantsRepo.rowsOfProject.mockResolvedValue([]);
    profiles.filterActiveUserIds.mockImplementation(async (ids: string[]) => ids);
    queries.detail.mockResolvedValue({ id: ID });
    service = new ProjectLifecycleService(
      txRunner as never,
      eventBus as never,
      repo as never,
      participantsRepo as never,
      members as never,
      queries as never,
      projects as never,
      profiles as never,
    );
  });

  describe('archive / unarchive (#856: системный архив ортогонален маршруту)', () => {
    it('архивация завершённого проекта ставит archivedAt и производный status=archived, не трогая stageId', async () => {
      const completed = row({
        status: 'completed',
        systemState: 'closed',
        completedAt: new Date('2026-10-02T10:00:00.000Z'),
      });
      projects.loadForManage.mockResolvedValue({ row: completed });
      repo.findById.mockResolvedValue(completed);
      await service.archive(user(MANAGER), ID);
      expect(repo.update).toHaveBeenCalledWith(
        {},
        ID,
        expect.objectContaining({
          status: 'archived',
          archivedAt: expect.any(Date),
        }),
      );
      expect(eventBus.emit).toHaveBeenCalledWith(
        {},
        PROJECT_EVENTS.UPDATED,
        expect.objectContaining({
          projectId: ID,
          fields: ['archivedAt'],
          status: 'archived',
          archived: true,
        }),
        expect.anything(),
      );
    });

    it('незавершённый проект в архив отправить нельзя (422 PROJECT_NOT_COMPLETED)', async () => {
      await expect(service.archive(user(MANAGER), ID)).rejects.toMatchObject({
        code: ErrorCode.PROJECT_NOT_COMPLETED,
      });
      expect(repo.update).not.toHaveBeenCalled();
    });

    it('повторная архивация → 409 PROJECT_ALREADY_ARCHIVED', async () => {
      const archived = row({
        status: 'archived',
        systemState: 'closed',
        archivedAt: new Date('2026-10-03T10:00:00.000Z'),
      });
      projects.loadForManage.mockResolvedValue({ row: archived });
      repo.findById.mockResolvedValue(archived);
      await expect(service.archive(user(MANAGER), ID)).rejects.toMatchObject({
        code: ErrorCode.PROJECT_ALREADY_ARCHIVED,
      });
      expect(repo.update).not.toHaveBeenCalled();
    });

    it('возврат из архива — только руководитель или project.manage (помощник → 403)', async () => {
      const archived = row({
        status: 'archived',
        systemState: 'closed',
        archivedAt: new Date('2026-10-03T10:00:00.000Z'),
      });
      projects.loadForManage.mockResolvedValue({ row: archived });
      repo.findById.mockResolvedValue(archived);
      await expect(service.unarchive(user(HELPER), ID)).rejects.toMatchObject({
        code: ErrorCode.FORBIDDEN,
      });
      await service.unarchive(user(MANAGER), ID);
      expect(repo.update).toHaveBeenCalledWith(
        {},
        ID,
        expect.objectContaining({ archivedAt: null, status: 'completed' }),
      );
      await service.unarchive(user(HELPER, ['project.manage']), ID);
      expect(repo.update).toHaveBeenCalledTimes(2);
    });

    it('возврат неархивного проекта → 409 PROJECT_NOT_ARCHIVED', async () => {
      await expect(service.unarchive(user(MANAGER), ID)).rejects.toMatchObject({
        code: ErrorCode.PROJECT_NOT_ARCHIVED,
      });
      expect(repo.update).not.toHaveBeenCalled();
    });
  });

  describe('transfer (Т5: передача руководства)', () => {
    it('только действующий руководитель; новый РП вырезается из помощников', async () => {
      await expect(service.transfer(user(HELPER), ID, HIP)).rejects.toMatchObject({
        code: ErrorCode.FORBIDDEN,
      });

      projects.loadForManage.mockResolvedValue({ row: row({ assistantIds: [HELPER, HIP] }) });
      await service.transfer(user(MANAGER), ID, HIP);
      expect(repo.update).toHaveBeenCalledWith({}, ID, { managerId: HIP, assistantIds: [HELPER] });
    });

    it('прежний руководитель без иных источников → наблюдатель-создатель', async () => {
      participantsRepo.rowsOfProject.mockResolvedValueOnce([
        {
          projectId: ID,
          userId: MANAGER,
          source: 'manager',
          observerKind: null,
          createdAt: new Date(),
        },
      ]);
      await service.transfer(user(MANAGER), ID, HIP);
      expect(participantsRepo.add).toHaveBeenCalledWith({}, [
        { projectId: ID, userId: MANAGER, source: 'observer', observerKind: 'creator' },
      ]);
    });

    it('прежний руководитель — действующий помощник: строки observer не появляется', async () => {
      participantsRepo.rowsOfProject.mockResolvedValueOnce([
        {
          projectId: ID,
          userId: MANAGER,
          source: 'manager',
          observerKind: null,
          createdAt: new Date(),
        },
        {
          projectId: ID,
          userId: MANAGER,
          source: 'assistant',
          observerKind: null,
          createdAt: new Date(),
        },
      ]);
      await service.transfer(user(MANAGER), ID, HIP);
      expect(participantsRepo.add).not.toHaveBeenCalled();
      expect(members.syncManagement).toHaveBeenCalledWith(
        {},
        ID,
        { managerId: HIP, assistantIds: [HELPER] },
        { extraChanged: [MANAGER, HIP] },
      );
    });

    it('неактивный кандидат → 404', async () => {
      profiles.filterActiveUserIds.mockResolvedValueOnce([]);
      await expect(service.transfer(user(MANAGER), ID, HIP)).rejects.toMatchObject({
        code: ErrorCode.NOT_FOUND,
      });
    });
  });

  describe('гард по свежей строке под FOR UPDATE (#866, AUD-013)', () => {
    it('archive: параллельный запрос уже архивировал проект — 409 без повторной записи', async () => {
      const completed = row({ status: 'completed', systemState: 'closed', archivedAt: null });
      projects.loadForManage.mockResolvedValue({ row: completed });
      repo.findById.mockResolvedValue(
        row({
          status: 'archived',
          systemState: 'closed',
          archivedAt: new Date('2026-10-03T10:00:00.000Z'),
        }),
      );
      await expect(service.archive(user(MANAGER), ID)).rejects.toMatchObject({
        code: ErrorCode.PROJECT_ALREADY_ARCHIVED,
      });
      expect(repo.lockForUpdate).toHaveBeenCalledWith({}, ID);
      expect(repo.update).not.toHaveBeenCalled();
      expect(eventBus.emit).not.toHaveBeenCalled();
    });

    it('archive: актёра сняли с руководства параллельной передачей — 403', async () => {
      // Снимок: MANAGER — руководитель; под замком руководство уже у HIP.
      repo.findById.mockResolvedValue(
        row({ managerId: HIP, assistantIds: [], systemState: 'closed' }),
      );
      await expect(service.archive(user(MANAGER), ID)).rejects.toMatchObject({
        code: ErrorCode.FORBIDDEN,
      });
      expect(repo.update).not.toHaveBeenCalled();
    });

    it('unarchive: снимок «руководитель», но под замком руководство передано — 403', async () => {
      const archived = row({
        status: 'archived',
        systemState: 'closed',
        archivedAt: new Date('2026-10-03T10:00:00.000Z'),
      });
      projects.loadForManage.mockResolvedValue({ row: archived });
      repo.findById.mockResolvedValue(row({ ...archived, managerId: HIP }));
      await expect(service.unarchive(user(MANAGER), ID)).rejects.toMatchObject({
        code: ErrorCode.FORBIDDEN,
      });
      expect(repo.update).not.toHaveBeenCalled();
    });

    it('transfer: руководство уже передано параллельным запросом — прежний РП получает 403', async () => {
      repo.findById.mockResolvedValue(row({ managerId: HIP }));
      await expect(service.transfer(user(MANAGER), ID, HELPER)).rejects.toMatchObject({
        code: ErrorCode.FORBIDDEN,
      });
      expect(repo.update).not.toHaveBeenCalled();
      expect(members.syncManagement).not.toHaveBeenCalled();
    });

    it('transfer: администратор с project.manage передаёт руководство; наблюдателем становится прежний РП, а повтор тому же РП — no-op (#1794)', async () => {
      repo.findById.mockResolvedValue(row({ managerId: MANAGER, assistantIds: [HIP] }));
      participantsRepo.rowsOfProject.mockResolvedValue([
        { userId: MANAGER, source: 'manager', observerKind: null },
        { userId: HIP, source: 'assistant', observerKind: null },
      ]);
      const admin = user('admin-1', ['project.manage']);
      await service.transfer(admin, ID, HIP);

      expect(repo.update).toHaveBeenCalledWith({}, ID, { managerId: HIP, assistantIds: [] });
      expect(participantsRepo.add).toHaveBeenCalledWith({}, [
        { projectId: ID, userId: MANAGER, source: 'observer', observerKind: 'creator' },
      ]);
      expect(members.syncManagement).toHaveBeenCalled();

      // Повторная передача тому же руководителю — тихий no-op без записи и событий.
      vi.clearAllMocks();
      projects.loadForManage.mockResolvedValue({ row: row({ managerId: HIP }) });
      repo.findById.mockResolvedValue(row({ managerId: HIP }));
      await service.transfer(admin, ID, HIP);
      expect(repo.update).not.toHaveBeenCalled();
      expect(eventBus.emit).not.toHaveBeenCalled();
    });

    it('transfer: помощники вырезаются из свежей строки, а не из снимка', async () => {
      repo.findById.mockResolvedValue(row({ assistantIds: [HELPER, HIP] }));
      await service.transfer(user(MANAGER), ID, HIP);
      expect(repo.update).toHaveBeenCalledWith({}, ID, { managerId: HIP, assistantIds: [HELPER] });
    });

    it('archive: перевод open → secret под замком отсекает постороннего с 404', async () => {
      repo.findById.mockResolvedValue(
        row({ visibility: 'secret', managerId: HIP, assistantIds: [], systemState: 'closed' }),
      );
      participantsRepo.rowsOfProject.mockResolvedValue([{ userId: HIP, source: 'manager' }]);
      await expect(service.archive(user(MANAGER, ['project.manage']), ID)).rejects.toMatchObject({
        code: ErrorCode.NOT_FOUND,
      });
      expect(repo.update).not.toHaveBeenCalled();
    });
  });
});
